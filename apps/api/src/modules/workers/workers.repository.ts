import { ObjectId, type Document, type Filter } from 'mongodb';
import { getCollection } from '../../db/mongo.js';
import { createModuleRepoProxy } from '../../db/pg/router.js';
import { PgWorkersRepository } from '../../db/pg/workers.pg.js';
import type { TenantScope } from '../../types/tenant.js';

export interface WorkerDoc {
  _id: ObjectId;
  company_id: string;
  name: string;
  age?: number | null;
  address?: string | null;
  phone?: string | null;
  image_url?: string | null;
  joining_date?: Date;
  is_active?: boolean;
  created_at?: Date;
  updated_at?: Date;
}

export interface MaterialAssignmentDoc {
  _id: ObjectId;
  company_id: string;
  worker_id?: string;
  worker?: { _id?: ObjectId; name?: string } | ObjectId | string;
  bill_id?: string | null;
  material_name: string;
  quantity: number;
  price_per_unit?: number;
  unit?: string;
  status: 'open' | 'completed' | 'cancelled' | 'completing' | 'cancelling';
  wage_amount?: number;
  pay_record_id?: string | null;
  synced_to_inventory?: boolean;
  notes?: string;
  assignment_date?: Date;
  completed_at?: Date | null;
  wastage_quantity?: number | null;
  raw_item_id?: string | null;
  raw_item_name?: string;
  raw_unit?: string;
  raw_per_unit?: number;
  raw_issues?: {
    issue_id: string;
    quantity: number;
    date: Date | string;
    notes?: string;
  }[];
  raw_issued_quantity?: number;
  raw_returned_quantity?: number;
  produced_quantity?: number;
  finished_item_id?: string | null;
  batches?: {
    batch_id?: string;
    batch_number?: string;
    quantity: number;
    delivered_at?: Date;
    date?: string | Date;
    notes?: string;
    synced_to_inventory?: boolean;
  }[];
  created_at?: Date;
  updated_at?: Date;
}

export interface PayRecordDoc {
  _id: ObjectId;
  company_id: string;
  worker_id?: string;
  worker?: { _id?: ObjectId; name?: string } | ObjectId | string;
  product_name?: string;
  bill_id?: string | null;
  source_assignment_id?: string | null;
  units_produced: number;
  rate_per_unit: number;
  amount_paid: number;
  paid: boolean;
  notes?: string;
  date?: Date;
  created_at?: Date;
  updated_at?: Date;
}

class MongoWorkersRepository {
  static async findWorkers(scope: TenantScope, filter: Filter<WorkerDoc> = {}): Promise<WorkerDoc[]> {
    const col = getCollection<WorkerDoc>('workers');
    return col.find({ ...filter, company_id: scope.companyId }).sort({ created_at: -1 }).toArray();
  }

  static async findWorkerById(scope: TenantScope, id: ObjectId | string): Promise<WorkerDoc | null> {
    const col = getCollection<WorkerDoc>('workers');
    const objId = typeof id === 'string' ? new ObjectId(id) : id;
    return col.findOne({ _id: objId, company_id: scope.companyId });
  }

  static async insertWorker(scope: TenantScope, doc: Omit<WorkerDoc, '_id' | 'company_id'>): Promise<WorkerDoc> {
    const col = getCollection<WorkerDoc>('workers');
    const fullDoc = { ...doc, company_id: scope.companyId } as WorkerDoc;
    const res = await col.insertOne(fullDoc);
    return { ...fullDoc, _id: res.insertedId };
  }

  static async updateWorker(scope: TenantScope, id: ObjectId | string, update: Partial<WorkerDoc>): Promise<WorkerDoc | null> {
    const col = getCollection<WorkerDoc>('workers');
    const objId = typeof id === 'string' ? new ObjectId(id) : id;
    return col.findOneAndUpdate(
      { _id: objId, company_id: scope.companyId },
      { $set: update },
      { returnDocument: 'after' }
    );
  }

