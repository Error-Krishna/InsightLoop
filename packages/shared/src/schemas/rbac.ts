import { z } from 'zod';
import {
  ALL_PERMISSION_KEYS,
  PERMISSION_COMBINATION_MODES,
  type PermissionKey,
} from '../rbac.js';

const PermissionKeySchema = z.enum(
  ALL_PERMISSION_KEYS as unknown as [PermissionKey, ...PermissionKey[]]
);

export const StrongPasswordSchema = z
  .string()
  .min(8, 'Password must be at least 8 characters long.')
  .max(128, 'Password must be at most 128 characters.')
  .refine((val) => /[a-z]/.test(val), 'Password must include at least one lowercase letter.')
  .refine((val) => /[A-Z]/.test(val), 'Password must include at least one uppercase letter.')
  .refine((val) => /\d/.test(val), 'Password must include at least one number.');

export const BootstrapSetupSchema = z.object({
  owner_name: z.string().trim().min(1, 'Owner name is required.').max(120),
  owner_email: z.preprocess(
    (v) => (typeof v === 'string' ? v.trim().toLowerCase() : v),
    z.string().email('Valid owner email is required.')
  ),
  owner_username: z
    .string()
    .trim()
    .min(3, 'Username must be at least 3 characters.')
    .max(60)
    .regex(/^[a-zA-Z0-9._-]+$/, 'Username may contain letters, numbers, dots, underscores, and hyphens.')
    .optional(),
  owner_phone: z.string().trim().max(30).optional(),
  password: StrongPasswordSchema,
  company_name: z.string().trim().min(1).max(160).default('Shiv Shambhu Jute'),
  timezone: z.string().trim().min(1).max(80).default('Asia/Kolkata'),
  currency: z.string().trim().min(1).max(10).default('INR'),
  financial_year_start_month: z.coerce.number().int().min(1).max(12).default(4),
  address: z.string().trim().max(500).optional(),
  gst_number: z.string().trim().max(30).optional(),
  company_email: z
    .preprocess(
      (v) => (typeof v === 'string' && v.trim() === '' ? undefined : typeof v === 'string' ? v.trim().toLowerCase() : v),
      z.string().email().optional()
    ),
  company_phone: z.string().trim().max(30).optional(),
  setup_token: z.string().trim().optional(),
});

export type BootstrapSetupInput = z.infer<typeof BootstrapSetupSchema>;

export const CreateStaffUserSchema = z.object({
  name: z.string().trim().min(1, 'Staff name is required.').max(120),
  email: z.preprocess(
    (v) => (typeof v === 'string' ? v.trim().toLowerCase() : v),
    z.string().email('Valid email address is required.')
  ),
  username: z
    .string()
    .trim()
    .min(3, 'Username must be at least 3 characters.')
    .max(60)
    .regex(/^[a-zA-Z0-9._-]+$/, 'Username may contain letters, numbers, dots, underscores, and hyphens.')
    .optional(),
  phone: z.string().trim().max(30).optional().nullable(),
  location: z.string().trim().max(120).optional().nullable(),
  role_ids: z.array(z.string().trim().min(1)).min(1, 'At least one role must be assigned.'),
  initial_password: StrongPasswordSchema.optional(),
  generate_invite: z.boolean().optional().default(false),
  must_change_password: z.boolean().optional().default(true),
});

export type CreateStaffUserInput = z.infer<typeof CreateStaffUserSchema>;

export const UpdateStaffUserSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  email: z
    .preprocess(
      (v) => (typeof v === 'string' ? v.trim().toLowerCase() : v),
      z.string().email('Valid email address is required.')
    )
    .optional(),
  username: z
    .string()
    .trim()
    .min(3)
    .max(60)
    .regex(/^[a-zA-Z0-9._-]+$/)
    .optional(),
  phone: z.string().trim().max(30).optional().nullable(),
  location: z.string().trim().max(120).optional().nullable(),
  role_ids: z.array(z.string().trim().min(1)).min(1).optional(),
  is_active: z.boolean().optional(),
  must_change_password: z.boolean().optional(),
});

export type UpdateStaffUserInput = z.infer<typeof UpdateStaffUserSchema>;

export const CreateRoleSchema = z.object({
  name: z.string().trim().min(2, 'Role name must be at least 2 characters.').max(80),
  description: z.string().trim().max(400).optional().default(''),
  permissions: z.array(PermissionKeySchema).default([]),
  is_active: z.boolean().optional().default(true),
});

export type CreateRoleInput = z.infer<typeof CreateRoleSchema>;

export const UpdateRoleSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  description: z.string().trim().max(400).optional(),
  permissions: z.array(PermissionKeySchema).optional(),
  is_active: z.boolean().optional(),
});

export type UpdateRoleInput = z.infer<typeof UpdateRoleSchema>;

export const SecuritySettingsSchema = z.object({
  permission_combination_mode: z.enum(PERMISSION_COMBINATION_MODES).optional(),
  require_2fa_for_owners: z.boolean().optional(),
  require_2fa_for_all: z.boolean().optional(),
  max_failed_login_attempts: z.coerce.number().int().min(3).max(20).optional(),
  lockout_duration_minutes: z.coerce.number().int().min(1).max(1440).optional(),
  session_idle_timeout_minutes: z.coerce.number().int().min(5).max(43200).optional(),
});

export type SecuritySettingsInput = z.infer<typeof SecuritySettingsSchema>;

export const UpsertApprovalRuleSchema = z.object({
  action_type: z.string().trim().min(2).max(80),
  label: z.string().trim().min(2).max(120),
  description: z.string().trim().max(400).optional().default(''),
  enabled: z.boolean().default(true),
  threshold_amount: z.coerce.number().min(0).nullable().optional(),
  required_permission: PermissionKeySchema.optional().default('approvals.approve'),
  approver_role_slugs: z.array(z.string().trim().min(1)).min(1).default(['owner']),
});

export type UpsertApprovalRuleInput = z.infer<typeof UpsertApprovalRuleSchema>;
