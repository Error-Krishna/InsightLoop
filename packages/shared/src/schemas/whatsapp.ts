import { z } from 'zod';
import {
  WHATSAPP_ADMIN_ROLES,
  WHATSAPP_AUTOMATION_EVENTS,
  WHATSAPP_AUTOMATION_MODES,
  WHATSAPP_CONNECTION_STATES,
  WHATSAPP_ONBOARDING_MODES,
  WHATSAPP_PROVIDERS,
  WHATSAPP_TEMPLATE_CATEGORIES,
} from '../constants.js';

export const WhatsAppBusinessProfileSchema = z.object({
  about: z.string().trim().max(139).optional().nullable(),
  address: z.string().trim().max(256).optional().nullable(),
  description: z.string().trim().max(512).optional().nullable(),
  email: z.string().trim().email().or(z.literal('')).optional().nullable(),
  vertical: z.string().trim().max(64).optional().nullable(),
  websites: z.array(z.string().trim().url()).max(2).optional().default([]),
  profile_picture_url: z.string().trim().optional().nullable(),
});

export type WhatsAppBusinessProfile = z.infer<typeof WhatsAppBusinessProfileSchema>;

export const WhatsAppConnectSchema = z.object({
  provider: z.enum(WHATSAPP_PROVIDERS).optional().default('meta'),
  onboarding_mode: z.enum(WHATSAPP_ONBOARDING_MODES).optional().default('manual_pilot'),
  waba_id: z.string().trim().min(1, 'WhatsApp Business Account ID (WABA ID) is required.'),
  phone_number_id: z.string().trim().min(1, 'Phone Number ID is required.'),
  display_number: z.string().trim().min(5, 'Display phone number is required.'),
  access_token: z.string().trim().min(10, 'Access token is required.'),
  permissions: z.array(z.string().trim().min(1)).optional().default([]),
});

export type WhatsAppConnectInput = z.infer<typeof WhatsAppConnectSchema>;

export const WhatsAppEmbeddedSignupSchema = z.object({
  code: z.string().trim().min(4, 'Meta authorization code is required.'),
  waba_id: z.string().trim().optional(),
  phone_number_id: z.string().trim().optional(),
  display_number: z.string().trim().optional(),
  onboarding_mode: z.enum(WHATSAPP_ONBOARDING_MODES).optional().default('cloud_api'),
  redirect_uri: z.string().trim().optional(),
});

export type WhatsAppEmbeddedSignupInput = z.infer<typeof WhatsAppEmbeddedSignupSchema>;

export const WhatsAppTestSendSchema = z.object({
  to_phone: z.string().trim().min(7, 'Recipient phone number is required.'),
  mode: z.enum(['text', 'template']).optional().default('text'),
  text: z.string().trim().max(4096).optional(),
  template_name: z.string().trim().optional(),
  language_code: z.string().trim().optional().default('en_US'),
});

export type WhatsAppTestSendInput = z.infer<typeof WhatsAppTestSendSchema>;

export const WhatsAppConnectionStatusSchema = z.object({
  connected: z.boolean(),
  feature_status: z.enum(['available', 'in_development']).optional(),
  provider: z.enum(WHATSAPP_PROVIDERS),
  onboarding_mode: z.enum(WHATSAPP_ONBOARDING_MODES).nullable(),
  status: z.enum(WHATSAPP_CONNECTION_STATES),
  waba_id: z.string().nullable(),
  phone_number_id: z.string().nullable(),
  display_number: z.string().nullable(),
  permissions: z.array(z.string()),
  token_configured: z.boolean(),
  connected_by: z.string().nullable(),
  last_webhook_at: z.string().nullable(),
  last_send_at: z.string().nullable(),
  last_receive_at: z.string().nullable(),
  last_error: z.string().nullable(),
  updated_at: z.string().nullable(),
  verified_name: z.string().nullable().optional(),
  quality_rating: z.string().nullable().optional(),
  messaging_limit_tier: z.string().nullable().optional(),
  is_official_business_account: z.boolean().optional(),
  coexistence_status: z.string().nullable().optional(),
  business_profile: WhatsAppBusinessProfileSchema.nullable().optional(),
  embedded_signup_enabled: z.boolean().optional(),
});

export type WhatsAppConnectionStatus = z.infer<typeof WhatsAppConnectionStatusSchema>;

