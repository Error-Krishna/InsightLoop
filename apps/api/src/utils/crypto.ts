import crypto from 'node:crypto';
import { promisify } from 'node:util';
import argon2 from 'argon2';
import { env } from '../config/env.js';

const DEFAULT_ITERATIONS = 600000;
const ALGORITHM = 'pbkdf2_sha256';
const pbkdf2Async = promisify(crypto.pbkdf2);

function parsePbkdf2Hash(djangoHash: string): { iterations: number; salt: string; expectedHash: string } | null {
  if (!djangoHash) return null;
  const parts = djangoHash.split('$');
  if (parts.length !== 4) return null;

  const [algorithm, iterationsStr, salt, expectedHash] = parts;
  if (algorithm !== 'pbkdf2_sha256') {
    return null;
  }

  const iterations = parseInt(iterationsStr, 10);
  if (Number.isNaN(iterations) || iterations <= 0 || !salt || !expectedHash) {
    return null;
  }

  return { iterations, salt, expectedHash };
}

function timingSafeCompareBase64(expectedHash: string, calculatedKey: string): boolean {
  const expectedBuffer = Buffer.from(expectedHash, 'utf-8');
  const calculatedBuffer = Buffer.from(calculatedKey, 'utf-8');
  if (expectedBuffer.length !== calculatedBuffer.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuffer, calculatedBuffer);
}

/**
 * Verifies a plain password against a Django-formatted PBKDF2 hash synchronously.
 * Preserved for legacy callers and cross-validation tests.
 */
export function verifyPassword(password: string, djangoHash: string): boolean {
  if (!djangoHash || !password) return false;
  const parsed = parsePbkdf2Hash(djangoHash);
  if (!parsed) return false;

  const calculatedKey = crypto
    .pbkdf2Sync(password, parsed.salt, parsed.iterations, 32, 'sha256')
    .toString('base64');

  return timingSafeCompareBase64(parsed.expectedHash, calculatedKey);
}

/**
 * Hashes a plain password using Django's exact pbkdf2_sha256 format synchronously.
 * Preserved for legacy test fixtures; production auth paths use hashPasswordAsync (Argon2id).
 */
export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(12).toString('base64').replace(/\+/g, '.').slice(0, 16);
  const hash = crypto
    .pbkdf2Sync(password, salt, DEFAULT_ITERATIONS, 32, 'sha256')
    .toString('base64');

  return `${ALGORITHM}$${DEFAULT_ITERATIONS}$${salt}$${hash}`;
}

/**
 * Generates an Argon2id password hash asynchronously off the Node.js event loop.
 */
export async function hashPasswordAsync(password: string): Promise<string> {
  return argon2.hash(password, {
    type: argon2.argon2id,
    memoryCost: env.ARGON2_MEMORY_COST,
    timeCost: env.ARGON2_TIME_COST,
    parallelism: env.ARGON2_PARALLELISM,
  });
}

/**
 * Verifies a plain password asynchronously against either an Argon2id PHC hash
 * or a legacy Django pbkdf2_sha256 hash without blocking the event loop.
 */
export async function verifyPasswordAsync(password: string, storedHash: string): Promise<boolean> {
  if (!password || !storedHash) return false;

  if (storedHash.startsWith('$argon2')) {
    try {
      return await argon2.verify(storedHash, password);
    } catch {
      // SILENT-FALLBACK-REASON: Malformed Argon2 hash fails password verification safely
      return false;
    }
  }

  const parsed = parsePbkdf2Hash(storedHash);
  if (!parsed) return false;

  const derived = await pbkdf2Async(password, parsed.salt, parsed.iterations, 32, 'sha256');
  return timingSafeCompareBase64(parsed.expectedHash, derived.toString('base64'));
}

/**
 * Returns true if the stored hash uses a legacy algorithm (e.g. PBKDF2) or
 * weaker Argon2id parameters than currently configured.
 */
export function needsPasswordRehash(storedHash: string): boolean {
  if (!storedHash) return false;
  if (storedHash.startsWith('pbkdf2_sha256$')) {
    return true;
  }
  if (storedHash.startsWith('$argon2')) {
    try {
      return argon2.needsRehash(storedHash, {
        memoryCost: env.ARGON2_MEMORY_COST,
        timeCost: env.ARGON2_TIME_COST,
        parallelism: env.ARGON2_PARALLELISM,
      });
    } catch {
      // SILENT-FALLBACK-REASON: Unparseable hash triggers rehash after verified fallback
      return true;
    }
  }
  return true;
}