  static async deleteWorker(scope: TenantScope, id: ObjectId | string): Promise<boolean> {
    const col = getCollection<WorkerDoc>('workers');
    const objId = typeof id === 'string' ? new ObjectId(id) : id;
    const res = await col.deleteOne({ _id: objId, company_id: scope.companyId });
    return res.deletedCount > 0;
  }

  static async findAssignments(scope: TenantScope, filter: Filter<MaterialAssignmentDoc> = {}): Promise<MaterialAssignmentDoc[]> {
    const col = getCollection<MaterialAssignmentDoc>('material_assignments');
    return col.find({ ...filter, company_id: scope.companyId }).sort({ assignment_date: -1 }).toArray();
  }

  static async findAssignmentsByWorker(scope: TenantScope, workerId: string): Promise<MaterialAssignmentDoc[]> {
    const col = getCollection<MaterialAssignmentDoc>('material_assignments');
    const objId = ObjectId.isValid(workerId) ? new ObjectId(workerId) : workerId;
    return col
      .find({
        company_id: scope.companyId,
        $or: [{ worker_id: workerId }, { 'worker._id': objId }, { worker: objId }],
      })
      .sort({ assignment_date: -1 })
      .toArray();
  }

  static async findAssignmentById(scope: TenantScope, id: ObjectId | string): Promise<MaterialAssignmentDoc | null> {
    const col = getCollection<MaterialAssignmentDoc>('material_assignments');
    const objId = typeof id === 'string' ? new ObjectId(id) : id;
    return col.findOne({ _id: objId, company_id: scope.companyId });
  }

  static async insertAssignment(
    scope: TenantScope,
    doc: Omit<MaterialAssignmentDoc, '_id' | 'company_id'> & { _id?: ObjectId }
  ): Promise<MaterialAssignmentDoc> {
    const col = getCollection<MaterialAssignmentDoc>('material_assignments');
    const fullDoc = { ...doc, company_id: scope.companyId } as MaterialAssignmentDoc;
    const res = await col.insertOne(fullDoc);
    return { ...fullDoc, _id: res.insertedId };
  }

  static async updateAssignment(scope: TenantScope, id: ObjectId | string, update: Partial<MaterialAssignmentDoc>): Promise<MaterialAssignmentDoc | null> {
    const col = getCollection<MaterialAssignmentDoc>('material_assignments');
    const objId = typeof id === 'string' ? new ObjectId(id) : id;
    return col.findOneAndUpdate(
      { _id: objId, company_id: scope.companyId },
      { $set: update },
      { returnDocument: 'after' }
    );
  }

  static async addBatchToAssignment(scope: TenantScope, id: ObjectId | string, batch: Document): Promise<MaterialAssignmentDoc | null> {
    const col = getCollection<MaterialAssignmentDoc>('material_assignments');
    const objId = typeof id === 'string' ? new ObjectId(id) : id;
    return col.findOneAndUpdate(
      { _id: objId, company_id: scope.companyId },
      {
        $push: { batches: batch } as Document,
        $set: { updated_at: new Date() },
      },
      { returnDocument: 'after' }
    );
  }

  static async findOpenAssignmentsByWorker(scope: TenantScope, workerId: string): Promise<MaterialAssignmentDoc[]> {
    const col = getCollection<MaterialAssignmentDoc>('material_assignments');
    const objId = ObjectId.isValid(workerId) ? new ObjectId(workerId) : workerId;
    return col
      .find({
        company_id: scope.companyId,
        status: { $in: ['open', 'completing'] },
        $or: [{ worker_id: workerId }, { 'worker._id': objId }, { worker: objId }],
      })
      .toArray();
  }

  static async findActiveAssignmentsForBill(scope: TenantScope, billId: string): Promise<MaterialAssignmentDoc[]> {
    const col = getCollection<MaterialAssignmentDoc>('material_assignments');
    return col
      .find({
        company_id: scope.companyId,
        bill_id: billId,
        status: { $ne: 'cancelled' },
      })
      .toArray();
  }

