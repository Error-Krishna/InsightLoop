import { ObjectId } from 'mongodb';
import { AuthRepository, type CompanyDoc } from './auth.repository.js';
import { isPgErrorCode } from '../../db/pg/compat.js';
import { hashPasswordAsync, needsPasswordRehash, verifyPasswordAsync } from '../../utils/crypto.js';
import { getActiveTransactionSession, withOptionalTransaction } from '../../db/transaction.js';
import { BadRequestError, UnauthorizedError, BadGatewayError } from '../../utils/errors.js';
import { generateTokens, verifyToken } from '../../utils/jwt.js';
import { env } from '../../config/env.js';
import { logger } from '../../utils/logger.js';
import type { GoogleLoginInput, LoginInput, SignupInput } from '@insightloop/shared';
import crypto from 'node:crypto';

export class AuthService {
  static async login(input: LoginInput) {
    const normalizedEmail = input.email.trim().toLowerCase();
    const user = await AuthRepository.findUserByEmail(normalizedEmail);

    if (!user?.password) {
      throw new UnauthorizedError('Invalid email or password.');
    }

    const isValid = await verifyPasswordAsync(input.password, user.password);
    if (!isValid) {
      throw new UnauthorizedError('Invalid email or password.');
    }

    let rehashedPassword: string | undefined;
    if (env.REHASH_PASSWORDS_ON_LOGIN && needsPasswordRehash(user.password)) {
      rehashedPassword = await hashPasswordAsync(input.password);
    }

    // Update last login (and gradually upgrade hash to Argon2id when enabled)
    await AuthRepository.updateLastLogin(user._id, rehashedPassword);

    // Fetch associated company
    let company = null;
    if (user.company) {
      const companyQuery = ObjectId.isValid(user.company)
        ? { _id: new ObjectId(user.company) }
        : { company_id: String(user.company) };
      company = await AuthRepository.findCompany(companyQuery);
    }

    const companyId = company?.company_id ?? (user.company_id ? String(user.company_id) : '');
    const companyName = company?.name ?? 'My Company';

    const tokens = generateTokens(
      { _id: user._id, email: user.email, name: user.name ?? '', role: user.role },
      companyId
    );

    return {
      tokens,
      user: {
        id: user._id.toString(),
        name: user.name ?? '',
        email: user.email,
        company_id: companyId,
        company_name: companyName,
        role: user.role ?? 'owner',
      },
    };
  }

  static async signup(input: SignupInput) {
    const email = input.email.trim().toLowerCase();
    const existing = await AuthRepository.findUserByEmail(email);
    if (existing) {
      throw new BadRequestError('Email already registered.');
    }

    const companyName = (input.company ?? input.company_name ?? `${input.name}'s Company`).trim();
    const companyId = crypto.randomUUID();

    const companyDoc = {
      company_id: companyId,
      name: companyName,
      business_type: 'Data & Insights Platform',
      email,
      created_at: new Date(),
      updated_at: new Date(),
      workspace_settings: {
        ai_assistant_enabled: true,
        ai_order_intelligence_enabled: true,
        ai_notebook_enabled: true,
      },
    };

    const hashedPassword = await hashPasswordAsync(input.password);

    const userDocBase = {
      name: input.name.trim(),
      email,
      username: email.split('@')[0],
      password: hashedPassword,
      subscription: 'Pro Plan (₹499/mo)',
      notifications: { comments: true, weekly_summary: false, updates: true },
      created_at: new Date(),
      last_login: new Date(),
    };

    let userId: ObjectId;
    let nonTxCompanyId: ObjectId | null = null;
    try {
      const { result } = await withOptionalTransaction(async () => {
        const compId = await AuthRepository.createCompany(companyDoc);
        if (!getActiveTransactionSession()) {
          nonTxCompanyId = compId;
        }
        return AuthRepository.createUser({ ...userDocBase, company: compId });
      });
      userId = result;
    } catch (err: unknown) {
      if (nonTxCompanyId) {
        await AuthRepository.deleteCompanyById(nonTxCompanyId);
      }
      const isDupKey =
        (err as { code?: number })?.code === 11000 ||
        isPgErrorCode(err, '23505') ||
        /E11000|duplicate key/i.test((err as Error)?.message || '');
      if (isDupKey) {
        throw new BadRequestError('Email already registered.');
      }
      throw err;
    }

    const tokens = generateTokens(
      { _id: userId, email, name: input.name.trim(), role: 'owner' },
      companyId
    );

    return {
      tokens,
      user: {
        id: userId.toString(),
        name: input.name.trim(),
        email,
        company_id: companyId,
        company_name: companyName,
        role: 'owner',
      },
    };
  }

  static async refresh(token: string) {
    const payload = verifyToken(token, 'refresh');
    const user = await AuthRepository.findUserById(payload.user_id);
    if (!user) {
      throw new UnauthorizedError('Token is invalid or expired', 'token_not_valid');
    }

    const { access } = generateTokens(
      { _id: user._id, email: user.email, name: user.name ?? '', role: user.role },
      payload.company_id
    );

    return { access };
  }

