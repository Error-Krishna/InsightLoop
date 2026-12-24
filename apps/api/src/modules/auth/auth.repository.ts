import { ObjectId } from 'mongodb';
import type { UserRole } from '@insightloop/shared';
import { getCollection } from '../../db/mongo.js';
import { createModuleRepoProxy } from '../../db/pg/router.js';
import { PgAuthRepository } from '../../db/pg/tenants.pg.js';

export interface UserDoc {
  _id: ObjectId;
  name?: string;
  email: string;
  username?: string;
  password?: string;
  phone?: string;
  location?: string;
  profile_pic?: string;
  company?: ObjectId | string;
  company_id?: string;
  role?: UserRole;
  subscription?: string;
  notifications?: Record<string, boolean>;
  created_at?: Date;
  last_login?: Date;
}

export interface CompanyDoc {
  _id: ObjectId;
  company_id: string;
  name: string;
  business_type?: string;
  created_at?: Date;
  workspace_settings?: Record<string, boolean>;
  address?: string;
  email?: string;
  phone?: string;
  gst_number?: string;
  logo_url?: string;
  stamp_url?: string;
  signature_url?: string;
  bank_account_number?: string;
  ifsc_code?: string;
  bank_name?: string;
  branch_name?: string;
  updated_at?: Date;
}

class MongoAuthRepository {
  static async findUserByEmail(email: string): Promise<UserDoc | null> {
    const usersCol = getCollection<UserDoc>('user');
    const normalizedEmail = email.trim().toLowerCase();
    return usersCol.findOne({ email: normalizedEmail });
  }

  static async findUserById(id: string | ObjectId): Promise<UserDoc | null> {
    const usersCol = getCollection<UserDoc>('user');
    const objId = typeof id === 'string' ? new ObjectId(id) : id;
    return usersCol.findOne({ _id: objId });
  }

  static async updateLastLogin(id: ObjectId, newPasswordHash?: string): Promise<void> {
    const usersCol = getCollection<UserDoc>('user');
    const $set: Partial<UserDoc> = { last_login: new Date() };
    if (newPasswordHash) {
      $set.password = newPasswordHash;
    }
    await usersCol.updateOne({ _id: id }, { $set });
  }

  static async findCompany(query: { _id?: ObjectId; company_id?: string }): Promise<CompanyDoc | null> {
    const companiesCol = getCollection<CompanyDoc>('company');
    return companiesCol.findOne(query);
  }

  static async createCompany(doc: Omit<CompanyDoc, '_id'>): Promise<ObjectId> {
    const companiesCol = getCollection<CompanyDoc>('company');
    const res = await companiesCol.insertOne(doc as CompanyDoc);
    return res.insertedId;
  }

  static async createUser(doc: Omit<UserDoc, '_id'>): Promise<ObjectId> {
    const usersCol = getCollection<UserDoc>('user');
    const res = await usersCol.insertOne(doc as UserDoc);
    return res.insertedId;
  }

  static async deleteCompanyById(id: ObjectId): Promise<void> {
    const companiesCol = getCollection<CompanyDoc>('company');
    await companiesCol.deleteOne({ _id: id });
  }
}

export const AuthRepository = createModuleRepoProxy('auth', MongoAuthRepository, PgAuthRepository);
