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

export const USER_ROLES = ['owner', 'admin', 'accountant', 'worker', 'staff'] as const;
export type UserRole = typeof USER_ROLES[number];

export const WHATSAPP_ADMIN_ROLES = [
  'owner',
  'admin',
  'accountant',
  'sales',
  'operations',
  'staff',
] as const;
export type WhatsAppAdminRole = typeof WHATSAPP_ADMIN_ROLES[number];

export const WHATSAPP_AUTOMATION_EVENTS = [
  'invoice_created',
  'invoice_converted_pakka',
  'payment_received',
  'payment_reminder',
  'order_confirmed',
  'order_in_production',
  'order_ready_to_ship',
  'order_dispatched',
] as const;
export type WhatsAppAutomationEvent = typeof WHATSAPP_AUTOMATION_EVENTS[number];

export const WHATSAPP_AUTOMATION_MODES = ['auto_send', 'require_approval', 'disabled'] as const;
export type WhatsAppAutomationMode = typeof WHATSAPP_AUTOMATION_MODES[number];

export const WHATSAPP_TEMPLATE_CATEGORIES = ['UTILITY', 'MARKETING', 'AUTHENTICATION'] as const;
export type WhatsAppTemplateCategory = typeof WHATSAPP_TEMPLATE_CATEGORIES[number];

export const WHATSAPP_TEMPLATE_STATUSES = [
  'APPROVED',
  'PENDING',
  'REJECTED',
  'PAUSED',
  'DISABLED',
] as const;
export type WhatsAppTemplateStatus = typeof WHATSAPP_TEMPLATE_STATUSES[number];

export const WHATSAPP_OUTBOX_STATUSES = [
  'queued',
  'processing',
  'submitted',
  'sent',
  'delivered',
  'read',
  'failed',
  'cancelled',
] as const;
export type WhatsAppOutboxStatus = typeof WHATSAPP_OUTBOX_STATUSES[number];

export const WHATSAPP_MESSAGE_INTENTS = [
  'ORDER_INTENT',
  'PRODUCT_ENQUIRY',
  'INVOICE_REQUEST',
  'PAYMENT_NOTIFICATION',
  'DELIVERY_ENQUIRY',
  'COMPLAINT_OR_RETURN',
  'GENERAL',
  'NOTE_COMMAND',
  'UNKNOWN',
] as const;
export type WhatsAppMessageIntent = typeof WHATSAPP_MESSAGE_INTENTS[number];

export const NOTE_INTENTS = [
  'RECEIVE_PAYMENT',
  'WORKER_PAYMENT',
  'FINANCIAL_SETTLEMENT',
  'RECORD_PURCHASE',
  'RECORD_EXPENSE',
  'UPDATE_RECEIVABLE',
  'UPDATE_PAYABLE',
  'CREATE_REMINDER',
  'ADD_NOTE',
  'BILL_MANAGEMENT',
  'WORKER_MANAGEMENT',
  'INVENTORY_MANAGEMENT',
  'WAREHOUSE_MANAGEMENT',
  'ASSIGNMENT_MANAGEMENT',
  'LEDGER_MANAGEMENT',
  'SETTINGS_MANAGEMENT',
  'ANALYTICS_OR_EXPORT',
  'NAVIGATION',
  'UNKNOWN',
] as const;
export type NoteIntent = typeof NOTE_INTENTS[number];

export const NOTE_CHANNELS = ['website', 'whatsapp'] as const;
export type NoteChannel = typeof NOTE_CHANNELS[number];

export const NOTE_INTERPRETATION_STATUSES = [
  'RECEIVED',
  'INTERPRETING',
  'NEEDS_CLARIFICATION',
  'PROPOSAL_CREATED',
  'FAILED',
] as const;
export type NoteInterpretationStatus = typeof NOTE_INTERPRETATION_STATUSES[number];

export const PROPOSAL_STATUSES = [
  'DRAFT',
  'NEEDS_CLARIFICATION',
  'PENDING_APPROVAL',
  'APPROVED',
  'EXECUTING',
  'EXECUTED',
  'REJECTED',
  'EXECUTION_FAILED',
  'SUPERSEDED',
  'EXPIRED',
] as const;
export type ProposalStatus = typeof PROPOSAL_STATUSES[number];

export const ACTION_CODES = [
  'CREATE_ORDER_DRAFT',
  'CONFIRM_ORDER',
  'UPDATE_BILL',
  'CONVERT_BILL_TO_PAKKA',
  'DELETE_BILL',
  'CREATE_SHIPMENT',
  'DOWNLOAD_BILL_PDF',
  'SEND_BILL_WHATSAPP',
  'CREATE_WORKER',
  'UPDATE_WORKER',
  'DELETE_WORKER',
  'ASSIGN_MATERIAL',
  'COMPLETE_ASSIGNMENT',
  'CANCEL_ASSIGNMENT',
  'CREATE_INVENTORY_ITEM',
  'UPDATE_INVENTORY_ITEM',
  'DELETE_INVENTORY_ITEM',
  'CREATE_WAREHOUSE',
  'UPDATE_WAREHOUSE',
  'DELETE_WAREHOUSE',
  'RECORD_CUSTOMER_RECEIPT',
  'RECORD_WORKER_PAYMENT',
  'RECORD_PURCHASE_DRAFT',
  'RECORD_EXPENSE',
  'RECORD_TRANSFER',
  'UPDATE_RECEIVABLE',
  'UPDATE_PAYABLE',
  'REVERSE_LEDGER_GROUP',
  'UPDATE_PROFILE_SETTINGS',
  'CREATE_REMINDER',
  'ANALYTICS_QUERY',
  'EXPORT_REPORT',
  'NAVIGATE_PAGE',
  'ADD_NOTE',
] as const;
export type ActionCode = typeof ACTION_CODES[number];

export const LEDGER_ACCOUNT_TYPES = [
  'CASH_BANK',
  'CUSTOMER_RECEIVABLE',
  'CUSTOMER_ADVANCE_LIABILITY',
  'WORKER_PAYABLE',
  'WORKER_ADVANCE_ASSET',
  'SUPPLIER_PAYABLE',
  'EXPENSE_CLEARING',
] as const;
export type LedgerAccountType = typeof LEDGER_ACCOUNT_TYPES[number];

export const ACCOUNTING_CLASSIFICATIONS = [
  'INVOICE_RECEIPT',
  'CUSTOMER_ADVANCE',
  'WORKER_SETTLEMENT',
  'WORKER_WAGE_EXPENSE',
  'WORKER_ADVANCE',
  'BILL_EXPENSE',
  'ACCOUNT_TRANSFER',
  'OPERATIONAL_CRUD',
  'ANALYTICS_READ',
  'INFO_NOTE',
] as const;
export type AccountingClassification = typeof ACCOUNTING_CLASSIFICATIONS[number];
