import { z } from 'zod';
import {
  WHATSAPP_CONNECTION_STATES,
  WHATSAPP_ONBOARDING_MODES,
  WHATSAPP_PROVIDERS,
} from '../constants.js';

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
