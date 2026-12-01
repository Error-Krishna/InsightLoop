import { normalizePhoneNumber } from '@insightloop/shared';
import { ValidationError } from '../../utils/errors.js';
import type { OpenWACredentials, ProviderSendResult } from '../../types/whatsapp.js';

export class OpenWAAdapterError extends ValidationError {
  override name = 'OpenWASendError';
}

export class OpenWAWhatsAppAdapter {
  private static async getActiveSessionId(creds: OpenWACredentials): Promise<string> {
    const sessionRes = await fetch(`${creds.baseUrl}/api/sessions`, {
      headers: { 'x-api-key': creds.apiKey },
    });
    if (!sessionRes.ok) {
      throw new OpenWAAdapterError(`OpenWA session query failed: ${sessionRes.statusText}`);
    }
    const sessions = (await sessionRes.json()) as { id: string; status: string }[];
    const activeSession = sessions.find((s) => s.status === 'ready') || sessions[0];
    if (!activeSession) {
      throw new OpenWAAdapterError('No active OpenWA session found.');
    }
    return activeSession.id;
  }

  static async sendDocument(
    creds: OpenWACredentials,
    toPhone: string,
    pdfBytes: Buffer,
    filename: string,
    mimetype = 'application/pdf'
  ): Promise<ProviderSendResult> {
    const phone = normalizePhoneNumber(toPhone);
    const sessionId = await this.getActiveSessionId(creds);
    const sendRes = await fetch(`${creds.baseUrl}/api/sessions/${sessionId}/messages/send-document`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': creds.apiKey,
      },
      body: JSON.stringify({
        chatId: `${phone}@c.us`,
        base64: pdfBytes.toString('base64'),
        filename,
        mimetype,
      }),
    });

    if (!sendRes.ok) {
      throw new OpenWAAdapterError(`OpenWA send failed: ${sendRes.statusText}`);
    }
    const rawResponse = (await sendRes.json()) as { messageId?: string; id?: string };
    const providerMessageId = rawResponse?.messageId ?? rawResponse?.id ?? null;
    return { providerMessageId, rawResponse };
  }
}
