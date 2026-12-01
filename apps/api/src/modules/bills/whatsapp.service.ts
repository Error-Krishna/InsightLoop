import { normalizePhoneNumber } from '@insightloop/shared';
import { env } from '../../config/env.js';
import { ValidationError } from '../../utils/errors.js';
import { BillPdfService, type CompanyPdfContext } from './pdf.service.js';
import { type BillDoc } from './bills.repository.js';
import { MetaWhatsAppAdapter } from '../whatsapp/meta.adapter.js';
import { OpenWAWhatsAppAdapter } from '../whatsapp/openwa.adapter.js';

export { normalizePhoneNumber };

export class WhatsAppNotConfigured extends ValidationError {
  override name = 'WhatsAppNotConfigured';
  constructor(message?: string) {
    super(
      message ||
        'WhatsApp sharing is not configured yet. Set WHATSAPP_PHONE_NUMBER_ID and WHATSAPP_ACCESS_TOKEN (and WHATSAPP_BUSINESS_ACCOUNT_ID) in your environment with real Meta credentials to enable this feature.'
    );
  }
}

export class WhatsAppSendError extends ValidationError {
  override name = 'WhatsAppSendError';
}

export class OpenWANotConfigured extends ValidationError {
  override name = 'OpenWANotConfigured';
  constructor(message?: string) {
    super(
      message ||
        `OpenWA is not configured (this is the TEMPORARY WhatsApp bridge used until real Meta credentials are available). Set OPENWA_API_KEY in your environment, and make sure your OpenWA server is running at OPENWA_BASE_URL (currently ${env.OPENWA_BASE_URL || 'http://localhost:2785'}).`
    );
  }
}

export class OpenWASendError extends ValidationError {
  override name = 'OpenWASendError';
}

const WHATSAPP_PLACEHOLDERS = new Set([
  '',
  'REPLACE_WITH_PHONE_NUMBER_ID',
  'REPLACE_WITH_ACCESS_TOKEN',
  'REPLACE_WITH_BUSINESS_ACCOUNT_ID',
]);

export class WhatsAppService {
  static async shareBillPdf(
    bill: BillDoc,
    company?: CompanyPdfContext | null,
    targetPhone?: string | null
  ): Promise<{ detail: string; whatsapp_response: unknown }> {
    const rawPhone = targetPhone || bill.buyer?.phone;
    if (!rawPhone?.trim()) {
      throw new ValidationError("No phone number on file for this bill's customer. Add one and try again.");
    }

    const phone = normalizePhoneNumber(rawPhone);
    const pdfBytes = await BillPdfService.renderBillPdf(bill, company);

    const provider = env.WHATSAPP_PROVIDER;

    if (provider === 'openwa') {
      const apiKey = env.OPENWA_API_KEY;
      const baseUrl = env.OPENWA_BASE_URL || 'http://localhost:2785';
      if (!apiKey || !baseUrl) {
        throw new OpenWANotConfigured();
      }

      try {
        const result = await OpenWAWhatsAppAdapter.sendDocument(
          { baseUrl, apiKey },
          phone,
          pdfBytes,
          `${bill.invoice_number || 'invoice'}.pdf`,
          'application/pdf'
        );
        return { detail: 'Bill sent via WhatsApp.', whatsapp_response: result.rawResponse };
      } catch (err: unknown) {
        if (err instanceof ValidationError) throw err;
        throw new OpenWASendError(`Failed to send via OpenWA: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    // Default: Meta Cloud API (legacy env-based path preserved for compatibility; M2 will add per-company connection + persistence)
    const phoneNumberId = env.WHATSAPP_PHONE_NUMBER_ID || '';
    const accessToken = env.WHATSAPP_ACCESS_TOKEN || '';
    const isConfigured =
      !WHATSAPP_PLACEHOLDERS.has(phoneNumberId.trim()) &&
      !WHATSAPP_PLACEHOLDERS.has(accessToken.trim());

    if (!isConfigured) {
      throw new WhatsAppNotConfigured();
    }

    try {
      const apiVersion = env.WHATSAPP_API_VERSION;
      const templateName = env.WHATSAPP_BILL_TEMPLATE_NAME;
      const templateLanguage = env.WHATSAPP_BILL_TEMPLATE_LANGUAGE;
      const hasCompanyVar = env.WHATSAPP_BILL_TEMPLATE_HAS_COMPANY_VAR;

      const bodyParameters: { type: 'text'; text: string }[] = [
        { type: 'text', text: bill.invoice_number || 'invoice' },
      ];
      if (hasCompanyVar) {
        bodyParameters.push({ type: 'text', text: company?.name || '' });
      }

      const creds = { phoneNumberId, accessToken, apiVersion };
      const { mediaId } = await MetaWhatsAppAdapter.uploadMedia(
        creds,
        pdfBytes,
        'application/pdf',
        `${bill.invoice_number || 'invoice'}.pdf`
      );

      const sendResult = await MetaWhatsAppAdapter.sendTemplate(
        creds,
        phone,
        templateName,
        templateLanguage,
        [
          {
            type: 'header',
            parameters: [{ type: 'document', document: { id: mediaId, filename: `${bill.invoice_number || 'invoice'}.pdf` } }],
          },
          {
            type: 'body',
            parameters: bodyParameters,
          },
        ]
      );

      return { detail: 'Bill sent via WhatsApp.', whatsapp_response: sendResult.rawResponse };
    } catch (err: unknown) {
      if (err instanceof ValidationError) throw err;
      throw new WhatsAppSendError(`WhatsApp error: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
