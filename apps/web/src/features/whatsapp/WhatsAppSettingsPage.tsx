import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, MessageSquare, Phone, RefreshCw, Send, ShieldCheck, Unplug } from "lucide-react";
import { toast } from "sonner";
import Card from "../../components/Card";
import { WhatsAppInDevBanner } from "../../components/WhatsAppStatusBanner";
import api from "../../lib/api";

interface WhatsAppConnectionStatus {
  connected: boolean;
  feature_status?: "available" | "in_development";
  provider: "meta" | "openwa";
  onboarding_mode: "cloud_api" | "coexistence" | "manual_pilot" | null;
  status:
    | "NOT_CONNECTED"
    | "PENDING_SETUP"
    | "CONNECTED"
    | "DEGRADED"
    | "REAUTH_REQUIRED"
    | "DISCONNECTING"
    | "DISCONNECTED";
  waba_id: string | null;
  phone_number_id: string | null;
  display_number: string | null;
  permissions: string[];
  token_configured: boolean;
  connected_by: string | null;
  last_webhook_at: string | null;
  last_send_at: string | null;
  last_receive_at: string | null;
  last_error: string | null;
  updated_at: string | null;
}

const STATUS_BADGE_MAP: Record<WhatsAppConnectionStatus["status"], string> = {
  NOT_CONNECTED: "bg-slate-100 text-slate-600 border-slate-200",
  PENDING_SETUP: "bg-amber-50 text-amber-700 border-amber-200",
  CONNECTED: "bg-emerald-50 text-emerald-700 border-emerald-200",
  DEGRADED: "bg-amber-50 text-amber-700 border-amber-200",
  REAUTH_REQUIRED: "bg-rose-50 text-rose-700 border-rose-200",
  DISCONNECTING: "bg-slate-100 text-slate-600 border-slate-200",
  DISCONNECTED: "bg-slate-100 text-slate-600 border-slate-200",
};