export const SendBillWhatsAppSchema = z.object({
  contactId: z.string().trim().optional(),
  phone: z.string().trim().optional(),
  phoneNumber: z.string().trim().optional(),
  template: z.string().trim().optional(),
  languageCode: z.string().trim().optional(),
});

export type SendBillWhatsAppInput = z.infer<typeof SendBillWhatsAppSchema>;

export const SendInboxMessageSchema = z.object({
  conversationId: z.string().trim().min(1, 'Conversation ID is required.'),
  type: z.enum(['text', 'template', 'document']).optional().default('text'),
  text: z.string().trim().max(4096).optional(),
  templateName: z.string().trim().optional(),
  languageCode: z.string().trim().optional().default('en_US'),
  billId: z.string().trim().optional(),
});

export type SendInboxMessageInput = z.infer<typeof SendInboxMessageSchema>;

export const WhatsAppTemplateCreateSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2)
    .max(512)
    .regex(/^[a-z0-9_]+$/, 'Template name must be lowercase alphanumeric with underscores.'),
  category: z.enum(WHATSAPP_TEMPLATE_CATEGORIES).default('UTILITY'),
  language: z.string().trim().min(2).max(20).default('en_US'),
  header_type: z.enum(['NONE', 'TEXT', 'DOCUMENT']).default('NONE'),
  header_text: z.string().trim().max(60).optional(),
  body_text: z.string().trim().min(1, 'Template body text is required.').max(1024),
  footer_text: z.string().trim().max(60).optional(),
  example_values: z.array(z.string()).optional().default([]),
});

export type WhatsAppTemplateCreateInput = z.infer<typeof WhatsAppTemplateCreateSchema>;

export const WhatsAppAutomationRuleSchema = z.object({
  event_key: z.enum(WHATSAPP_AUTOMATION_EVENTS),
  enabled: z.boolean(),
  mode: z.enum(WHATSAPP_AUTOMATION_MODES),
  template_name: z.string().trim().min(1).max(128).default('bill_share'),
  language_code: z.string().trim().min(2).max(20).default('en_US'),
  attach_pdf: z.boolean().default(true),
  custom_note: z.string().trim().max(300).optional().nullable(),
});

export type WhatsAppAutomationRuleInput = z.infer<typeof WhatsAppAutomationRuleSchema>;

export const WhatsAppAdminPermissionsSchema = z.object({
  can_view_sales: z.boolean().default(true),
  can_view_customers: z.boolean().default(true),
  can_manage_customers: z.boolean().default(false),
  can_view_inventory: z.boolean().default(true),
  can_manage_inventory: z.boolean().default(false),
  can_create_bills: z.boolean().default(false),
  can_send_invoices: z.boolean().default(false),
  can_record_payments: z.boolean().default(false),
  can_manage_orders: z.boolean().default(false),
  can_manage_workers: z.boolean().default(false),
  require_confirmation_for_writes: z.boolean().default(true),
});

export type WhatsAppAdminPermissions = z.infer<typeof WhatsAppAdminPermissionsSchema>;

export const WhatsAppAdminUserUpsertSchema = z.object({
  phone: z.string().trim().min(7, 'Phone number is required.'),
  display_name: z.string().trim().min(1, 'Display name is required.').max(120),
  email: z.string().trim().email().or(z.literal('')).optional().nullable(),
  role: z.enum(WHATSAPP_ADMIN_ROLES).default('staff'),
  permissions: WhatsAppAdminPermissionsSchema.optional(),
  is_active: z.boolean().default(true),
});

export type WhatsAppAdminUserUpsertInput = z.infer<typeof WhatsAppAdminUserUpsertSchema>;

export const WhatsAppConversationControlSchema = z.object({
  automation_paused: z.boolean().optional(),
  assigned_to: z.string().trim().max(120).optional().nullable(),
  opt_in_status: z.enum(['unknown', 'opted_in', 'opted_out']).optional(),
  needs_human: z.boolean().optional(),
});

export type WhatsAppConversationControlInput = z.infer<typeof WhatsAppConversationControlSchema>;

export const WhatsAppSendReminderSchema = z.object({
  billId: z.string().trim().min(1, 'Bill ID is required.'),
  phone: z.string().trim().optional(),
  customNote: z.string().trim().max(500).optional(),
  requireApproval: z.boolean().optional().default(false),
});

export type WhatsAppSendReminderInput = z.infer<typeof WhatsAppSendReminderSchema>;
