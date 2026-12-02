import { normalizePhoneNumber, type WhatsAppMessageType, type WhatsAppProviderStatus } from '@insightloop/shared';
import { env } from '../../config/env.js';
import { ValidationError } from '../../utils/errors.js';
import { verifyMetaWebhookSignature } from '../../utils/tokenCrypto.js';
import type {
  MetaCredentials,
  NormalizedWebhookMessage,
  NormalizedWebhookStatus,
  ParsedWebhookEntry,
  ProviderSendResult,
} from '../../types/whatsapp.js';

export class MetaApiError extends ValidationError {
  override name = 'MetaApiError';
  public readonly isAuthError: boolean;
  public readonly httpStatus: number;
  public readonly graphCode?: number;

  constructor(message: string, options?: { isAuthError?: boolean; httpStatus?: number; graphCode?: number }) {
    super(message);
    this.isAuthError = Boolean(options?.isAuthError);
    this.httpStatus = options?.httpStatus ?? 400;
    this.graphCode = options?.graphCode;
  }
}

function getApiVersion(override?: string): string {
  return (override || env.META_GRAPH_API_VERSION || 'v24.0').trim();
}

async function readSafeErrorText(res: Response): Promise<string> {
  if (typeof res.text === 'function') {
    try {
      return (await res.text()) || res.statusText;
    } catch {
      return res.statusText;
    }
  }
  return res.statusText;
}

function parseMetaErrorBody(rawText: string, status: number): { message: string; isAuthError: boolean; graphCode?: number } {
  try {
    const parsed = JSON.parse(rawText) as {
      error?: { message?: string; type?: string; code?: number; error_subcode?: number };
    };
    const errObj = parsed?.error;
    if (errObj) {
      const code = typeof errObj.code === 'number' ? errObj.code : undefined;
      const isAuth =
        status === 401 ||
        status === 403 ||
        code === 190 ||
        code === 102 ||
        errObj.type === 'OAuthException';
      const rawMsg = errObj.message || `Meta Graph API error (HTTP ${status})`;
      const message =
        isAuth && !/token|expired|revoked/i.test(rawMsg)
          ? `${rawMsg} (Meta WhatsApp OAuth token expired or invalid — generate a new token and reconnect)`
          : rawMsg;
      return {
        message,
        isAuthError: isAuth,
        graphCode: code,
      };
    }
  } catch {
    // SILENT-FALLBACK-REASON: Non-JSON error body from upstream Graph API falls back to status text
  }
  return {
    message: rawText || `Meta Graph API error (HTTP ${status})`,
    isAuthError: status === 401 || status === 403,
  };
}

function extractMessageContent(msg: Record<string, unknown>): {
  type: WhatsAppMessageType;
  text: string | null;
  mediaId: string | null;
  mimeType: string | null;
  filename: string | null;
} {
  const rawType = typeof msg.type === 'string' ? msg.type : 'unknown';

  if (rawType === 'text') {
    const textObj = msg.text as { body?: unknown } | undefined;
    return {
      type: 'text',
      text: typeof textObj?.body === 'string' ? textObj.body : null,
      mediaId: null,
      mimeType: null,
      filename: null,
    };
  }

  if (rawType === 'document' || rawType === 'image' || rawType === 'audio' || rawType === 'video') {
    const mediaObj = msg[rawType] as {
      id?: unknown;
      mime_type?: unknown;
      filename?: unknown;
      caption?: unknown;
    } | undefined;
    return {
      type: rawType,
      text: typeof mediaObj?.caption === 'string' ? mediaObj.caption : null,
      mediaId: typeof mediaObj?.id === 'string' ? mediaObj.id : null,
      mimeType: typeof mediaObj?.mime_type === 'string' ? mediaObj.mime_type : null,
      filename: typeof mediaObj?.filename === 'string' ? mediaObj.filename : null,
    };
  }

  if (rawType === 'button') {
    const btn = msg.button as { text?: unknown } | undefined;
    return {
      type: 'text',
      text: typeof btn?.text === 'string' ? btn.text : null,
      mediaId: null,
      mimeType: null,
      filename: null,
    };
  }

  if (rawType === 'interactive') {
    const interactive = msg.interactive as {
      button_reply?: { title?: unknown };
      list_reply?: { title?: unknown };
    } | undefined;
    const replyText =
      typeof interactive?.button_reply?.title === 'string'
        ? interactive.button_reply.title
        : typeof interactive?.list_reply?.title === 'string'
        ? interactive.list_reply.title
        : null;
    return {
      type: 'text',
      text: replyText,
      mediaId: null,
      mimeType: null,
      filename: null,
    };
  }

  return {
    type: 'unknown',
    text: null,
    mediaId: null,
    mimeType: null,
    filename: null,
  };
}

