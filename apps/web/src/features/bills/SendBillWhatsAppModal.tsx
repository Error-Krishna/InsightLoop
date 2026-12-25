import React, { useEffect, useState } from "react";
import { X } from "lucide-react";
import { toast } from "sonner";
import { WhatsAppInDevBadge, WhatsAppInDevBanner } from "../../components/WhatsAppStatusBanner";
import api from "../../lib/api";

export interface SendBillWhatsAppResult {
  messageId?: string;
  providerMessageId?: string | null;
  status?: string;
  conversation_id?: string | null;
}

interface TemplateOption {
  name: string;
  status?: string;
  language?: string;
}

interface SendBillWhatsAppModalProps {
  bill: {
    id: string;
    invoice_number: string;
    buyer?: {
      name?: string;
      phone?: string;
    };
  };
  isInDevelopment: boolean;
  onClose: () => void;
  onSent?: (result: SendBillWhatsAppResult, phoneNumber: string) => void;
}

/**
 * Shared modal for dispatching a bill PDF via WhatsApp from Bills or Order Detail pages.
 * Defaults delivery mode/template to "document" so invoice PDFs send without needing custom templates.
 */
export default function SendBillWhatsAppModal({
  bill,
  isInDevelopment,
  onClose,
  onSent,
}: SendBillWhatsAppModalProps) {
  const [recipientPhone, setRecipientPhone] = useState(bill.buyer?.phone || "");
  const [templateName, setTemplateName] = useState("document");
  const [sending, setSending] = useState(false);
  const [approvedTemplates, setApprovedTemplates] = useState<TemplateOption[]>([]);

  useEffect(() => {
    setRecipientPhone(bill.buyer?.phone || "");
    setTemplateName("document");
  }, [bill.id, bill.buyer?.phone]);

  useEffect(() => {
    let active = true;
    api
      .get<TemplateOption[]>("/whatsapp/templates")
      .then((res) => {
        if (!active || !Array.isArray(res.data)) return;
        const valid = res.data.filter(
          (t) =>
            t &&
            typeof t.name === "string" &&
            t.name.trim().length > 0 &&
            (!t.status || t.status === "APPROVED")
        );
        setApprovedTemplates(valid);
      })
      .catch(() => {
        // SILENT-FALLBACK-REASON: Modal continues using default "document" mode if templates are unavailable
      });
    return () => {
      active = false;
    };
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const cleaned = recipientPhone.trim();
    if (!cleaned) {
      toast.error("Enter a valid WhatsApp recipient phone number");
      return;
    }
    const effectiveTemplate = templateName.trim() || "document";
    setSending(true);
    try {
      const res = await api.post<SendBillWhatsAppResult>(`/bills/${bill.id}/whatsapp/`, {
        phoneNumber: cleaned,
        template: effectiveTemplate,
      });
      toast.success(`Bill sent to ${cleaned} on WhatsApp`);
      onSent?.(res.data ?? {}, cleaned);
      onClose();
    } catch (err: unknown) {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      toast.error(detail ?? "Failed to send via WhatsApp");
    } finally {
      setSending(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Send bill via WhatsApp"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
    >
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-xl">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 className="text-base font-bold text-slate-900">Send Invoice via WhatsApp</h2>
            {isInDevelopment && <WhatsAppInDevBadge />}
          </div>
          <button
            type="button"
            aria-label="Close modal"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {isInDevelopment && (
          <div className="mt-3">
            <WhatsAppInDevBanner
              compact
              title="WhatsApp Sharing — In Development"
              description="Automated WhatsApp delivery is currently in development. Please use the PDF button to download and share this invoice directly."
            />
          </div>
        )}

        <p className="mt-1 text-xs text-slate-500">
          Confirm recipient and delivery template before dispatching via your connected WhatsApp Business number.
        </p>

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-4 space-y-3">
          <div className="rounded-xl bg-slate-50 p-3 text-xs text-slate-700">
            <div><span className="font-semibold">Bill:</span> {bill.invoice_number}</div>
            <div><span className="font-semibold">Document:</span> {bill.invoice_number}.pdf</div>
            <div><span className="font-semibold">Customer:</span> {bill.buyer?.name || "—"}</div>
          </div>

          <div>
            <label htmlFor="wa-recipient-phone" className="block text-xs font-semibold text-slate-700">
              Recipient Phone Number *
            </label>
            <input
              id="wa-recipient-phone"
              type="text"
              required
              disabled={isInDevelopment}
              value={recipientPhone}
              onChange={(e) => setRecipientPhone(e.target.value)}
              placeholder="919876543210"
              className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-[#4F6BF5] focus:outline-none disabled:cursor-not-allowed disabled:bg-slate-50"
            />
          </div>

          <div>
            <label htmlFor="wa-template-mode" className="block text-xs font-semibold text-slate-700">
              Delivery Mode / Template Name *
            </label>
            <input
              id="wa-template-mode"
              type="text"
              required
              list="wa-bill-template-options"
              disabled={isInDevelopment}
              value={templateName}
              onChange={(e) => setTemplateName(e.target.value)}
              placeholder="document"
              className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-[#4F6BF5] focus:outline-none disabled:cursor-not-allowed disabled:bg-slate-50"
            />
            <datalist id="wa-bill-template-options">
              <option value="document">Direct Invoice PDF (24h window)</option>
              {approvedTemplates.map((tpl) => (
                <option key={`${tpl.name}-${tpl.language || ""}`} value={tpl.name}>
                  {tpl.name} ({tpl.language || "en_US"})
                </option>
              ))}
            </datalist>
            <p className="mt-1 text-[11px] text-slate-500">
              Defaults to <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-slate-700">document</code> to attach the invoice PDF directly, or enter an approved Meta template name.
            </p>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-slate-200 px-3.5 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={sending || isInDevelopment}
              className="rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {sending ? "Sending..." : "Confirm & Send"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