  static async googleLogin(input: GoogleLoginInput) {
    const rawToken = input.credential ?? input.id_token;
    if (!rawToken) {
      throw new BadRequestError('Missing Google credential.');
    }

    const token = encodeURIComponent(rawToken);
    const tokeninfoBase = env.GOOGLE_TOKENINFO_URL || 'https://oauth2.googleapis.com/tokeninfo';
    const tokeninfoUrl = `${tokeninfoBase}?id_token=${token}`;

    let response: Response;
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => {
        controller.abort();
      }, 10000);
      try {
        response = await fetch(tokeninfoUrl, { signal: controller.signal });
      } finally {
        clearTimeout(timeoutId);
      }
    } catch (err: unknown) {
      logger.error({ err }, 'Google tokeninfo request failed');
      throw new BadGatewayError('Could not verify Google credential.');
    }

    if (!response.ok) {
      throw new UnauthorizedError('Invalid or expired Google credential.');
    }

    const data = (await response.json()) as {
      aud?: string;
      email?: string;
      email_verified?: string | boolean;
      name?: string;
    };

    const expectedClientId = env.GOOGLE_CLIENT_ID;
    if (!expectedClientId || data.aud !== expectedClientId) {
      logger.warn({ aud: data.aud, expectedClientId }, 'Google token audience mismatch');
      throw new UnauthorizedError('Google credential was not issued for this application.');
    }

    const email = (data.email ?? '').trim().toLowerCase();
    if (!email) {
      throw new BadRequestError('Google account has no email.');
    }

    if (data.email_verified !== 'true' && data.email_verified !== true) {
      throw new UnauthorizedError('Google email is not verified.');
    }

    const name = data.name?.trim() || email.split('@')[0];

    let user = await AuthRepository.findUserByEmail(email);
    let company: CompanyDoc | null = null;

    if (!user) {
      const companyId = crypto.randomUUID();
      const randomPassword = await hashPasswordAsync(crypto.randomBytes(32).toString('hex'));
      let nonTxCompId: ObjectId | null = null;
      try {
        const { result } = await withOptionalTransaction(async () => {
          const compId = await AuthRepository.createCompany({
            company_id: companyId,
            name: `${name}'s Company`,
            email,
            business_type: 'Data & Insights Platform',
            workspace_settings: {
              ai_assistant_enabled: true,
              ai_order_intelligence_enabled: true,
              ai_notebook_enabled: true,
            },
            created_at: new Date(),
            updated_at: new Date(),
          });
          if (!getActiveTransactionSession()) {
            nonTxCompId = compId;
          }
          const userId = await AuthRepository.createUser({
            name,
            email,
            username: email.split('@')[0],
            password: randomPassword,
            company: compId,
            subscription: 'Pro Plan (₹499/mo)',
            notifications: { comments: true, weekly_summary: false, updates: true },
            created_at: new Date(),
            last_login: new Date(),
          });
          const createdUser = await AuthRepository.findUserById(userId);
          const createdCompany = await AuthRepository.findCompany({ _id: compId });
          return { createdUser, createdCompany };
        });
        user = result.createdUser;
        company = result.createdCompany;
      } catch (err: unknown) {
        if (nonTxCompId) {
          await AuthRepository.deleteCompanyById(nonTxCompId);
        }
        // Handle race condition: another concurrent request created the user first
        const isDup =
          (err && typeof err === 'object' && 'code' in err && (err as { code: number }).code === 11000) ||
          isPgErrorCode(err, '23505') ||
          /E11000|duplicate key/i.test((err as Error)?.message || '');
        if (isDup) {
          user = await AuthRepository.findUserByEmail(email);
          if (user?.company) {
            const companyQuery = ObjectId.isValid(user.company)
              ? { _id: new ObjectId(user.company) }
              : { company_id: String(user.company) };
            company = await AuthRepository.findCompany(companyQuery);
          }
        } else {
          throw err;
        }
      }
    } else {
      await AuthRepository.updateLastLogin(user._id);
      if (user.company) {
        const companyQuery = ObjectId.isValid(user.company)
          ? { _id: new ObjectId(user.company) }
          : { company_id: String(user.company) };
        company = await AuthRepository.findCompany(companyQuery);
      }
    }

    if (!user) {
      throw new UnauthorizedError('Invalid or expired Google credential.');
    }

    const companyId = company?.company_id ?? (user.company_id ? String(user.company_id) : '');
    const tokens = generateTokens(
      { _id: user._id, email: user.email, name: user.name ?? '', role: user.role },
      companyId
    );

    return {
      tokens,
      user: {
        id: user._id.toString(),
        name: user.name ?? '',
        email: user.email,
        company_id: companyId,
        company_name: company?.name ?? `${name}'s Company`,
        role: user.role ?? 'owner',
      },
    };
  }
}