function mapStatusString(status: unknown): WhatsAppProviderStatus {
  if (status === 'sent' || status === 'delivered' || status === 'read' || status === 'failed') {
    return status;
  }
  return 'queued';
}

export class MetaWhatsAppAdapter {
  static verifySignature(rawBody: Buffer | undefined, signatureHeader: string | undefined, appSecret = env.META_APP_SECRET): boolean {
    return verifyMetaWebhookSignature(rawBody, signatureHeader, appSecret);
  }

  static async uploadMedia(
    creds: MetaCredentials,
    buffer: Buffer,
    mimeType: string,
    filename: string
  ): Promise<{ mediaId: string }> {
    const apiVersion = getApiVersion(creds.apiVersion);
    const form = new FormData();
    form.append('file', new Blob([buffer], { type: mimeType }), filename);
    form.append('messaging_product', 'whatsapp');
    form.append('type', mimeType);

    const res = await fetch(`https://graph.facebook.com/${apiVersion}/${creds.phoneNumberId}/media`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${creds.accessToken}` },
      body: form,
    });

    if (!res.ok) {
      const errBody = await readSafeErrorText(res);
      const parsed = parseMetaErrorBody(errBody, res.status);
      throw new MetaApiError(`Failed to upload media to WhatsApp: ${parsed.message}`, {
        isAuthError: parsed.isAuthError,
        httpStatus: res.status,
        graphCode: parsed.graphCode,
      });
    }

    const data = (await res.json()) as { id?: string };
    if (!data.id) {
      throw new MetaApiError('Meta media upload succeeded without returning a media id.');
    }
    return { mediaId: data.id };
  }

  static async sendText(creds: MetaCredentials, toPhone: string, text: string): Promise<ProviderSendResult> {
    const apiVersion = getApiVersion(creds.apiVersion);
    const to = normalizePhoneNumber(toPhone);

    const res = await fetch(`https://graph.facebook.com/${apiVersion}/${creds.phoneNumberId}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${creds.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to,
        type: 'text',
        text: { preview_url: false, body: text },
      }),
    });

    if (!res.ok) {
      const errBody = await readSafeErrorText(res);
      const parsed = parseMetaErrorBody(errBody, res.status);
      throw new MetaApiError(`Failed to send WhatsApp text message: ${parsed.message}`, {
        isAuthError: parsed.isAuthError,
        httpStatus: res.status,
        graphCode: parsed.graphCode,
      });
    }

    const rawResponse = (await res.json()) as { messages?: { id?: string }[] };
    const providerMessageId = rawResponse?.messages?.[0]?.id ?? null;
    return { providerMessageId, rawResponse };
  }

  static async sendTemplate(
    creds: MetaCredentials,
    toPhone: string,
    templateName: string,
    languageCode: string,
    components: unknown[] = []
  ): Promise<ProviderSendResult> {
    const apiVersion = getApiVersion(creds.apiVersion);
    const to = normalizePhoneNumber(toPhone);

    const res = await fetch(`https://graph.facebook.com/${apiVersion}/${creds.phoneNumberId}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${creds.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to,
        type: 'template',
        template: {
          name: templateName,
          language: { code: languageCode },
          ...(components.length > 0 ? { components } : {}),
        },
      }),
    });

    if (!res.ok) {
      const errBody = await readSafeErrorText(res);
      const parsed = parseMetaErrorBody(errBody, res.status);
      throw new MetaApiError(`Failed to send WhatsApp message: ${parsed.message}`, {
        isAuthError: parsed.isAuthError,
        httpStatus: res.status,
        graphCode: parsed.graphCode,
      });
    }

      const rawResponse = (await res.json()) as { messages?: { id?: string }[] };
    const providerMessageId = rawResponse?.messages?.[0]?.id ?? null;
    return { providerMessageId, rawResponse };
  }

  static async sendDocument(
    creds: MetaCredentials,
    toPhone: string,
    mediaId: string,
    filename: string,
    caption?: string
  ): Promise<ProviderSendResult> {
    const apiVersion = getApiVersion(creds.apiVersion);
    const to = normalizePhoneNumber(toPhone);

    const res = await fetch(`https://graph.facebook.com/${apiVersion}/${creds.phoneNumberId}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${creds.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to,
        type: 'document',
        document: {
          id: mediaId,
          filename,
          ...(caption ? { caption } : {}),
        },
      }),
    });

    if (!res.ok) {
      const errBody = await readSafeErrorText(res);
      const parsed = parseMetaErrorBody(errBody, res.status);
      throw new MetaApiError(`Failed to send WhatsApp document: ${parsed.message}`, {
        isAuthError: parsed.isAuthError,
        httpStatus: res.status,
        graphCode: parsed.graphCode,
      });
    }

    const rawResponse = (await res.json()) as { messages?: { id?: string }[] };
    const providerMessageId = rawResponse?.messages?.[0]?.id ?? null;
    return { providerMessageId, rawResponse };
  }

  static async downloadMedia(
    creds: MetaCredentials,
    mediaId: string
  ): Promise<{ buffer: Buffer; mimeType: string }> {
    const apiVersion = getApiVersion(creds.apiVersion);
    const metaRes = await fetch(`https://graph.facebook.com/${apiVersion}/${mediaId}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${creds.accessToken}` },
    });

    if (!metaRes.ok) {
      const errBody = await readSafeErrorText(metaRes);
      const parsed = parseMetaErrorBody(errBody, metaRes.status);
      throw new MetaApiError(`Failed to inspect WhatsApp media metadata: ${parsed.message}`, {
        isAuthError: parsed.isAuthError,
        httpStatus: metaRes.status,
        graphCode: parsed.graphCode,
      });
    }

    const metaJson = (await metaRes.json()) as { url?: string; mime_type?: string };
    if (!metaJson.url) {
      throw new MetaApiError('Meta media lookup succeeded without returning a download URL.');
    }

    const binRes = await fetch(metaJson.url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${creds.accessToken}` },
    });

    if (!binRes.ok) {
      const errBody = await readSafeErrorText(binRes);
      const parsed = parseMetaErrorBody(errBody, binRes.status);
      throw new MetaApiError(`Failed to download WhatsApp media binary: ${parsed.message}`, {
        isAuthError: parsed.isAuthError,
        httpStatus: binRes.status,
        graphCode: parsed.graphCode,
      });
    }

    const arrayBuf = await binRes.arrayBuffer();
    return {
      buffer: Buffer.from(arrayBuf),
      mimeType: metaJson.mime_type || binRes.headers.get('content-type') || 'application/octet-stream',
    };
  }

  static parseWebhook(payload: unknown): ParsedWebhookEntry[] {
    if (!payload || typeof payload !== 'object') {
      return [];
    }
    const root = payload as { object?: unknown; entry?: unknown[] };
    if (root.object !== 'whatsapp_business_account' || !Array.isArray(root.entry)) {
      return [];
    }

    const parsedEntries: ParsedWebhookEntry[] = [];

    for (const rawEntry of root.entry) {
      if (!rawEntry || typeof rawEntry !== 'object') continue;
      const entryObj = rawEntry as { id?: unknown; changes?: unknown[] };
      const wabaId = typeof entryObj.id === 'string' ? entryObj.id : null;
      const changes = Array.isArray(entryObj.changes) ? entryObj.changes : [];

      for (const rawChange of changes) {
        if (!rawChange || typeof rawChange !== 'object') continue;
        const changeObj = rawChange as { field?: unknown; value?: Record<string, unknown> };
        const field = typeof changeObj.field === 'string' ? changeObj.field : 'unknown';
        const value = changeObj.value && typeof changeObj.value === 'object' ? changeObj.value : {};

        const metadata =
          value.metadata && typeof value.metadata === 'object'
            ? (value.metadata as { phone_number_id?: unknown; display_phone_number?: unknown })
            : {};
        const phoneNumberId = typeof metadata.phone_number_id === 'string' ? metadata.phone_number_id : null;
        const displayNumber = typeof metadata.display_phone_number === 'string' ? metadata.display_phone_number : null;

        const contactNames = new Map<string, string>();
        if (Array.isArray(value.contacts)) {
          for (const c of value.contacts) {
            if (c && typeof c === 'object') {
              const contact = c as { wa_id?: unknown; profile?: { name?: unknown } };
              if (typeof contact.wa_id === 'string' && typeof contact.profile?.name === 'string') {
                contactNames.set(normalizePhoneNumber(contact.wa_id), contact.profile.name);
              }
            }
          }
        }

        const messages: NormalizedWebhookMessage[] = [];
        const rawMessages = Array.isArray(value.messages) ? value.messages : [];
        const rawEchoes = Array.isArray(value.message_echoes) ? value.message_echoes : [];

        const pushNormalizedMsg = (rawMsg: unknown, isEcho: boolean) => {
          if (!rawMsg || typeof rawMsg !== 'object') return;
          const m = rawMsg as Record<string, unknown>;
          const id = typeof m.id === 'string' ? m.id : '';
          if (!id) return;

          const fromRaw = typeof m.from === 'string' ? m.from : '';
          const toRaw = typeof m.to === 'string' ? m.to : displayNumber || '';
          const fromPhone = normalizePhoneNumber(fromRaw);
          const toPhone = normalizePhoneNumber(toRaw);
          const tsNum = Number(m.timestamp);
          const timestamp = Number.isFinite(tsNum) && tsNum > 0 ? new Date(tsNum * 1000) : new Date();
          const extracted = extractMessageContent(m);

          messages.push({
            providerMessageId: id,
            direction: isEcho ? 'owner_echo' : 'inbound',
            fromPhone,
            toPhone,
            contactName: contactNames.get(fromPhone) ?? null,
            type: extracted.type,
            text: extracted.text,
            mediaId: extracted.mediaId,
            mimeType: extracted.mimeType,
            filename: extracted.filename,
            timestamp,
            raw: m,
          });
        };

        const isEchoField = field === 'smb_message_echoes' || field === 'message_echoes';
        for (const m of rawMessages) pushNormalizedMsg(m, isEchoField);
        for (const echo of rawEchoes) pushNormalizedMsg(echo, true);

        const statuses: NormalizedWebhookStatus[] = [];
        if (Array.isArray(value.statuses)) {
          for (const rawStatus of value.statuses) {
            if (!rawStatus || typeof rawStatus !== 'object') continue;
            const s = rawStatus as Record<string, unknown>;
            const id = typeof s.id === 'string' ? s.id : '';
            if (!id) continue;
            const tsNum = Number(s.timestamp);
            const timestamp = Number.isFinite(tsNum) && tsNum > 0 ? new Date(tsNum * 1000) : new Date();
            const errors = Array.isArray(s.errors) ? (s.errors as { code?: unknown; title?: unknown; message?: unknown }[]) : [];
            const firstErr = errors[0];
            const errorCode = typeof firstErr?.code === 'number' ? firstErr.code : null;
            const errorMessage =
              typeof firstErr?.message === 'string'
                ? firstErr.message
                : typeof firstErr?.title === 'string'
                ? firstErr.title
                : null;
            const isAuthError =
              errorCode === 190 ||
              errorCode === 102 ||
              Boolean(errorMessage && /token|expired|revoked|oauth|permission/i.test(errorMessage));

            statuses.push({
              providerMessageId: id,
              recipientPhone: normalizePhoneNumber(typeof s.recipient_id === 'string' ? s.recipient_id : ''),
              status: mapStatusString(s.status),
              timestamp,
              errorCode,
              errorMessage,
              isAuthError,
              raw: s,
            });
          }
        }

        parsedEntries.push({
          provider: 'meta',
          wabaId,
          phoneNumberId,
          displayNumber,
          field,
          messages,
          statuses,
        });
      }
    }

    return parsedEntries;
  }
}
