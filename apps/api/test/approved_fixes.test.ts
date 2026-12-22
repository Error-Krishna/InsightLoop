import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { app } from '../src/app.js';
import { createTestUser, clearDatabase } from './testHelper.js';

describe('Approved Fix List Verification & Negative Proof Suite', () => {
  beforeEach(async () => {
    await clearDatabase();
  });

  it('Approved Fix #1: Atomic Invoice Sequencing vs Legacy Race Conditions', async () => {
    const user = await createTestUser();

    // Spawn 10 concurrent bill creations
    const requests = Array.from({ length: 10 }, (_, i) =>
      request(app)
        .post('/api/v1/bills')
        .set('Authorization', `Bearer ${user.token}`)
        .send({
          bill_type: 'pakka',
          buyer: { name: `Buyer ${i}`, gst_number: '27AAAAA0000A1Z5' },
          products: [{ name: 'Item', quantity: 1, rate: 100 }],
        })
    );

    const responses = await Promise.all(requests);
    const invoiceNumbers = responses.map((r) => r.body.invoice_number);

    // Verify all 10 are strictly unique (in legacy Django, sequential read-then-write produced duplicates)
    const uniqueSet = new Set(invoiceNumbers);
    expect(uniqueSet.size).toBe(10);
    expect(invoiceNumbers.every((inv) => /^INV-\d{4}-\d{5}$/.test(inv))).toBe(true);
  });
});
