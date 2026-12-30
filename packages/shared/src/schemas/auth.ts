import { z } from 'zod';
import { StrongPasswordSchema } from './rbac.js';

export const LoginSchema = z
  .object({
    identifier: z.preprocess(
      (val) => (typeof val === 'string' ? val.trim().toLowerCase() : val),
      z.string().min(1, 'Email or username is required.').optional()
    ),
    email: z.preprocess(
      (val) => (typeof val === 'string' ? val.trim().toLowerCase() : val),
      z.string().min(1, 'Email or username is required.').optional()
    ),
    password: z.string().min(1, 'Password is required.'),
    totp_code: z.string().trim().optional(),
  })
  .refine((data) => Boolean((data.identifier ?? data.email ?? '').trim()), {
    message: 'Email or username is required.',
    path: ['identifier'],
  });

export type LoginInput = z.infer<typeof LoginSchema>;

export const SignupSchema = z.object({
  name: z.string().min(1, 'Name is required.'),
  email: z.preprocess((val) => (typeof val === 'string' ? val.trim().toLowerCase() : val), z.string().email('A valid email address is required.')),
  password: z.string().min(6, 'Password must be at least 6 characters.'),
  company: z.string().optional(),
  company_name: z.string().optional(),
}).refine(data => Boolean(data.company ?? data.company_name), {
  message: 'Please provide a company name.',
  path: ['company_name'],
});

export type SignupInput = z.infer<typeof SignupSchema>;

export const RefreshTokenSchema = z.object({
  refresh: z.string().min(1, 'Refresh token is required.'),
});

export type RefreshTokenInput = z.infer<typeof RefreshTokenSchema>;

export const GoogleLoginSchema = z.object({
  credential: z.string().optional(),
  id_token: z.string().optional(),
}).refine(data => Boolean(data.credential ?? data.id_token), {
  message: 'Google credential or id_token is required.',
  path: ['credential'],
});

export type GoogleLoginInput = z.infer<typeof GoogleLoginSchema>;

export const ChangePasswordSchema = z.object({
  current_password: z.string().min(1, 'Current password is required.').optional(),
  new_password: StrongPasswordSchema,
});

export type ChangePasswordInput = z.infer<typeof ChangePasswordSchema>;

export const ForgotPasswordSchema = z.object({
  identifier: z.preprocess(
    (val) => (typeof val === 'string' ? val.trim().toLowerCase() : val),
    z.string().min(1, 'Email or username is required.')
  ),
});

export type ForgotPasswordInput = z.infer<typeof ForgotPasswordSchema>;

export const ResetPasswordSchema = z.object({
  token: z.string().trim().min(1, 'Reset token is required.'),
  new_password: StrongPasswordSchema,
});

export type ResetPasswordInput = z.infer<typeof ResetPasswordSchema>;

export const VerifyTwoFactorSchema = z.object({
  code: z.string().trim().min(6, 'Verification code is required.').max(16),
});

export type VerifyTwoFactorInput = z.infer<typeof VerifyTwoFactorSchema>;