  static async addRawIssue(
    scope: TenantScope,
    id: ObjectId | string,
    issue: Document,
    qty: number
  ): Promise<MaterialAssignmentDoc | null> {
    const col = getCollection<MaterialAssignmentDoc>('material_assignments');
    const objId = typeof id === 'string' ? new ObjectId(id) : id;
    return col.findOneAndUpdate(
      { _id: objId, company_id: scope.companyId, status: 'open' },
      {
        $push: { raw_issues: issue } as Document,
        $inc: { raw_issued_quantity: qty },
        $set: { updated_at: new Date() },
      },
      { returnDocument: 'after' }
    );
  }

  static async addBatchWithRaceCheck(
    scope: TenantScope,
    id: ObjectId | string,
    batch: Document,
    targetQty: number,
    qty: number
  ): Promise<MaterialAssignmentDoc | null> {
    const col = getCollection<MaterialAssignmentDoc>('material_assignments');
    const objId = typeof id === 'string' ? new ObjectId(id) : id;
    return col.findOneAndUpdate(
      {
        _id: objId,
        company_id: scope.companyId,
        status: 'open',
        $expr: {
          $lte: [{ $add: [{ $ifNull: ['$produced_quantity', 0] }, qty] }, targetQty],
        },
      },
      {
        $push: { batches: batch } as Document,
        $inc: { produced_quantity: qty },
        $set: { updated_at: new Date() },
      },
      { returnDocument: 'after' }
    );
  }

  static async markBatchSynced(
    scope: TenantScope,
    id: ObjectId | string,
    batchId: string,
    finishedItemId?: string
  ): Promise<void> {
    const col = getCollection<MaterialAssignmentDoc>('material_assignments');
    const objId = typeof id === 'string' ? new ObjectId(id) : id;
    const setFields: Record<string, unknown> = {
      'batches.$[elem].synced_to_inventory': true,
      updated_at: new Date(),
    };
    if (finishedItemId) {
      setFields.finished_item_id = finishedItemId;
    }
    await col.updateOne(
      { _id: objId, company_id: scope.companyId },
      { $set: setFields },
      { arrayFilters: [{ 'elem.batch_id': batchId }] }
    );
  }

  static async claimCompletingAssignment(
    scope: TenantScope,
    id: ObjectId | string,
    rawReturnedQuantity: number
  ): Promise<MaterialAssignmentDoc | null> {
    const col = getCollection<MaterialAssignmentDoc>('material_assignments');
    const objId = typeof id === 'string' ? new ObjectId(id) : id;
    return col.findOneAndUpdate(
      { _id: objId, company_id: scope.companyId, status: 'open' },
      {
        $set: {
          status: 'completing' as unknown as 'open',
          raw_returned_quantity: rawReturnedQuantity,
          updated_at: new Date(),
        },
      },
      { returnDocument: 'after' }
    );
  }

  static async claimCancellingAssignment(
    scope: TenantScope,
    id: ObjectId | string,
    rawReturnedQuantity: number
  ): Promise<MaterialAssignmentDoc | null> {
    const col = getCollection<MaterialAssignmentDoc>('material_assignments');
    const objId = typeof id === 'string' ? new ObjectId(id) : id;
    return col.findOneAndUpdate(
      { _id: objId, company_id: scope.companyId, status: 'open' },
      {
        $set: {
          status: 'cancelling' as unknown as 'open',
          raw_returned_quantity: rawReturnedQuantity,
          updated_at: new Date(),
        },
      },
      { returnDocument: 'after' }
    );
  }

