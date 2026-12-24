import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import path from 'node:path';
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { and, eq } from 'drizzle-orm';
import { StorageRepository } from './storage.repository.js';
import { storageObjects } from '../../db/schema/index.js';
import { isPgConfigured, withSystemBypassRls } from '../../db/postgres.js';
import { resolveCompanyPgUuid } from '../../db/migration/idMap.js';
import { getClient } from '../../db/mongo.js';
import { BadRequestError } from '../../utils/errors.js';
import { env } from '../../config/env.js';
import { logger } from '../../utils/logger.js';

export interface StorageDriver {
  save(filePath: string, buffer: Buffer, mimeType?: string): Promise<string>;
  read(filePath: string): Promise<Buffer | null>;
  delete(filePath: string): Promise<boolean>;
  exists(filePath: string): Promise<boolean>;
}

const ALLOWED_STORAGE_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/gif',
  'image/webp',
  'image/svg+xml',
  'application/pdf',
  'text/csv',
  'text/plain',
  'application/json',
  'application/octet-stream',
  'audio/ogg',
  'audio/opus',
  'audio/mpeg',
  'audio/mp4',
  'audio/amr',
  'audio/aac',
  'audio/wav',
  'audio/webm',
  'video/mp4',
  'application/msword',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
]);

export function validateStoragePath(filePath: string): void {
  if (!filePath || typeof filePath !== 'string') {
    throw new BadRequestError('Invalid or insecure file path.');
  }

  // Reject path traversal, null bytes, absolute paths, backslashes
  if (
    filePath.includes('..') ||
    filePath.includes('\0') ||
    filePath.includes('\\') ||
    filePath.startsWith('/')
  ) {
    throw new BadRequestError('Invalid or insecure file path.');
  }
}

export function buildCompanyStoragePath(companyId: string, folder: string, filename: string): string {
  const safeCompany = companyId.replace(/[^a-zA-Z0-9_-]/g, '_');
  const safeFolder = folder.replace(/[^a-zA-Z0-9_-]/g, '_');
  const safeFile = path.basename(filename).replace(/[^a-zA-Z0-9._-]/g, '_');
  const full = `${safeFolder}/${safeCompany}/${safeFile}`;
  validateStoragePath(full);
  return full;
}

export function validateUploadPayload(buffer: Buffer, mimeType: string): void {
  const maxBytes = (env.STORAGE_MAX_FILE_MB || 15) * 1024 * 1024;
  if (buffer.length > maxBytes) {
    throw new BadRequestError(`File size exceeds maximum limit of ${env.STORAGE_MAX_FILE_MB || 15}MB.`);
  }
  const cleanMime = mimeType.split(';')[0].trim().toLowerCase();
  if (!ALLOWED_STORAGE_MIME_TYPES.has(cleanMime)) {
    throw new BadRequestError(`Unsupported file MIME type: ${cleanMime}`);
  }
}

export function getMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.gif':
      return 'image/gif';
    case '.webp':
      return 'image/webp';
    case '.svg':
      return 'image/svg+xml';
    case '.pdf':
      return 'application/pdf';
    case '.csv':
      return 'text/csv';
    case '.json':
      return 'application/json';
    case '.txt':
      return 'text/plain';
    default:
      return 'application/octet-stream';
  }
}

function isS3NotFoundError(err: unknown): boolean {
  const errObj = err as { name?: string; Code?: string; $metadata?: { httpStatusCode?: number } };
  return (
    errObj?.name === 'NoSuchKey' ||
    errObj?.name === 'NotFound' ||
    errObj?.Code === 'NoSuchKey' ||
    errObj?.$metadata?.httpStatusCode === 404
  );
}

export class GridFSStorageDriver implements StorageDriver {
  private bucketName: string;

  constructor(bucketName = 'media') {
    this.bucketName = bucketName;
  }

