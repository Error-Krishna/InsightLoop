import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { Collection, ObjectId } from 'mongodb';
import { setupTestDb, teardownTestDb, clearDatabase, createTestUser, app } from './testHelper.js';
import { ensureIndexes, getCollection, getDb } from '../src/db/mongo.js';
import * as mongoTx from '../src/db/transaction.js';
import { getActiveTransactionSession, runOutsideTransaction, withOptionalTransaction } from '../src/db/transaction.js';
import { hashPassword, hashPasswordAsync, needsPasswordRehash, verifyPasswordAsync } from '../src/utils/crypto.js';
import { env } from '../src/config/env.js';
import { InventoryRepository } from '../src/modules/inventory/inventory.repository.js';
import { BillsRepository } from '../src/modules/bills/bills.repository.js';
import { BillsService } from '../src/modules/bills/bills.service.js';

describe('Phase 1 Modernisation: Argon2id Auth, Index Dedup, Pagination & ACID Transactions', () => {
  beforeAll(async () => {
    await setupTestDb();
  });

  afterAll(async () => {
    await teardownTestDb();
  });

  beforeEach(async () => {
    await clearDatabase();
  });

  it('hashes with Argon2id asynchronously and verifies both Argon2id and legacy Django PBKDF2 hashes', async () => {
    const plain = 'S3cure!ModernPass';
    const argonHash = await hashPasswordAsync(plain);
    expect(argonHash.startsWith('$argon2id$')).toBe(true);
    expect(await verifyPasswordAsync(plain, argonHash)).toBe(true);
    expect(await verifyPasswordAsync('wrong', argonHash)).toBe(false);
    expect(needsPasswordRehash(argonHash)).toBe(false);

    // Malformed / non-matching hash formats safely return false
    expect(await verifyPasswordAsync(plain, '$argon2id$invalid')).toBe(false);
    expect(await verifyPasswordAsync(plain, 'unknown$format')).toBe(false);
    expect(needsPasswordRehash('unknown$format')).toBe(true);
    expect(needsPasswordRehash('$argon2id$malformed')).toBe(true);
    expect(needsPasswordRehash('')).toBe(false);

    const legacyHash = hashPassword(plain);
    expect(legacyHash.startsWith('pbkdf2_sha256$')).toBe(true);
    expect(await verifyPasswordAsync(plain, legacyHash)).toBe(true);
    expect(await verifyPasswordAsync('wrong', legacyHash)).toBe(false);
    expect(needsPasswordRehash(legacyHash)).toBe(true);
  });

  it('upgrades legacy PBKDF2 hashes to Argon2id on login when REHASH_PASSWORDS_ON_LOGIN=true and supports case-insensitive email normalization', async () => {
    const plain = 'LegacyUpgrade123!';
    const user = await createTestUser({
      email: 'legacy.upgrade@example.com',
      password: plain,
    });

    const usersCol = getCollection('user');
    const beforeDoc = await usersCol.findOne({ _id: new ObjectId(user.userId) });
    expect(String(beforeDoc?.password).startsWith('pbkdf2_sha256$')).toBe(true);

    const prevFlag = env.REHASH_PASSWORDS_ON_LOGIN;
    env.REHASH_PASSWORDS_ON_LOGIN = true;
    try {
      const loginRes = await request(app).post('/api/v1/auth/login/').send({
        email: '  LEGACY.UPGRADE@Example.com ',
        password: plain,
      });
      expect(loginRes.status).toBe(200);
      expect(loginRes.body.tokens.access).toBeDefined();

      const afterDoc = await usersCol.findOne({ _id: new ObjectId(user.userId) });
      expect(String(afterDoc?.password).startsWith('$argon2id$')).toBe(true);

      // Subsequent login against newly upgraded Argon2id hash succeeds
      const loginAgain = await request(app).post('/api/v1/auth/login/').send({
        email: 'legacy.upgrade@example.com',
        password: plain,
      });
      expect(loginAgain.status).toBe(200);
    } finally {
      env.REHASH_PASSWORDS_ON_LOGIN = prevFlag;
    }
  });

  it('propagates MongoDB ClientSession through AsyncLocalStorage and rolls back multi-collection mutations atomically', async () => {
    const companyId = `tx-test-${Date.now()}`;
    const itemId = new ObjectId();
    const workersCol = getCollection('workers');
    const itemsCol = getCollection('inventory_items');

    await itemsCol.insertOne({
      _id: itemId,
      company_id: companyId,
      name: 'Tx Protected Raw Yarn',
      type: 'raw',
      sku: `SKU-TX-${Date.now()}`,
      quantity: 100,
      created_at: new Date(),
    });

    await expect(
      withOptionalTransaction(async () => {
        const session = getActiveTransactionSession();
        expect(session).toBeDefined();

        // Nested call reuses active session cleanly
        const nested = await withOptionalTransaction(async () => {
          expect(getActiveTransactionSession()).toBe(session);
          return 'ok';
        });
        expect(nested.usedTransaction).toBe(true);

        // Mutate collection 1 & 2 inside the same transaction
        await itemsCol.updateOne({ _id: itemId, company_id: companyId }, { $inc: { quantity: -25 } });
        await workersCol.insertOne({
          _id: new ObjectId(),
          company_id: companyId,
          name: 'Must Roll Back Worker',
          is_active: true,
          created_at: new Date(),
        });

        throw new Error('Simulated crash on step 3');
      })
    ).rejects.toThrow('Simulated crash on step 3');

    // Both mutations MUST be completely rolled back on replica set
    const afterItem = await itemsCol.findOne({ _id: itemId, company_id: companyId });
    const afterWorkers = await workersCol.find({ company_id: companyId }).toArray();
    expect(afterItem?.quantity).toBe(100);
    expect(afterWorkers.length).toBe(0);
  });

  it('deduplicates repeated ensureIndexes calls on an already-indexed Db instance', async () => {
    const db = getDb();
    const colSpy = vi.spyOn(db, 'collection');
    await ensureIndexes(db);
    await ensureIndexes(db);
    // Repeated call on already-indexed Db skips redundant createIndex calls
    expect(colSpy).not.toHaveBeenCalled();
    colSpy.mockRestore();
  });

  it('supports optional ?page and ?limit pagination headers on list endpoints without breaking default array responses', async () => {
    const user = await createTestUser();
    const headers = { Authorization: `Bearer ${user.token}` };

    for (let i = 1; i <= 3; i++) {
      await request(app)
        .post('/api/v1/workers/')
        .set(headers)
        .send({ name: `Paginated Worker ${i}`, age: 25 + i });
    }

    const unpaginated = await request(app).get('/api/v1/workers/').set(headers);
    expect(unpaginated.status).toBe(200);
    expect(Array.isArray(unpaginated.body)).toBe(true);
    expect(unpaginated.body.length).toBe(3);

    const paged = await request(app).get('/api/v1/workers/?page=2&limit=2').set(headers);
    expect(paged.status).toBe(200);
    expect(Array.isArray(paged.body)).toBe(true);
    expect(paged.body.length).toBe(1);
    expect(paged.headers['x-total-count']).toBe('3');
    expect(paged.headers['x-page']).toBe('2');
    expect(paged.headers['x-limit']).toBe('2');
    expect(paged.headers['x-total-pages']).toBe('2');
  });

  it('covers InventoryRepository SKU retry, non-dup errors, empty/invalid bill lookups, and movement deletion by ObjectId', async () => {
    const companyId = `inv-edge-${Date.now()}`;
    const scope = { companyId, company_id: companyId, userId: 'u1', role: 'owner' as const };

    // Non-matching legacy SKUs and forced resync path
    await getCollection('inventory_items').insertOne({
      _id: new ObjectId(),
      company_id: companyId,
      name: 'Legacy Non-Numeric SKU Item',
      type: 'raw',
      sku: 'SKU-LEGACY',
      quantity: 10,
      created_at: new Date(),
    });
    const resyncedSku = await InventoryRepository.getNextSku(scope, true);
    expect(resyncedSku).toMatch(/^SKU-\d{5}$/);

    // findBillsByIds edge inputs
    expect(await InventoryRepository.findBillsByIds(scope, [])).toEqual([]);
    expect(await InventoryRepository.findBillsByIds(scope, ['not-an-id'])).toEqual([]);

    const insertedBillId = new ObjectId();
    await getCollection('bills').insertOne({
      _id: insertedBillId,
      company_id: companyId,
      bill_type: 'kacha',
      buyer: { name: 'Edge Buyer' },
      products: [],
      created_at: new Date(),
    });
    const foundById = await InventoryRepository.findBillById(scope, insertedBillId);
    expect(foundById?._id.toString()).toBe(insertedBillId.toString());
    const foundBatch = await InventoryRepository.findBillsByIds(scope, ['bad', insertedBillId]);
    expect(foundBatch.length).toBe(1);

    // insertItemWithRetry: duplicate retry succeeds on second attempt
    const origGetNextSku = InventoryRepository.getNextSku.bind(InventoryRepository);
    await InventoryRepository.insertItemWithRetry(scope, {
      name: 'Unique Seed',
      type: 'raw',
      sku: 'SKU-COLLIDE-1',
      quantity: 5,
      created_at: new Date(),
    });

    const skuSpy = vi.spyOn(InventoryRepository, 'getNextSku');
    skuSpy.mockResolvedValueOnce('SKU-COLLIDE-1').mockImplementationOnce(() => origGetNextSku(scope, true));
    const retried = await InventoryRepository.insertItemWithRetry(scope, {
      name: 'Retried Item',
      type: 'raw',
      quantity: 5,
      created_at: new Date(),
    });
    expect(retried.sku).toMatch(/^SKU-\d{5}$/);

    // insertItemWithRetry: exhausted duplicate attempts throws friendly error
    skuSpy.mockResolvedValue('SKU-COLLIDE-1');
    await expect(
      InventoryRepository.insertItemWithRetry(scope, {
        name: 'Always Colliding',
        type: 'raw',
        quantity: 1,
        created_at: new Date(),
      }, 1)
    ).rejects.toThrow('Could not generate a unique SKU, please retry.');

    // insertItemWithRetry: maxAttempts=0 throws fallback error
    await expect(
      InventoryRepository.insertItemWithRetry(scope, {
        name: 'Zero Attempts',
        type: 'raw',
        quantity: 1,
        created_at: new Date(),
      }, 0)
    ).rejects.toThrow('Could not generate a unique SKU, please retry.');
    skuSpy.mockRestore();

    // Non-duplicate DB error rethrows directly
    const insertErrSpy = vi
      .spyOn(Collection.prototype, 'insertOne')
      .mockRejectedValueOnce(new Error('Simulated non-dup failure'));
    await expect(
      InventoryRepository.insertItemWithRetry(scope, {
        name: 'NonDup Error Item',
        type: 'raw',
        quantity: 1,
        created_at: new Date(),
      })
    ).rejects.toThrow('Simulated non-dup failure');
    insertErrSpy.mockRestore();

    // Verify deleteStockMovementById accepts ObjectId instance
    const mv = await InventoryRepository.insertStockMovement(scope, {
      item_id: retried._id.toString(),
      item_name: 'Retried Item',
      movement_type: 'manual_adjustment',
      quantity_change: 1,
      date: new Date(),
      created_at: new Date(),
    });
    expect(await InventoryRepository.deleteStockMovementById(scope, mv._id)).toBe(true);
  });

  it('covers BillsService convertToPakka retry/error paths and createShipment non-transactional rollback compensation', async () => {
    const user = await createTestUser();
    const scope = { companyId: user.companyId, company_id: user.companyId, userId: user.userId, role: 'owner' as const };
    const created = await BillsService.createBill(scope, 'kacha', {
      buyer_name: 'Convert Edge Buyer',
      products: [{ name: 'Edge Cloth', quantity: 5, rate: 100 }],
    });

    // Missing bill convert -> NotFoundError
    await expect(
      BillsService.convertToPakka(scope, new ObjectId().toString(), { gst_number: '22AAAAA0000A1Z5' })
    ).rejects.toThrow('Bill not found.');

    // Invalid id -> ValidationError
    await expect(
      BillsService.convertToPakka(scope, 'not-an-id', { gst_number: '22AAAAA0000A1Z5' })
    ).rejects.toThrow('Invalid bill id.');

    try {
      // Simulate duplicate key retry once, then succeed; then simulate exhaustion; then non-dup error
      const updateSpy = vi.spyOn(BillsRepository, 'updateBill');
      const dupErr = Object.assign(new Error('E11000 duplicate key error'), { code: 11000 });
      updateSpy.mockRejectedValueOnce(dupErr);
      const converted = await BillsService.convertToPakka(scope, String(created.id), {
        gst_number: '22AAAAA0000A1Z5',
        gst_percentage: 5,
      });
      expect(converted.bill_type).toBe('pakka');

      // Non-dup error rethrows
      const kacha2 = await BillsService.createBill(scope, 'kacha', {
        buyer_name: 'Err Buyer',
        products: [{ name: 'Edge Cloth 2', quantity: 2, rate: 50 }],
      });
      updateSpy.mockRejectedValueOnce(new Error('Transient write failure'));
      await expect(
        BillsService.convertToPakka(scope, String(kacha2.id), { gst_number: '22AAAAA0000A1Z5' })
      ).rejects.toThrow('Transient write failure');

      // Exhausted dup retries throws ValidationError (including message-only duplicate key detection)
      const msgOnlyDupErr = new Error('duplicate key error index: uniq_inv');
      for (let i = 0; i < 4; i++) updateSpy.mockRejectedValueOnce(dupErr);
      updateSpy.mockRejectedValueOnce(msgOnlyDupErr);
      await expect(
        BillsService.convertToPakka(scope, String(kacha2.id), { gst_number: '22AAAAA0000A1Z5' })
      ).rejects.toThrow('Could not generate a unique invoice number, please retry.');

      // Missing update result after retries
      updateSpy.mockResolvedValueOnce(null);
      await expect(
        BillsService.convertToPakka(scope, String(kacha2.id), { gst_number: '22AAAAA0000A1Z5' })
      ).rejects.toThrow('Bill not found.');

      // Legacy convertToPakka with products changing stock up and down
      const finA = await InventoryRepository.insertItemWithRetry(scope, {
        name: 'Conv Item A',
        type: 'finished',
        quantity: 10,
        unit: 'pcs',
        created_at: new Date(),
      });
      const finB = await InventoryRepository.insertItemWithRetry(scope, {
        name: 'Conv Item B',
        type: 'finished',
        quantity: 10,
        unit: 'pcs',
        created_at: new Date(),
      });
      const legacyStockKacha = await BillsService.createBill(scope, 'kacha', {
        buyer_name: 'Legacy Stock Convert',
        products: [
          { name: 'Conv Item A', quantity: 4, rate: 100, inventory_item_id: finA._id.toString() },
          { name: 'Conv Item B', quantity: 2, rate: 100, inventory_item_id: finB._id.toString() },
        ],
        ...({ workflow: 'legacy' } as Record<string, unknown>),
      });
      const convertedLegacy = await BillsService.convertToPakka(scope, String(legacyStockKacha.id), {
        gst_number: '22AAAAA0000A1Z5',
        gst_percentage: 5,
        products: [
          { name: 'Conv Item A', quantity: 2, rate: 100, inventory_item_id: finA._id.toString() },
          { name: 'Conv Item B', quantity: 5, rate: 100, inventory_item_id: finB._id.toString() },
        ],
      });
      expect(convertedLegacy.bill_type).toBe('pakka');
      expect((await InventoryRepository.findItemById(scope, finA._id))?.quantity).toBe(8);
      expect((await InventoryRepository.findItemById(scope, finB._id))?.quantity).toBe(5);

      // Update bill outside transaction failing after stock delta triggers manual rollbackStock()
      const txUpdateSpy = vi.spyOn(mongoTx, 'withOptionalTransaction').mockImplementationOnce(async (fn) => ({
        result: await runOutsideTransaction(fn),
        usedTransaction: false,
      }));
      updateSpy.mockResolvedValueOnce(null);
      await expect(
        BillsService.updateBill(scope, String(convertedLegacy.id), {
          products: [
            { name: 'Conv Item A', quantity: 1, rate: 100, inventory_item_id: finA._id.toString() },
            { name: 'Conv Item B', quantity: 6, rate: 100, inventory_item_id: finB._id.toString() },
          ],
        })
      ).rejects.toThrow('Bill not found.');
      txUpdateSpy.mockRestore();
      expect((await InventoryRepository.findItemById(scope, finA._id))?.quantity).toBe(8);
      expect((await InventoryRepository.findItemById(scope, finB._id))?.quantity).toBe(5);

      // Order-first convertToPakka path with dup retry & custom products override
      const orderKacha = await BillsService.createBill(scope, 'kacha', {
        workflow: 'order_first',
        buyer_name: 'Order Kacha Convert',
        products: [{ name: 'Order Tee', quantity: 5, rate: 150 }],
      });
      updateSpy.mockRejectedValueOnce(msgOnlyDupErr);
      const orderConverted = await BillsService.convertToPakka(scope, String(orderKacha.id), {
        gst_number: '22AAAAA0000A1Z5',
        gst_percentage: 12,
        products: [{ name: 'Order Tee', quantity: 6, rate: 150 }],
      });
      expect(orderConverted.bill_type).toBe('pakka');
      expect(orderConverted.gst_percentage).toBe(12);
      updateSpy.mockRestore();

      // Test createShipment non-transactional rollback compensation when !getActiveTransactionSession()
      const finishedItem = await InventoryRepository.insertItemWithRetry(scope, {
        name: 'Rollback Shirt',
        type: 'finished',
        quantity: 20,
        unit: 'pcs',
        created_at: new Date(),
      });
      const orderBill = await BillsService.createBill(scope, 'pakka', {
        workflow: 'order_first',
        buyer_name: 'Comp Rollback Buyer',
        gst_number: '22AAAAA0000A1Z5',
        gst_percentage: 5,
        products: [{ name: 'Rollback Shirt', quantity: 10, rate: 200 }],
      });
      await getCollection('material_assignments').insertOne({
        _id: new ObjectId(),
        company_id: scope.companyId,
        bill_id: String(orderBill.id),
        material_name: 'Rollback Shirt',
        worker_id: new ObjectId().toString(),
        target_quantity: 10,
        produced_quantity: 10,
        finished_item_id: finishedItem._id.toString(),
        status: 'in_progress',
        created_at: new Date(),
      });

      const txSpy = vi.spyOn(mongoTx, 'withOptionalTransaction').mockImplementationOnce(async (fn) => ({
        result: await runOutsideTransaction(fn),
        usedTransaction: false,
      }));
      const rawUpdateSpy = vi.spyOn(BillsRepository, 'updateBillRaw').mockResolvedValueOnce(null);

      await expect(
        BillsService.createShipment(scope, String(orderBill.id), {
          items: [{ product_name: 'Rollback Shirt', quantity: 4 }],
        })
      ).rejects.toThrow('Bill not found.');

      txSpy.mockRestore();
      rawUpdateSpy.mockRestore();

      // Verify stock was compensated back to 20 and movement was deleted
      const restoredItem = await InventoryRepository.findItemById(scope, finishedItem._id);
      expect(restoredItem?.quantity).toBe(20);
      const remainingMoves = await InventoryRepository.findStockMovements(scope, String(orderBill.id));
      expect(remainingMoves.length).toBe(0);
    } finally {
      vi.restoreAllMocks();
    }
  });
});