  static async claimBatchSync(
    scope: TenantScope,
    id: ObjectId | string,
    batchId: string,
    finishedItemId?: string | null
  ): Promise<boolean> {
    const col = getCollection<MaterialAssignmentDoc>('material_assignments');
    const objId = typeof id === 'string' ? new ObjectId(id) : id;
    const setFields: Record<string, unknown> = {
      'batches.$[elem].synced_to_inventory': true,
      updated_at: new Date(),
    };
    if (finishedItemId) {
      setFields.finished_item_id = finishedItemId;
    }
    const res = await col.findOneAndUpdate(
      {
        _id: objId,
        company_id: scope.companyId,
        batches: {
          $elemMatch: {
            batch_id: batchId,
            synced_to_inventory: false,
          },
        },
      },
      {
        $set: setFields,
      },
      {
        arrayFilters: [{ 'elem.batch_id': batchId, 'elem.synced_to_inventory': false }],
        returnDocument: 'after',
      }
    );
    return res !== null;
  }

  static async unclaimBatchSync(
    scope: TenantScope,
    id: ObjectId | string,
    batchId: string
  ): Promise<void> {
    const col = getCollection<MaterialAssignmentDoc>('material_assignments');
    const objId = typeof id === 'string' ? new ObjectId(id) : id;
    await col.updateOne(
      { _id: objId, company_id: scope.companyId },
      {
        $set: {
          'batches.$[elem].synced_to_inventory': false,
          updated_at: new Date(),
        },
      },
      { arrayFilters: [{ 'elem.batch_id': batchId }] }
    );
  }

  static async deleteAssignmentById(scope: TenantScope, id: ObjectId | string): Promise<void> {
    const col = getCollection<MaterialAssignmentDoc>('material_assignments');
    const objId = typeof id === 'string' ? new ObjectId(id) : id;
    await col.deleteOne({ _id: objId, company_id: scope.companyId });
  }

  static async deleteAssignmentsByWorker(scope: TenantScope, workerId: string): Promise<void> {
    const col = getCollection<MaterialAssignmentDoc>('material_assignments');
    const objId = ObjectId.isValid(workerId) ? new ObjectId(workerId) : workerId;
    await col.deleteMany({
      company_id: scope.companyId,
      $or: [{ worker_id: workerId }, { 'worker._id': objId }, { worker: objId }],
    });
  }

  static async findPayments(scope: TenantScope, filter: Filter<PayRecordDoc> = {}): Promise<PayRecordDoc[]> {
    const col = getCollection<PayRecordDoc>('pay_records');
    return col.find({ ...filter, company_id: scope.companyId }).sort({ date: -1 }).toArray();
  }

  static async findPaymentsByWorker(scope: TenantScope, workerId: string): Promise<PayRecordDoc[]> {
    const col = getCollection<PayRecordDoc>('pay_records');
    const objId = ObjectId.isValid(workerId) ? new ObjectId(workerId) : workerId;
    return col
      .find({
        company_id: scope.companyId,
        $or: [{ worker_id: workerId }, { 'worker._id': objId }, { worker: objId }],
      })
      .sort({ date: -1 })
      .toArray();
  }

  static async findPaymentById(scope: TenantScope, id: ObjectId | string): Promise<PayRecordDoc | null> {
    const col = getCollection<PayRecordDoc>('pay_records');
    const objId = typeof id === 'string' ? new ObjectId(id) : id;
    return col.findOne({ _id: objId, company_id: scope.companyId });
  }

  static async insertPayment(scope: TenantScope, doc: Omit<PayRecordDoc, '_id' | 'company_id'>): Promise<PayRecordDoc> {
    const col = getCollection<PayRecordDoc>('pay_records');
    const fullDoc = { ...doc, company_id: scope.companyId } as PayRecordDoc;
    const res = await col.insertOne(fullDoc);
    return { ...fullDoc, _id: res.insertedId };
  }

  static async updatePayment(scope: TenantScope, id: ObjectId | string, update: Partial<PayRecordDoc>): Promise<PayRecordDoc | null> {
    const col = getCollection<PayRecordDoc>('pay_records');
    const objId = typeof id === 'string' ? new ObjectId(id) : id;
    return col.findOneAndUpdate(
      { _id: objId, company_id: scope.companyId },
      { $set: update },
      { returnDocument: 'after' }
    );
  }