  async save(filePath: string, buffer: Buffer, mimeType?: string): Promise<string> {
    validateStoragePath(filePath);
    const detectedMime = mimeType ?? getMimeType(filePath);
    validateUploadPayload(buffer, detectedMime);

    const bucket = StorageRepository.getBucket(this.bucketName);

    // Remove existing file with the same filename to ensure idempotent overwrite
    await this.delete(filePath);

    return new Promise((resolve, reject) => {
      const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
      const uploadStream = bucket.openUploadStream(filePath, {
        metadata: {
          mimeType: detectedMime,
          sha256,
          uploadedAt: new Date(),
        },
      });

      const readable = new Readable();
      readable.push(buffer);
      readable.push(null);

      readable
        .pipe(uploadStream)
        .on('error', reject)
        .on('finish', () => {
          resolve(`/media/${filePath}`);
        });
    });
  }

  async read(filePath: string): Promise<Buffer | null> {
    validateStoragePath(filePath);
    const fileDoc = await StorageRepository.findFile(this.bucketName, filePath);
    if (!fileDoc) {
      return null;
    }

    const bucket = StorageRepository.getBucket(this.bucketName);
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      const downloadStream = bucket.openDownloadStream(fileDoc._id);

      downloadStream.on('data', (chunk: Buffer) => {
        chunks.push(chunk);
      });

      downloadStream.on('error', (err) => {
        reject(err);
      });

      downloadStream.on('end', () => {
        resolve(Buffer.concat(chunks));
      });
    });
  }

  async delete(filePath: string): Promise<boolean> {
    validateStoragePath(filePath);
    const files = await StorageRepository.findFiles(this.bucketName, filePath);

    if (files.length === 0) {
      return false;
    }

    for (const file of files) {
      await StorageRepository.deleteFileById(this.bucketName, file._id);
    }
    return true;
  }

  async exists(filePath: string): Promise<boolean> {
    validateStoragePath(filePath);
    const count = await StorageRepository.countFiles(this.bucketName, filePath);
    return count > 0;
  }
}

export class PgStorageDriver implements StorageDriver {
  private async resolveOptionalCompanyUuid(filePath: string): Promise<string | null> {
    const parts = filePath.split('/');
    if (parts.length < 3 || !parts[1]) return null;
    try {
      return await resolveCompanyPgUuid(parts[1]);
    } catch {
      // SILENT-FALLBACK-REASON: System/test exports or pre-company paths store null company reference safely
      return null;
    }
  }

  async save(filePath: string, buffer: Buffer, mimeType?: string): Promise<string> {
    validateStoragePath(filePath);
    const detectedMime = mimeType ?? getMimeType(filePath);
    validateUploadPayload(buffer, detectedMime);

    const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
    const companyUuid = await this.resolveOptionalCompanyUuid(filePath);
    const now = new Date();

    await withSystemBypassRls(async (tx) => {
      await tx
        .insert(storageObjects)
        .values({
          companyId: companyUuid,
          storageKey: filePath,
          mimeType: detectedMime,
          sizeBytes: buffer.length,
          sha256,
          data: buffer,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: storageObjects.storageKey,
          set: {
            companyId: companyUuid,
            mimeType: detectedMime,
            sizeBytes: buffer.length,
            sha256,
            data: buffer,
            updatedAt: now,
          },
        });
    });

    return `/media/${filePath}`;
  }

  async read(filePath: string): Promise<Buffer | null> {
    validateStoragePath(filePath);
    const rows = await withSystemBypassRls((tx) =>
      tx
        .select({ data: storageObjects.data })
        .from(storageObjects)
        .where(eq(storageObjects.storageKey, filePath))
        .limit(1)
    );
    if (rows.length === 0) return null;
    return Buffer.isBuffer(rows[0].data) ? rows[0].data : Buffer.from(rows[0].data);
  }

