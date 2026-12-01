import crypto from 'node:crypto';
import { env } from '../config/env.js';
import { ValidationError } from './errors.js';

const DEV_TEST_FALLBACK_KEY = 'dev-only-meta-token-encryption-key-not-for-prod-use';
const CIPHER_PREFIX = 'v1';

function deriveAesKey(rawKey?: string): Buffer {
  const configured = (rawKey ?? env.META_TOKEN_ENCRYPTION_KEY ?? '').trim();
  if (!configured) {
    if (env.NODE_ENV === 'production') {
      throw new ValidationError(
        'META_TOKEN_ENCRYPTION_KEY is required in production to encrypt or decrypt WhatsApp credentials.'
      );
    }
    return crypto.createHash('sha256').update(DEV_TEST_FALLBACK_KEY, 'utf8').digest();
  }
  if (configured.length < 16) {
    throw new ValidationError('META_TOKEN_ENCRYPTION_KEY must be at least 16 characters.');
  }
  return crypto.createHash('sha256').update(configured, 'utf8').digest();
}

export function encryptSecret(plaintext: string, rawKey?: string): string {
  if (!plaintext) {
    throw new ValidationError('Cannot encrypt an empty secret.');
  }
  const key = deriveAesKey(rawKey);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${CIPHER_PREFIX}:${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function decryptSecret(payload: string, rawKey?: string): string {
  const parts = payload.split(':');
  if (parts.length !== 4 || parts[0] !== CIPHER_PREFIX) {
    throw new ValidationError('Invalid encrypted secret payload format.');
  }
  const [, ivB64, tagB64, cipherB64] = parts;
  const key = deriveAesKey(rawKey);
  const iv = Buffer.from(ivB64, 'base64');
  const authTag = Buffer.from(tagB64, 'base64');
  const encrypted = Buffer.from(cipherB64, 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
  return decrypted.toString('utf8');
}

export function verifyMetaWebhookSignature(
  rawBody: Buffer | undefined,
  signatureHeader: string | undefined,
  appSecret: string
): boolean {
  if (!rawBody || rawBody.length === 0 || !signatureHeader || !appSecret) {
    return false;
  }
  if (!signatureHeader.startsWith('sha256=')) {
    return false;
  }
  const providedHex = signatureHeader.slice('sha256='.length).trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(providedHex)) {
    return false;
  }
  const expectedHex = crypto
    .createHmac('sha256', appSecret)
    .update(rawBody)
    .digest('hex');

  const providedBuf = Buffer.from(providedHex, 'hex');
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (providedBuf.length !== expectedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(providedBuf, expectedBuf);
}