  static async deletePaymentsByWorker(scope: TenantScope, workerId: string): Promise<void> {
    const col = getCollection<PayRecordDoc>('pay_records');
    const objId = ObjectId.isValid(workerId) ? new ObjectId(workerId) : workerId;
    await col.deleteMany({
      company_id: scope.companyId,
      $or: [{ worker_id: workerId }, { 'worker._id': objId }, { worker: objId }],
    });
  }

  static async linkBillWorkerAssignment(scope: TenantScope, billId: string, assignmentId: string): Promise<void> {
    const billsCol = getCollection('bills');
    await billsCol.updateOne(
      { _id: new ObjectId(billId), company_id: scope.companyId },
      { $addToSet: { worker_assignment_ids: assignmentId } }
    );
  }

  static async findBillById(scope: TenantScope, id: string): Promise<Document | null> {
    const billsCol = getCollection('bills');
    return billsCol.findOne({ _id: new ObjectId(id), company_id: scope.companyId });
  }

  static async aggregateWorkerAssignmentSummaries(scope: TenantScope, workerIds?: ObjectId[]): Promise<Document[]> {
    const col = getCollection('material_assignments');
    const match: Record<string, unknown> = {
      company_id: scope.companyId,
      status: { $ne: 'cancelled' },
    };
    if (workerIds && workerIds.length > 0) {
      match.worker = { $in: workerIds };
    }
    return col.aggregate([
      { $match: match },
      {
        $group: {
          _id: { $toString: { $ifNull: ['$worker_id', '$worker'] } },
          material_assigned: { $sum: { $ifNull: ['$quantity', 0] } },
          material_delivered: {
            $sum: {
              $ifNull: [
                '$produced_quantity',
                {
                  $reduce: {
                    input: { $ifNull: ['$batches', []] },
                    initialValue: 0,
                    in: { $add: ['$$value', { $ifNull: ['$$this.quantity', 0] }] },
                  },
                },
              ],
            },
          },
          raw_issued: { $sum: { $ifNull: ['$raw_issued_quantity', 0] } },
          raw_returned: { $sum: { $ifNull: ['$raw_returned_quantity', 0] } },
          open_assignments: {
            $sum: { $cond: [{ $in: ['$status', ['open', 'completing']] }, 1, 0] },
          },
          total_assigned_completed: {
            $sum: { $cond: [{ $eq: ['$status', 'completed'] }, { $ifNull: ['$quantity', 0] }, 0] },
          },
          total_wasted: {
            $sum: { $cond: [{ $eq: ['$status', 'completed'] }, { $ifNull: ['$wastage_quantity', 0] }, 0] },
          },
        },
      },
    ]).toArray();
  }

  static async aggregateWorkerPaymentSummaries(scope: TenantScope, workerIds?: ObjectId[]): Promise<Document[]> {
    const col = getCollection('pay_records');
    const match: Record<string, unknown> = { company_id: scope.companyId };
    if (workerIds && workerIds.length > 0) {
      match.worker = { $in: workerIds };
    }
    return col.aggregate([
      { $match: match },
      {
        $group: {
          _id: { $toString: { $ifNull: ['$worker_id', '$worker'] } },
          pending_amount: {
            $sum: {
              $let: {
                vars: {
                  total: { $multiply: [{ $ifNull: ['$units_produced', 0] }, { $ifNull: ['$rate_per_unit', 0] }] },
                },
                in: {
                  $cond: [
                    { $or: [{ $eq: ['$paid', true] }, { $gte: [{ $ifNull: ['$amount_paid', 0] }, '$$total'] }] },
                    0,
                    { $subtract: ['$$total', { $ifNull: ['$amount_paid', 0] }] },
                  ],
                },
              },
            },
          },
        },
      },
    ]).toArray();
  }
}

export const WorkersRepository = createModuleRepoProxy('workers', MongoWorkersRepository, PgWorkersRepository);