  async delete(filePath: string): Promise<boolean> {
    validateStoragePath(filePath);
    const deleted = await withSystemBypassRls((tx) =>
      tx
        .delete(storageObjects)
        .where(eq(storageObjects.storageKey, filePath))
        .returning({ id: storageObjects.id })
    );
    return deleted.length > 0;
  }

  async exists(filePath: string): Promise<boolean> {
    validateStoragePath(filePath);
    const rows = await withSystemBypassRls((tx) =>
      tx
        .select({ id: storageObjects.id })
        .from(storageObjects)
        .where(and(eq(storageObjects.storageKey, filePath)))
        .limit(1)
    );
    return rows.length > 0;
  }
}

export interface S3DriverOptions {
  client?: S3Client;
  bucketName?: string;
}

export class S3StorageDriver implements StorageDriver {
  private pgFallbackDriver: PgStorageDriver;
  private gridFsFallbackDriver: GridFSStorageDriver;
  private client: S3Client | null;
  private bucketName: string;
  private isConfigured: boolean;

  constructor(options: S3DriverOptions = {}) {
    this.pgFallbackDriver = new PgStorageDriver();
    this.gridFsFallbackDriver = new GridFSStorageDriver();
    this.bucketName = options.bucketName ?? env.S3_BUCKET_NAME;

    if (options.client && this.bucketName) {
      this.client = options.client;
      this.isConfigured = true;
    } else if (this.bucketName && (env.AWS_REGION || env.S3_ENDPOINT)) {
      this.client = new S3Client({
        region: env.AWS_REGION || 'auto',
        endpoint: env.S3_ENDPOINT || undefined,
        forcePathStyle: env.S3_FORCE_PATH_STYLE || Boolean(env.S3_ENDPOINT),
        credentials:
          env.AWS_ACCESS_KEY_ID && env.AWS_SECRET_ACCESS_KEY
            ? {
                accessKeyId: env.AWS_ACCESS_KEY_ID,
                secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
              }
            : undefined,
      });
      this.isConfigured = true;
    } else {
      this.client = null;
      this.isConfigured = false;
    }
  }

  private getFallbackDriver(): StorageDriver {
    if (env.DB_BACKEND === 'postgres' || (isPgConfigured() && !getClient())) {
      return this.pgFallbackDriver;
    }
    return this.gridFsFallbackDriver;
  }