export default function WhatsAppSettingsPage() {
  const [connection, setConnection] = useState<WhatsAppConnectionStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [sendingTest, setSendingTest] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);

  const [onboardingMode, setOnboardingMode] = useState<"manual_pilot" | "cloud_api" | "coexistence">("manual_pilot");
  const [wabaId, setWabaId] = useState("");
  const [phoneNumberId, setPhoneNumberId] = useState("");
  const [displayNumber, setDisplayNumber] = useState("");
  const [accessToken, setAccessToken] = useState("");

  const [testPhone, setTestPhone] = useState("");
  const [testMode, setTestMode] = useState<"text" | "template">("text");
  const [testText, setTestText] = useState("InsightLoop WhatsApp connection test message");

  const loadConnection = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const { data } = await api.get<WhatsAppConnectionStatus>("/whatsapp/connection");
      setConnection(data);
      if (data.onboarding_mode) setOnboardingMode(data.onboarding_mode);
      if (data.waba_id) setWabaId(data.waba_id);
      if (data.phone_number_id) setPhoneNumberId(data.phone_number_id);
      if (data.display_number) setDisplayNumber(data.display_number);
    } catch {
      setLoadError("Failed to load WhatsApp connection status");
      toast.error("Failed to load WhatsApp connection status");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadConnection();
  }, [loadConnection]);

  async function handleConnect(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const { data } = await api.post<WhatsAppConnectionStatus>("/whatsapp/connect", {
        provider: "meta",
        onboarding_mode: onboardingMode,
        waba_id: wabaId,
        phone_number_id: phoneNumberId,
        display_number: displayNumber,
        access_token: accessToken,
      });
      setConnection(data);
      setAccessToken("");
      toast.success("WhatsApp Business connection saved");
    } catch (err: unknown) {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      toast.error(detail ?? "Failed to connect WhatsApp Business account");
    } finally {
      setSaving(false);
    }
  }

  async function handleTestSend(e: React.FormEvent) {
    e.preventDefault();
    setSendingTest(true);
    try {
      const { data } = await api.post<{ providerMessageId?: string | null }>("/whatsapp/test-send", {
        to_phone: testPhone,
        mode: testMode,
        ...(testMode === "text" ? { text: testText } : { template_name: "hello_world", language_code: "en_US" }),
      });
      toast.success(`Test message sent${data.providerMessageId ? ` (${data.providerMessageId})` : ""}`);
      await loadConnection();
    } catch (err: unknown) {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      toast.error(detail ?? "Failed to send test WhatsApp message");
      await loadConnection();
    } finally {
      setSendingTest(false);
    }
  }

  async function handleDisconnect() {
    setDisconnecting(true);
    try {
      const { data } = await api.post<WhatsAppConnectionStatus>("/whatsapp/disconnect");
      setConnection(data);
      setConfirmDisconnect(false);
      toast.success("WhatsApp account disconnected cleanly (history preserved)");
    } catch {
      toast.error("Failed to disconnect WhatsApp account");
    } finally {
      setDisconnecting(false);
    }
  }

  if (loading && !connection) {
    return (
      <Card className="p-8">
        <div className="flex items-center gap-3 text-sm text-slate-500">
          <RefreshCw className="h-4 w-4 animate-spin text-indigo-600" />
          <span>Loading WhatsApp integration status...</span>
        </div>
      </Card>
    );
  }

  const currentStatus = connection?.status ?? "NOT_CONNECTED";
  const isInDevelopment = connection?.feature_status !== "available";

  return (
    <div className="space-y-6">
      {isInDevelopment && (
        <WhatsAppInDevBanner
          title="WhatsApp Business Integration — In Development"
          description="Official Meta Cloud API onboarding and outbound test messaging are currently in development and disabled until Meta App Review and production credentials are active. Existing billing, PDF generation, inventory, workers, and AI Business Notebook workflows work normally."
        />
      )}
      {loadError && (
        <div className="flex items-center justify-between rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
          <span className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            {loadError}
          </span>
          <button
            type="button"
            onClick={() => void loadConnection()}
            className="rounded-lg bg-white px-3 py-1 text-xs font-semibold text-rose-700 shadow-2xs ring-1 ring-rose-200 hover:bg-rose-50"
          >
            Retry
          </button>
        </div>
      )}

      {currentStatus === "REAUTH_REQUIRED" && (
        <div className="flex items-start gap-3 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-rose-600" />
          <div>
            <p className="font-semibold">Meta WhatsApp Re-authentication Required</p>
            <p className="mt-0.5 text-xs text-rose-700">
              {connection?.last_error || "Your Meta WhatsApp access token expired or was revoked (this is your Meta Graph API token, not your InsightLoop account login). Generate a fresh token in Meta Developer Portal and save it below."}
            </p>
          </div>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-6 md:p-8">
          <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-5">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600">
                <MessageSquare className="h-5 w-5" />
              </div>
              <div>
                <h1 className="text-xl font-bold tracking-tight text-slate-900">WhatsApp Business Integration</h1>
                <p className="text-xs text-slate-500">Official Meta Cloud API connection scoped to your company.</p>
              </div>
            </div>
            <span
              className={`inline-flex items-center rounded-full border px-2.5 py-1 text-xs font-semibold ${STATUS_BADGE_MAP[currentStatus]}`}
            >
              {currentStatus}
            </span>
          </div>

          {currentStatus === "NOT_CONNECTED" ? (
            <div className="mt-5 rounded-2xl border border-dashed border-slate-200 bg-slate-50/70 p-4 text-sm text-slate-600">
              <p className="font-semibold text-slate-800">No WhatsApp Business number connected yet</p>
              <p className="mt-1 text-xs text-slate-500">
                Start with your Meta test number before connecting a live WhatsApp Business App number. Tokens are encrypted at rest and never exposed to the browser.
              </p>
            </div>
          ) : (
            <div className="mt-5 grid gap-3 sm:grid-cols-2">
              <InfoTile label="Display Number" value={connection?.display_number || "—"} icon={<Phone className="h-3.5 w-3.5 text-emerald-600" />} />
              <InfoTile label="Onboarding Mode" value={connection?.onboarding_mode || "—"} icon={<ShieldCheck className="h-3.5 w-3.5 text-indigo-600" />} />
              <InfoTile label="WABA ID" value={connection?.waba_id || "—"} />
              <InfoTile label="Phone Number ID" value={connection?.phone_number_id || "—"} />
              <InfoTile label="Token Status" value={connection?.token_configured ? "Encrypted on server" : "Not configured"} />
              <InfoTile label="Last Webhook" value={connection?.last_webhook_at ? new Date(connection.last_webhook_at).toLocaleString() : "No webhooks yet"} />
            </div>
          )}

          {connection?.connected && (
            <div className="mt-6 border-t border-slate-100 pt-5">
              {!confirmDisconnect ? (
                <button
                  type="button"
                  disabled={isInDevelopment}
                  onClick={() => setConfirmDisconnect(true)}
                  className="inline-flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Unplug className="h-3.5 w-3.5" />
                  Disconnect WhatsApp
                </button>
              ) : (
                <div className="flex flex-wrap items-center gap-3 rounded-xl border border-rose-200 bg-rose-50/70 p-3">
                  <span className="text-xs font-medium text-rose-800">
                    Disconnecting stops new sends while preserving all message history.
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={disconnecting}
                      onClick={() => void handleDisconnect()}
                      className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                    >
                      {disconnecting ? "Disconnecting..." : "Confirm Disconnect"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDisconnect(false)}
                      className="rounded-lg bg-white px-3 py-1.5 text-xs font-semibold text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </Card>

        <div className="space-y-6">
          <Card className="p-6 md:p-8">
            <h2 className="text-base font-bold text-slate-900">Connect / Update Meta Credentials</h2>
            <p className="mt-1 text-xs text-slate-500">
              Use Meta test number credentials during setup. Do not deregister an active WhatsApp Business App number without verifying Coexistence eligibility.
            </p>
            <form onSubmit={(e) => void handleConnect(e)} className="mt-5 space-y-4">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700" htmlFor="wa-mode">
                  Onboarding Mode
                </label>
                <select
                  id="wa-mode"
                  disabled={isInDevelopment}
                  value={onboardingMode}
                  onChange={(e) => setOnboardingMode(e.target.value as "manual_pilot" | "cloud_api" | "coexistence")}
                  className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 focus:border-indigo-500 focus:outline-none disabled:cursor-not-allowed disabled:bg-slate-50"
                >
                  <option value="manual_pilot">Manual Pilot / Meta Test Number</option>
                  <option value="cloud_api">Cloud API (Dedicated Number)</option>
                  <option value="coexistence">WhatsApp Business App Coexistence</option>
                </select>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700" htmlFor="wa-waba-id">
                    WABA ID
                  </label>
                  <input
                    id="wa-waba-id"
                    type="text"
                    required
                    disabled={isInDevelopment}
                    value={wabaId}
                    onChange={(e) => setWabaId(e.target.value)}
                    placeholder="e.g. 1029384756"
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm text-slate-800 focus:border-indigo-500 focus:outline-none disabled:cursor-not-allowed disabled:bg-slate-50"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700" htmlFor="wa-phone-id">
                    Phone Number ID
                  </label>
                  <input
                    id="wa-phone-id"
                    type="text"
                    required
                    disabled={isInDevelopment}
                    value={phoneNumberId}
                    onChange={(e) => setPhoneNumberId(e.target.value)}
                    placeholder="e.g. 5647382910"
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm text-slate-800 focus:border-indigo-500 focus:outline-none disabled:cursor-not-allowed disabled:bg-slate-50"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700" htmlFor="wa-display-number">
                  Display Phone Number
                </label>
                <input
                  id="wa-display-number"
                  type="text"
                  required
                  disabled={isInDevelopment}
                  value={displayNumber}
                  onChange={(e) => setDisplayNumber(e.target.value)}
                  placeholder="+91 98765 43210"
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm text-slate-800 focus:border-indigo-500 focus:outline-none disabled:cursor-not-allowed disabled:bg-slate-50"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700" htmlFor="wa-access-token">
                  Meta System User / Test Access Token
                </label>
                <input
                  id="wa-access-token"
                  type="password"
                  required
                  disabled={isInDevelopment}
                  value={accessToken}
                  onChange={(e) => setAccessToken(e.target.value)}
                  placeholder="EAAB..."
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm text-slate-800 focus:border-indigo-500 focus:outline-none disabled:cursor-not-allowed disabled:bg-slate-50"
                />
              </div>
              <button
                type="submit"
                disabled={saving || isInDevelopment}
                className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white shadow-xs hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <CheckCircle2 className="h-4 w-4" />
                {saving ? "Saving..." : "Save Connection"}
              </button>
            </form>
          </Card>

          <Card className="p-6 md:p-8">
            <h2 className="text-base font-bold text-slate-900">Send Test Message</h2>
            <p className="mt-1 text-xs text-slate-500">
              Verify outbound delivery with your connected Meta test number.
            </p>
            <form onSubmit={(e) => void handleTestSend(e)} className="mt-4 space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700" htmlFor="wa-test-phone">
                    Recipient Phone
                  </label>
                  <input
                    id="wa-test-phone"
                    type="text"
                    required
                    value={testPhone}
                    onChange={(e) => setTestPhone(e.target.value)}
                    placeholder="9876543210"
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm text-slate-800 focus:border-indigo-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700" htmlFor="wa-test-mode">
                    Message Type
                  </label>
                  <select
                    id="wa-test-mode"
                    value={testMode}
                    onChange={(e) => setTestMode(e.target.value as "text" | "template")}
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 focus:border-indigo-500 focus:outline-none"
                  >
                    <option value="text">Free-form Text (24h Window)</option>
                    <option value="template">Template (hello_world)</option>
                  </select>
                </div>
              </div>
              {testMode === "text" && (
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700" htmlFor="wa-test-text">
                    Message Body
                  </label>
                  <input
                    id="wa-test-text"
                    type="text"
                    value={testText}
                    onChange={(e) => setTestText(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm text-slate-800 focus:border-indigo-500 focus:outline-none"
                  />
                </div>
              )}
              <button
                type="submit"
                disabled={sendingTest || !connection?.connected || isInDevelopment}
                className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-semibold text-white shadow-xs hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Send className="h-3.5 w-3.5" />
                {sendingTest ? "Sending..." : "Send Test Message"}
              </button>
              {currentStatus === "REAUTH_REQUIRED" && (
                <p className="text-[11px] font-medium text-rose-700">
                  Save a fresh Meta access token above before sending test messages.
                </p>
              )}
            </form>
          </Card>
        </div>
      </div>
    </div>
  );
}

function InfoTile({ label, value, icon }: { label: string; value: string; icon?: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-slate-100 bg-slate-50/70 p-3">
      <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
        {icon}
        <span>{label}</span>
      </div>
      <p className="mt-1 truncate text-sm font-medium text-slate-800">{value}</p>
    </div>
  );
}
