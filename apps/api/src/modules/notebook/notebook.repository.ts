import { ObjectId } from 'mongodb';
import type { NoteChannel, NoteIntent, NoteInterpretationStatus } from '@insightloop/shared';
import { getCollection } from '../../db/mongo.js';
import { createModuleRepoProxy } from '../../db/pg/router.js';
import { PgNotebookRepository } from '../../db/pg/notebookAndWhatsapp.pg.js';
import type { TenantScope } from '../../types/tenant.js';

export interface BusinessNoteDoc {
  _id: ObjectId;
  company_id: string;
  original_text: string;
  channel: NoteChannel;
  author_email: string;
  source_message_id?: string | null;
  source_phone?: string | null;
  interpretation_version: number;
  interpretation_status: NoteInterpretationStatus;
  ai_intent?: NoteIntent | null;
  ai_confidence?: number | null;
  ai_rationale?: string | null;
  clarification_question?: string | null;
  error_message?: string | null;
  proposal_ids: string[];
  created_at: Date;
  updated_at: Date;
}

class MongoNotebookRepository {
  static async insertNote(
    scope: TenantScope,
    doc: Omit<BusinessNoteDoc, '_id' | 'company_id'>
  ): Promise<BusinessNoteDoc> {
    const col = getCollection<BusinessNoteDoc>('business_notes');
    const fullDoc = { ...doc, company_id: scope.companyId } as BusinessNoteDoc;
    const res = await col.insertOne(fullDoc);
    return { ...fullDoc, _id: res.insertedId };
  }

  static async findNoteById(scope: TenantScope, id: string): Promise<BusinessNoteDoc | null> {
    if (!ObjectId.isValid(id)) return null;
    return getCollection<BusinessNoteDoc>('business_notes').findOne({
      _id: new ObjectId(id),
      company_id: scope.companyId,
    });
  }

  static async listNotes(
    scope: TenantScope,
    filters: { channel?: string; status?: string; intent?: string; search?: string; limit?: number } = {}
  ): Promise<BusinessNoteDoc[]> {
    const query: Record<string, unknown> = { company_id: scope.companyId };
    if (filters.channel) query.channel = filters.channel;
    if (filters.status) query.interpretation_status = filters.status;
    if (filters.intent) query.ai_intent = filters.intent;
    if (filters.search?.trim()) {
      const escaped = filters.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      query.original_text = {
        // eslint-disable-next-line security/detect-non-literal-regexp -- reason: escaped search string
        $regex: new RegExp(escaped, 'i'),
      };
    }

    return getCollection<BusinessNoteDoc>('business_notes')
      .find(query)
      .sort({ created_at: -1 })
      .limit(filters.limit ?? 100)
      .toArray();
  }

  static async updateInterpretation(
    scope: TenantScope,
    id: string,
    update: Partial<Omit<BusinessNoteDoc, '_id' | 'company_id' | 'original_text' | 'channel' | 'created_at'>>
  ): Promise<BusinessNoteDoc | null> {
    if (!ObjectId.isValid(id)) return null;
    return getCollection<BusinessNoteDoc>('business_notes').findOneAndUpdate(
      { _id: new ObjectId(id), company_id: scope.companyId },
      {
        $set: { ...update, updated_at: new Date() },
        $inc: { interpretation_version: 1 },
      },
      { returnDocument: 'after' }
    );
  }
}

export const NotebookRepository = createModuleRepoProxy('notebook', MongoNotebookRepository, PgNotebookRepository);