  async save(filePath: string, buffer: Buffer, mimeType?: string): Promise<string> {
    validateStoragePath(filePath);
    const detectedMime = mimeType ?? getMimeType(filePath);
    validateUploadPayload(buffer, detectedMime);

    if (!this.isConfigured || !this.client) {
      return this.getFallbackDriver().save(filePath, buffer, detectedMime);
    }

    const digestHex = crypto.createHash('sha256').update(buffer).digest('hex');
    const digestBase64 = crypto.createHash('sha256').update(buffer).digest('base64');

    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucketName,
        Key: filePath,
        Body: buffer,
        ContentType: detectedMime,
        ChecksumSHA256: digestBase64,
        Metadata: {
          sha256: digestHex,
        },
      })
    );

    return `/media/${filePath}`;
  }

  async read(filePath: string): Promise<Buffer | null> {
    validateStoragePath(filePath);
    if (!this.isConfigured || !this.client) {
      return this.getFallbackDriver().read(filePath);
    }

    try {
      const response = await this.client.send(
        new GetObjectCommand({
          Bucket: this.bucketName,
          Key: filePath,
        })
      );
      if (response.Body && 'transformToByteArray' in response.Body) {
        const bytes = await response.Body.transformToByteArray();
        return Buffer.from(bytes);
      }
      return null;
    } catch (err: unknown) {
      if (isS3NotFoundError(err)) {
        // Dual-read PG/GridFS fallback for migrated assets when object is not yet in S3
        return this.getFallbackDriver().read(filePath);
      }
      logger.error({ err, key: filePath }, 'Error reading object from S3/R2');
      throw err;
    }
  }

  async delete(filePath: string): Promise<boolean> {
    validateStoragePath(filePath);
    if (!this.isConfigured || !this.client) {
      return this.getFallbackDriver().delete(filePath);
    }

    let s3Deleted = false;
    try {
      await this.client.send(
        new DeleteObjectCommand({
          Bucket: this.bucketName,
          Key: filePath,
        })
      );
      s3Deleted = true;
    } catch (err: unknown) {
      if (!isS3NotFoundError(err)) {
        throw err;
      }
    }
    const fallbackDeleted = await this.getFallbackDriver().delete(filePath);
    return s3Deleted || fallbackDeleted;
  }

  async exists(filePath: string): Promise<boolean> {
    validateStoragePath(filePath);
    if (!this.isConfigured || !this.client) {
      return this.getFallbackDriver().exists(filePath);
    }

    try {
      await this.client.send(
        new HeadObjectCommand({
          Bucket: this.bucketName,
          Key: filePath,
        })
      );
      return true;
    } catch (err: unknown) {
      if (isS3NotFoundError(err)) {
        return this.getFallbackDriver().exists(filePath);
      }
      throw err;
    }
  }

  async getPresignedDownloadUrl(filePath: string, expiresInSec = 300): Promise<string | null> {
    validateStoragePath(filePath);
    if (!this.isConfigured || !this.client) {
      return null;
    }
    return getSignedUrl(
      this.client,
      new GetObjectCommand({ Bucket: this.bucketName, Key: filePath }),
      { expiresIn: expiresInSec }
    );
  }

  async getPresignedUploadUrl(
    filePath: string,
    mimeType: string,
    expiresInSec = 300
  ): Promise<string | null> {
    validateStoragePath(filePath);
    const cleanMime = mimeType.split(';')[0].trim().toLowerCase();
    if (!ALLOWED_STORAGE_MIME_TYPES.has(cleanMime)) {
      throw new BadRequestError(`Unsupported file MIME type: ${cleanMime}`);
    }
    if (!this.isConfigured || !this.client) {
      return null;
    }
    return getSignedUrl(
      this.client,
      new PutObjectCommand({ Bucket: this.bucketName, Key: filePath, ContentType: cleanMime }),
      { expiresIn: expiresInSec }
    );
  }
}

export class StorageService {
  private static instance: StorageDriver | null = null;

  public static resetDriver(): void {
    this.instance = null;
  }

  public static getDriver(): StorageDriver {
    if (!this.instance) {
      const driverType = env.STORAGE_DRIVER;
      if (driverType === 's3') {
        this.instance = new S3StorageDriver();
      } else if (driverType === 'postgres' || (driverType === 'local' && env.DB_BACKEND === 'postgres')) {
        this.instance = new PgStorageDriver();
      } else {
        this.instance = new GridFSStorageDriver();
      }
    }
    return this.instance;
  }

  public static async save(filePath: string, buffer: Buffer, mimeType?: string): Promise<string> {
    return this.getDriver().save(filePath, buffer, mimeType);
  }

  public static async read(filePath: string): Promise<Buffer | null> {
    return this.getDriver().read(filePath);
  }

  public static async delete(filePath: string): Promise<boolean> {
    return this.getDriver().delete(filePath);
  }

  public static async exists(filePath: string): Promise<boolean> {
    return this.getDriver().exists(filePath);
  }

  public static async getPresignedDownloadUrl(filePath: string, expiresInSec = 300): Promise<string | null> {
    const driver = this.getDriver();
    if (driver instanceof S3StorageDriver) {
      return driver.getPresignedDownloadUrl(filePath, expiresInSec);
    }
    return null;
  }

  public static async getPresignedUploadUrl(
    filePath: string,
    mimeType: string,
    expiresInSec = 300
  ): Promise<string | null> {
    const driver = this.getDriver();
    if (driver instanceof S3StorageDriver) {
      return driver.getPresignedUploadUrl(filePath, mimeType, expiresInSec);
    }
    return null;
  }
}
