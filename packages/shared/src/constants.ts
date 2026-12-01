export const BILL_TYPES = ['kacha', 'pakka'] as const;
export type BillType = typeof BILL_TYPES[number];

export const PAYMENT_STATUSES = ['unpaid', 'partial', 'paid', 'over_received'] as const;
export type PaymentStatus = typeof PAYMENT_STATUSES[number];

export const ORDER_STATUSES = ['draft', 'confirmed', 'in_production', 'ready_to_ship', 'partially_shipped', 'shipped', 'closed'] as const;
export type OrderStatus = typeof ORDER_STATUSES[number];

export const INVENTORY_ITEM_TYPES = ['finished', 'semi_finished', 'raw'] as const;
export type InventoryItemType = typeof INVENTORY_ITEM_TYPES[number];

export const MATERIAL_ASSIGNMENT_STATUSES = ['open', 'completed', 'cancelled'] as const;
export type MaterialAssignmentStatus = typeof MATERIAL_ASSIGNMENT_STATUSES[number];

export const STOCK_MOVEMENT_TYPES = ['raw_issue', 'raw_return', 'production_in', 'shipment_out'] as const;
export type StockMovementType = typeof STOCK_MOVEMENT_TYPES[number];

export const WS_CLOSE_CODES = {
  NORMAL: 1000,
  UNAUTHORIZED: 4001,
  COMPANY_MISMATCH: 4002,
} as const;

export const DEFAULT_PAGE_SIZE = 50;

export const WHATSAPP_PROVIDERS = ['meta', 'openwa'] as const;
export type WhatsAppProvider = typeof WHATSAPP_PROVIDERS[number];

export const WHATSAPP_ONBOARDING_MODES = ['cloud_api', 'coexistence', 'manual_pilot'] as const;
export type WhatsAppOnboardingMode = typeof WHATSAPP_ONBOARDING_MODES[number];

export const WHATSAPP_CONNECTION_STATES = [
  'NOT_CONNECTED',
  'PENDING_SETUP',
  'CONNECTED',
  'DEGRADED',
  'REAUTH_REQUIRED',
  'DISCONNECTING',
  'DISCONNECTED',
] as const;
export type WhatsAppConnectionState = typeof WHATSAPP_CONNECTION_STATES[number];

export const WHATSAPP_MESSAGE_DIRECTIONS = ['inbound', 'outbound', 'owner_echo'] as const;
export type WhatsAppMessageDirection = typeof WHATSAPP_MESSAGE_DIRECTIONS[number];

export const WHATSAPP_MESSAGE_TYPES = [
  'text',
  'document',
  'image',
  'audio',
  'video',
  'template',
  'unknown',
] as const;
export type WhatsAppMessageType = typeof WHATSAPP_MESSAGE_TYPES[number];

export const WHATSAPP_PROVIDER_STATUSES = [
  'queued',
  'sent',
  'delivered',
  'read',
  'failed',
  'received',
] as const;
export type WhatsAppProviderStatus = typeof WHATSAPP_PROVIDER_STATUSES[number];

export const WHATSAPP_PROCESSING_STATUSES = [
  'pending',
  'processed',
  'quarantined_unknown_tenant',
  'failed',
] as const;
export type WhatsAppProcessingStatus = typeof WHATSAPP_PROCESSING_STATUSES[number];
