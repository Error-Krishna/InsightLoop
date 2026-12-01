import type {
  WhatsAppMessageDirection,
  WhatsAppMessageType,
  WhatsAppProvider,
  WhatsAppProviderStatus,
} from '@insightloop/shared';

export interface MetaCredentials {
  phoneNumberId: string;
  accessToken: string;
  apiVersion?: string;
}

export interface OpenWACredentials {
  baseUrl: string;
  apiKey: string;
}

export interface ProviderSendResult {
  providerMessageId: string | null;
  rawResponse: unknown;
}

export interface NormalizedWebhookMessage {
  providerMessageId: string;
  direction: WhatsAppMessageDirection;
  fromPhone: string;
  toPhone: string;
  contactName: string | null;
  type: WhatsAppMessageType;
  text: string | null;
  mediaId: string | null;
  mimeType: string | null;
  filename: string | null;
  timestamp: Date;
  raw: unknown;
}

export interface NormalizedWebhookStatus {
  providerMessageId: string;
  recipientPhone: string;
  status: WhatsAppProviderStatus;
  timestamp: Date;
  errorCode: number | null;
  errorMessage: string | null;
  isAuthError: boolean;
  raw: unknown;
}

export interface ParsedWebhookEntry {
  provider: WhatsAppProvider;
  wabaId: string | null;
  phoneNumberId: string | null;
  displayNumber: string | null;
  field: string;
  messages: NormalizedWebhookMessage[];
  statuses: NormalizedWebhookStatus[];
}
