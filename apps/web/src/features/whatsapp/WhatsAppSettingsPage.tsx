import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Bot,
  CheckCircle2,
  FileCode2,
  MessageSquare,
  Phone,
  Plus,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  Unplug,
  UserPlus,
  Workflow,
} from "lucide-react";
import { toast } from "sonner";
import Card from "../../components/Card";
import { WhatsAppInDevBanner } from "../../components/WhatsAppStatusBanner";
import api from "../../lib/api";

interface BusinessProfileData {
  about?: string | null;
  address?: string | null;
  description?: string | null;
  email?: string | null;
  vertical?: string | null;
  websites?: string[];
  profile_picture_url?: string | null;
}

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
  verified_name?: string | null;
  quality_rating?: string | null;
  messaging_limit_tier?: string | null;
  is_official_business_account?: boolean;
  coexistence_status?: string | null;
  business_profile?: BusinessProfileData | null;
  embedded_signup_enabled?: boolean;
}

interface OnboardingConfig {
  embedded_signup_enabled: boolean;
  meta_app_id: string | null;
  embedded_signup_config_id: string | null;
  graph_api_version: string;
  coexistence_supported: boolean;
}

interface WhatsAppTemplateItem {
  id: string;
  name: string;
  category: "UTILITY" | "MARKETING" | "AUTHENTICATION";
  language: string;
  status: "APPROVED" | "PENDING" | "REJECTED" | "PAUSED" | "DISABLED";
  rejected_reason: string | null;
  usage_count: number;
  last_synced_at: string | null;
}

interface AutomationRuleItem {
  event_key: string;
  enabled: boolean;
  mode: "auto_send" | "require_approval" | "disabled";
  template_name: string;
  language_code: string;
  attach_pdf: boolean;
  custom_note: string | null;
}

interface AdminUserItem {
  id: string;
  normalized_phone: string;
  display_name: string;
  email: string | null;
  role: "owner" | "admin" | "accountant" | "sales" | "operations" | "staff";
  permissions: Record<string, boolean>;
  is_active: boolean;
  last_active_at: string | null;
}

interface AssistantLogItem {
  id: string;
  actor_phone: string;
  actor_name: string | null;
  actor_role: string;
  message_type: string;
  input_text: string;
  intent: string;
  action_taken: string;
  status: string;
  created_at: string;
}

interface AnalyticsPayload {
  summary: {
    messages_submitted: number;
    messages_accepted: number;
    messages_delivered: number;
    messages_read: number;
    messages_failed: number;
    messages_inbound: number;
    delivery_rate_pct: number;
    total_conversations: number;
    customer_response_rate_pct: number;
    human_takeover_conversations: number;
    failed_outbox_jobs: number;
    pending_outbox_jobs: number;
    template_usage: { name: string; status: string; usage_count: number }[];
  };
  outbox_jobs: {
    id: string;
    event_key: string;
    recipient_phone: string;
    recipient_name: string | null;
    status: string;
    attempts: number;
    last_error: string | null;
    created_at: string;
  }[];
}

type SettingsTab = "connection" | "automations" | "templates" | "admin" | "analytics";

const STATUS_BADGE_MAP: Record<WhatsAppConnectionStatus["status"], string> = {
  NOT_CONNECTED: "bg-slate-100 text-slate-600 border-slate-200",
  PENDING_SETUP: "bg-amber-50 text-amber-700 border-amber-200",
  CONNECTED: "bg-emerald-50 text-emerald-700 border-emerald-200",
  DEGRADED: "bg-amber-50 text-amber-700 border-amber-200",
  REAUTH_REQUIRED: "bg-rose-50 text-rose-700 border-rose-200",
  DISCONNECTING: "bg-slate-100 text-slate-600 border-slate-200",
  DISCONNECTED: "bg-slate-100 text-slate-600 border-slate-200",
};

const AUTOMATION_LABELS: Record<string, { title: string; subtitle: string }> = {
  invoice_created: { title: "New Invoice Generated", subtitle: "Send invoice notification & PDF when a bill is created" },
  invoice_converted_pakka: { title: "Bill Converted to Pakka", subtitle: "Deliver updated GST tax invoice PDF automatically" },
  payment_received: { title: "Payment Received", subtitle: "Send payment confirmation & PDF receipt to customer" },
  payment_reminder: { title: "Payment Reminder", subtitle: "Remind customers of outstanding invoice balances" },
  order_confirmed: { title: "Order Confirmed", subtitle: "Notify customer when order is confirmed" },
  order_in_production: { title: "Order In Production", subtitle: "Share manufacturing progress updates" },
  order_ready_to_ship: { title: "Order Ready to Ship", subtitle: "Alert customer when goods are packed and ready" },
  order_dispatched: { title: "Order Dispatched", subtitle: "Send shipment dispatch confirmation to customer" },
};

export default function WhatsAppSettingsPage() {
  const [activeTab, setActiveTab] = useState<SettingsTab>("connection");
  const [connection, setConnection] = useState<WhatsAppConnectionStatus | null>(null);
  const [onboardingConfig, setOnboardingConfig] = useState<OnboardingConfig | null>(null);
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

  // Business profile editor
  const [profileAbout, setProfileAbout] = useState("");
  const [profileDescription, setProfileDescription] = useState("");
  const [profileAddress, setProfileAddress] = useState("");
  const [profileEmail, setProfileEmail] = useState("");
  const [profileWebsite, setProfileWebsite] = useState("");
  const [savingProfile, setSavingProfile] = useState(false);

  // Embedded signup manual fallback state
  const [esCode, setEsCode] = useState("");
  const [esWabaId, setEsWabaId] = useState("");
  const [esPhoneId, setEsPhoneId] = useState("");
  const [submittingEs, setSubmittingEs] = useState(false);

  // Tab states
  const [automations, setAutomations] = useState<AutomationRuleItem[]>([]);
  const [templates, setTemplates] = useState<WhatsAppTemplateItem[]>([]);
  const [adminUsers, setAdminUsers] = useState<AdminUserItem[]>([]);
  const [assistantLogs, setAssistantLogs] = useState<AssistantLogItem[]>([]);
  const [analytics, setAnalytics] = useState<AnalyticsPayload | null>(null);
  const [tabLoading, setTabLoading] = useState(false);

  // New Template form
  const [tplName, setTplName] = useState("");
  const [tplCategory, setTplCategory] = useState<"UTILITY" | "MARKETING" | "AUTHENTICATION">("UTILITY");
  const [tplLanguage, setTplLanguage] = useState("en_US");
  const [tplHeaderType, setTplHeaderType] = useState<"NONE" | "TEXT" | "DOCUMENT">("DOCUMENT");
  const [tplBody, setTplBody] = useState("Hello {{1}}, thank you for your business. Your invoice {{2}} is attached.");
  const [creatingTpl, setCreatingTpl] = useState(false);

  // New Admin User form
  const [adminPhone, setAdminPhone] = useState("");
  const [adminName, setAdminName] = useState("");
  const [adminRole, setAdminRole] = useState<"owner" | "admin" | "accountant" | "sales" | "operations" | "staff">("accountant");
  const [savingAdmin, setSavingAdmin] = useState(false);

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
      if (data.business_profile) {
        setProfileAbout(data.business_profile.about || "");
        setProfileDescription(data.business_profile.description || "");
        setProfileAddress(data.business_profile.address || "");
        setProfileEmail(data.business_profile.email || "");
        setProfileWebsite(data.business_profile.websites?.[0] || "");
      }
    } catch {
      setLoadError("Failed to load WhatsApp connection status");
      toast.error("Failed to load WhatsApp connection status");
    } finally {
      setLoading(false);
    }

    try {
      const cfgRes = await api.get<OnboardingConfig>("/whatsapp/onboarding/config");
      if (cfgRes?.data && typeof cfgRes.data === "object" && "coexistence_supported" in cfgRes.data) {
        setOnboardingConfig(cfgRes.data);
      }
    } catch {
      // Optional onboarding config
    }
  }, []);

  useEffect(() => {
    void loadConnection();
  }, [loadConnection]);

  const loadTabData = useCallback(async (tab: SettingsTab) => {
    if (tab === "connection") return;
    setTabLoading(true);
    try {
      if (tab === "automations") {
        const { data } = await api.get<AutomationRuleItem[]>("/whatsapp/automations");
        setAutomations(Array.isArray(data) ? data : []);
      } else if (tab === "templates") {
        const { data } = await api.get<WhatsAppTemplateItem[]>("/whatsapp/templates");
        setTemplates(Array.isArray(data) ? data : []);
      } else if (tab === "admin") {
        const [usersRes, logsRes] = await Promise.all([
          api.get<AdminUserItem[]>("/whatsapp/admin-users"),
          api.get<AssistantLogItem[]>("/whatsapp/assistant-logs"),
        ]);
        setAdminUsers(Array.isArray(usersRes.data) ? usersRes.data : []);
        setAssistantLogs(Array.isArray(logsRes.data) ? logsRes.data : []);
      } else if (tab === "analytics") {
        const { data } = await api.get<AnalyticsPayload>("/whatsapp/analytics");
        setAnalytics(data);
      }
    } catch {
      toast.error(`Failed to load ${tab} data`);
    } finally {
      setTabLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadTabData(activeTab);
  }, [activeTab, loadTabData]);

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

  async function handleEmbeddedSignup(e: React.FormEvent) {
    e.preventDefault();
    setSubmittingEs(true);
    try {
      const { data } = await api.post<WhatsAppConnectionStatus>("/whatsapp/onboarding/embedded-signup", {
        code: esCode,
        waba_id: esWabaId,
        phone_number_id: esPhoneId,
        onboarding_mode: onboardingMode,
      });
      setConnection(data);
      setEsCode("");
      toast.success("WhatsApp Business connected via Meta Embedded Signup");
    } catch (err: unknown) {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      toast.error(detail ?? "Embedded Signup failed");
    } finally {
      setSubmittingEs(false);
    }
  }

  async function handleSyncProfile() {
    setSavingProfile(true);
    try {
      const { data } = await api.post<WhatsAppConnectionStatus>("/whatsapp/profile/sync");
      setConnection(data);
      if (data.business_profile) {
        setProfileAbout(data.business_profile.about || "");
        setProfileDescription(data.business_profile.description || "");
        setProfileAddress(data.business_profile.address || "");
        setProfileEmail(data.business_profile.email || "");
        setProfileWebsite(data.business_profile.websites?.[0] || "");
      }
      toast.success("Synced profile & health from Meta");
    } catch (err: unknown) {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      toast.error(detail ?? "Failed to sync profile from Meta");
    } finally {
      setSavingProfile(false);
    }
  }

  async function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault();
    setSavingProfile(true);
    try {
      await api.put("/whatsapp/profile", {
        about: profileAbout || null,
        description: profileDescription || null,
        address: profileAddress || null,
        email: profileEmail || "",
        websites: profileWebsite ? [profileWebsite] : [],
      });
      toast.success("WhatsApp Business Profile updated");
    } catch (err: unknown) {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      toast.error(detail ?? "Failed to update WhatsApp Business Profile");
    } finally {
      setSavingProfile(false);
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

  async function handleSaveAutomation(rule: AutomationRuleItem) {
    try {
      const { data } = await api.put<AutomationRuleItem>("/whatsapp/automations", rule);
      setAutomations((prev) => prev.map((r) => (r.event_key === data.event_key ? data : r)));
      toast.success(`Automation "${AUTOMATION_LABELS[rule.event_key]?.title || rule.event_key}" updated`);
    } catch (err: unknown) {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      toast.error(detail ?? "Failed to save automation rule");
    }
  }

  async function handleSyncTemplates() {
    setTabLoading(true);
    try {
      const { data } = await api.post<WhatsAppTemplateItem[]>("/whatsapp/templates/sync");
      setTemplates(Array.isArray(data) ? data : []);
      toast.success("Templates synced from Meta WABA");
    } catch (err: unknown) {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      toast.error(detail ?? "Failed to sync templates from Meta");
    } finally {
      setTabLoading(false);
    }
  }

  async function handleCreateTemplate(e: React.FormEvent) {
    e.preventDefault();
    setCreatingTpl(true);
    try {
      const { data } = await api.post<WhatsAppTemplateItem>("/whatsapp/templates", {
        name: tplName,
        category: tplCategory,
        language: tplLanguage,
        header_type: tplHeaderType,
        body_text: tplBody,
      });
      setTemplates((prev) => [data, ...prev.filter((t) => t.id !== data.id)]);
      setTplName("");
      toast.success("Template submitted to Meta for approval");
    } catch (err: unknown) {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      toast.error(detail ?? "Failed to create template");
    } finally {
      setCreatingTpl(false);
    }
  }

  async function handleDeleteTemplate(id: string) {
    try {
      await api.delete(`/whatsapp/templates/${id}`);
      setTemplates((prev) => prev.filter((t) => t.id !== id));
      toast.success("Template deleted");
    } catch {
      toast.error("Failed to delete template");
    }
  }

  async function handleAddAdminUser(e: React.FormEvent) {
    e.preventDefault();
    setSavingAdmin(true);
    try {
      const { data } = await api.post<AdminUserItem>("/whatsapp/admin-users", {
        phone: adminPhone,
        display_name: adminName,
        role: adminRole,
        is_active: true,
      });
      setAdminUsers((prev) => [data, ...prev.filter((u) => u.id !== data.id)]);
      setAdminPhone("");
      setAdminName("");
      toast.success("Authorized WhatsApp admin user saved");
    } catch (err: unknown) {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      toast.error(detail ?? "Failed to save admin user");
    } finally {
      setSavingAdmin(false);
    }
  }

  async function handleDeleteAdminUser(id: string) {
    try {
      await api.delete(`/whatsapp/admin-users/${id}`);
      setAdminUsers((prev) => prev.filter((u) => u.id !== id));
      toast.success("Removed WhatsApp admin authorization");
    } catch {
      toast.error("Failed to remove admin user");
    }
  }

  async function handleRetryOutboxJob(id: string) {
    try {
      await api.post(`/whatsapp/outbox/${id}/retry`);
      toast.success("Outbox job retried");
      await loadTabData("analytics");
    } catch (err: unknown) {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      toast.error(detail ?? "Retry failed");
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

  const tabs: { id: SettingsTab; label: string; icon: React.ReactNode }[] = [
    { id: "connection", label: "Connection & Profile", icon: <MessageSquare className="h-3.5 w-3.5" /> },
    { id: "automations", label: "Automations", icon: <Workflow className="h-3.5 w-3.5" /> },
    { id: "templates", label: "Templates", icon: <FileCode2 className="h-3.5 w-3.5" /> },
    { id: "admin", label: "Admin Assistant & Team", icon: <Bot className="h-3.5 w-3.5" /> },
    { id: "analytics", label: "Analytics & Health", icon: <BarChart3 className="h-3.5 w-3.5" /> },
  ];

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
              {connection?.last_error ||
                "Your Meta WhatsApp access token expired or was revoked (this is your Meta Graph API token, not your InsightLoop account login). Generate a fresh token in Meta Developer Portal and save it below."}
            </p>
          </div>
        </div>
      )}

      <div className="flex flex-wrap gap-2 rounded-2xl border border-slate-200 bg-white p-1.5 shadow-2xs">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveTab(tab.id)}
            className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
              activeTab === tab.id
                ? "bg-[#4F6BF5] text-white shadow-xs"
                : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
            }`}
          >
            {tab.icon}
            {tab.label}
          </button>
        ))}
      </div>

      {activeTab === "connection" && (
        <div className="space-y-6">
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
                    Connect your existing WhatsApp Business App number via Coexistence or use a dedicated Cloud API / Meta test number. Tokens are encrypted at rest and never exposed to the browser.
                  </p>
                </div>
              ) : (
                <div className="mt-5 grid gap-3 sm:grid-cols-2">
                  <InfoTile
                    label="Display Number"
                    value={connection?.display_number || "—"}
                    icon={<Phone className="h-3.5 w-3.5 text-emerald-600" />}
                  />
                  <InfoTile
                    label="Onboarding Mode"
                    value={connection?.onboarding_mode || "—"}
                    icon={<ShieldCheck className="h-3.5 w-3.5 text-indigo-600" />}
                  />
                  <InfoTile label="WABA ID" value={connection?.waba_id || "—"} />
                  <InfoTile label="Phone Number ID" value={connection?.phone_number_id || "—"} />
                  <InfoTile label="Verified Name" value={connection?.verified_name || "Pending Meta sync"} />
                  <InfoTile
                    label="Quality & Tier"
                    value={[connection?.quality_rating, connection?.messaging_limit_tier].filter(Boolean).join(" · ") || "Not synced"}
                  />
                  <InfoTile
                    label="Official Badge"
                    value={connection?.is_official_business_account ? "Meta Official Business Account" : "Standard Business Account"}
                  />
                  <InfoTile label="Token Status" value={connection?.token_configured ? "Encrypted on server" : "Not configured"} />
                </div>
              )}

              {connection?.connected && (
                <div className="mt-6 flex flex-wrap items-center gap-3 border-t border-slate-100 pt-5">
                  <button
                    type="button"
                    disabled={savingProfile || isInDevelopment}
                    onClick={() => void handleSyncProfile()}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${savingProfile ? "animate-spin" : ""}`} />
                    Sync Meta Health
                  </button>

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
                  Use Meta test number credentials or System User token. Do not deregister an active WhatsApp Business App number without verifying Coexistence eligibility.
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
                  Verify outbound delivery with your connected Meta number.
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
                </form>
              </Card>
            </div>
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <Card className="p-6 md:p-8">
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-indigo-600" />
                <h2 className="text-base font-bold text-slate-900">Self-Service Embedded Signup & Coexistence</h2>
              </div>
              <p className="mt-1 text-xs text-slate-500">
                Meta Tech Provider onboarding lets businesses connect an existing WhatsApp Business App number (Coexistence) or dedicated Cloud API number without manual token copying.
              </p>
              <div className="mt-3 rounded-xl bg-slate-50 p-3 text-xs text-slate-600 space-y-1">
                <div>
                  <strong>Embedded Signup Status:</strong>{" "}
                  {onboardingConfig?.embedded_signup_enabled ? "Configured on server" : "Requires META_APP_ID, META_APP_SECRET & META_EMBEDDED_SIGNUP_CONFIG_ID"}
                </div>
                <div>
                  <strong>Coexistence Mode:</strong> Preserves your active WhatsApp Business App on mobile while syncing echoes (`smb_message_echoes`) and Cloud API automation.
                </div>
              </div>
              <form onSubmit={(e) => void handleEmbeddedSignup(e)} className="mt-4 space-y-3">
                <input
                  type="text"
                  disabled={isInDevelopment}
                  value={esCode}
                  onChange={(e) => setEsCode(e.target.value)}
                  placeholder="Meta OAuth authorization code"
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs text-slate-800 disabled:bg-slate-50"
                />
                <div className="grid gap-2 sm:grid-cols-2">
                  <input
                    type="text"
                    disabled={isInDevelopment}
                    value={esWabaId}
                    onChange={(e) => setEsWabaId(e.target.value)}
                    placeholder="Session WABA ID"
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs text-slate-800 disabled:bg-slate-50"
                  />
                  <input
                    type="text"
                    disabled={isInDevelopment}
                    value={esPhoneId}
                    onChange={(e) => setEsPhoneId(e.target.value)}
                    placeholder="Session Phone Number ID"
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs text-slate-800 disabled:bg-slate-50"
                  />
                </div>
                <button
                  type="submit"
                  disabled={submittingEs || isInDevelopment || !esCode.trim()}
                  className="inline-flex items-center gap-2 rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  {submittingEs ? "Completing Onboarding..." : "Complete Meta Embedded Signup"}
                </button>
              </form>
            </Card>

            <Card className="p-6 md:p-8">
              <h2 className="text-base font-bold text-slate-900">Official Business Profile</h2>
              <p className="mt-1 text-xs text-slate-500">
                Manage what customers see on WhatsApp (About, description, address, email, and website).
              </p>
              <form onSubmit={(e) => void handleSaveProfile(e)} className="mt-4 space-y-3">
                <input
                  type="text"
                  disabled={isInDevelopment || !connection?.connected}
                  value={profileAbout}
                  onChange={(e) => setProfileAbout(e.target.value)}
                  placeholder="About (e.g. Official WhatsApp for Shiv Shambhu Jute)"
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs text-slate-800 disabled:bg-slate-50"
                />
                <textarea
                  rows={2}
                  disabled={isInDevelopment || !connection?.connected}
                  value={profileDescription}
                  onChange={(e) => setProfileDescription(e.target.value)}
                  placeholder="Business description"
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs text-slate-800 disabled:bg-slate-50"
                />
                <div className="grid gap-2 sm:grid-cols-2">
                  <input
                    type="text"
                    disabled={isInDevelopment || !connection?.connected}
                    value={profileEmail}
                    onChange={(e) => setProfileEmail(e.target.value)}
                    placeholder="Business email"
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs text-slate-800 disabled:bg-slate-50"
                  />
                  <input
                    type="url"
                    disabled={isInDevelopment || !connection?.connected}
                    value={profileWebsite}
                    onChange={(e) => setProfileWebsite(e.target.value)}
                    placeholder="https://example.com"
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs text-slate-800 disabled:bg-slate-50"
                  />
                </div>
                <input
                  type="text"
                  disabled={isInDevelopment || !connection?.connected}
                  value={profileAddress}
                  onChange={(e) => setProfileAddress(e.target.value)}
                  placeholder="Business address"
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs text-slate-800 disabled:bg-slate-50"
                />
                <button
                  type="submit"
                  disabled={savingProfile || isInDevelopment || !connection?.connected}
                  className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  {savingProfile ? "Saving Profile..." : "Update Business Profile"}
                </button>
              </form>
            </Card>
          </div>
        </div>
      )}

      {activeTab === "automations" && (
        <Card className="p-6 md:p-8 space-y-4">
          <div>
            <h2 className="text-lg font-bold text-slate-900">Business Event Automations</h2>
            <p className="text-xs text-slate-500">
              Choose which InsightLoop events automatically send WhatsApp notifications, require approval first, or stay disabled. Core invoicing and payments always work even if WhatsApp is offline.
            </p>
          </div>
          {tabLoading ? (
            <p className="text-xs text-slate-400">Loading automation rules...</p>
          ) : (
            <div className="divide-y divide-slate-100">
              {automations.map((rule) => {
                const info = AUTOMATION_LABELS[rule.event_key] || { title: rule.event_key, subtitle: "" };
                return (
                  <div key={rule.event_key} className="py-4 flex flex-wrap items-center justify-between gap-4">
                    <div className="min-w-[220px] flex-1">
                      <div className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={rule.enabled}
                          onChange={(e) => {
                            const updated = { ...rule, enabled: e.target.checked };
                            void handleSaveAutomation(updated);
                          }}
                          className="h-4 w-4 rounded border-slate-300 text-indigo-600"
                        />
                        <span className="text-sm font-semibold text-slate-900">{info.title}</span>
                      </div>
                      <p className="mt-0.5 pl-6 text-xs text-slate-500">{info.subtitle}</p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        value={rule.mode}
                        onChange={(e) => {
                          const updated = {
                            ...rule,
                            mode: e.target.value as AutomationRuleItem["mode"],
                          };
                          void handleSaveAutomation(updated);
                        }}
                        className="rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800"
                      >
                        <option value="auto_send">Auto-send</option>
                        <option value="require_approval">Require Approval</option>
                        <option value="disabled">Disabled</option>
                      </select>
                      <input
                        type="text"
                        value={rule.template_name}
                        onChange={(e) =>
                          setAutomations((prev) =>
                            prev.map((r) => (r.event_key === rule.event_key ? { ...r, template_name: e.target.value } : r))
                          )
                        }
                        onBlur={() => void handleSaveAutomation(rule)}
                        className="w-36 rounded-xl border border-slate-200 px-2.5 py-1.5 text-xs text-slate-800"
                        placeholder="Template name"
                      />
                      <label className="inline-flex items-center gap-1.5 text-xs text-slate-600">
                        <input
                          type="checkbox"
                          checked={rule.attach_pdf}
                          onChange={(e) => void handleSaveAutomation({ ...rule, attach_pdf: e.target.checked })}
                        />
                        Attach PDF
                      </label>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      )}

      {activeTab === "templates" && (
        <div className="grid gap-6 lg:grid-cols-12">
          <Card className="p-6 lg:col-span-7 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-lg font-bold text-slate-900">Meta Message Templates</h2>
                <p className="text-xs text-slate-500">Approved templates are required when messaging customers outside the 24h window.</p>
              </div>
              <button
                type="button"
                disabled={isInDevelopment || !connection?.connected}
                onClick={() => void handleSyncTemplates()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Sync from Meta
              </button>
            </div>
            {templates.length === 0 ? (
              <p className="py-8 text-center text-xs text-slate-400">
                No templates synced yet. Sync from Meta or submit a new utility template.
              </p>
            ) : (
              <div className="space-y-2.5">
                {templates.map((t) => (
                  <div key={t.id} className="rounded-xl border border-slate-200 p-3 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <span className="font-bold text-slate-900">{t.name}</span>
                        <span className="ml-2 text-slate-500">
                          ({t.category} · {t.language})
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                            t.status === "APPROVED"
                              ? "bg-emerald-50 text-emerald-700"
                              : t.status === "REJECTED"
                              ? "bg-rose-50 text-rose-700"
                              : "bg-amber-50 text-amber-700"
                          }`}
                        >
                          {t.status}
                        </span>
                        <span className="text-slate-400">Used {t.usage_count}x</span>
                        <button
                          type="button"
                          onClick={() => void handleDeleteTemplate(t.id)}
                          className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                    {t.rejected_reason && (
                      <p className="mt-1 text-[11px] text-rose-600">Rejected reason: {t.rejected_reason}</p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </Card>

          <Card className="p-6 lg:col-span-5 space-y-4">
            <h3 className="text-base font-bold text-slate-900">Create New Template</h3>
            <form onSubmit={(e) => void handleCreateTemplate(e)} className="space-y-3">
              <input
                type="text"
                required
                disabled={isInDevelopment}
                value={tplName}
                onChange={(e) => setTplName(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "_"))}
                placeholder="template_name (lowercase_underscore)"
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs text-slate-800"
              />
              <div className="grid gap-2 sm:grid-cols-3">
                <select
                  value={tplCategory}
                  onChange={(e) => setTplCategory(e.target.value as "UTILITY" | "MARKETING" | "AUTHENTICATION")}
                  className="rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-xs"
                >
                  <option value="UTILITY">UTILITY</option>
                  <option value="MARKETING">MARKETING</option>
                  <option value="AUTHENTICATION">AUTH</option>
                </select>
                <input
                  type="text"
                  value={tplLanguage}
                  onChange={(e) => setTplLanguage(e.target.value)}
                  placeholder="en_US"
                  className="rounded-xl border border-slate-200 px-2.5 py-2 text-xs"
                />
                <select
                  value={tplHeaderType}
                  onChange={(e) => setTplHeaderType(e.target.value as "NONE" | "TEXT" | "DOCUMENT")}
                  className="rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-xs"
                >
                  <option value="DOCUMENT">PDF Header</option>
                  <option value="TEXT">Text Header</option>
                  <option value="NONE">No Header</option>
                </select>
              </div>
              <textarea
                rows={4}
                required
                value={tplBody}
                onChange={(e) => setTplBody(e.target.value)}
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs text-slate-800"
              />
              <button
                type="submit"
                disabled={creatingTpl || isInDevelopment || !connection?.connected}
                className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" />
                {creatingTpl ? "Submitting..." : "Submit Template to Meta"}
              </button>
            </form>
          </Card>
        </div>
      )}

      {activeTab === "admin" && (
        <div className="grid gap-6 lg:grid-cols-12">
          <Card className="p-6 lg:col-span-5 space-y-4">
            <div className="flex items-center gap-2">
              <UserPlus className="h-4 w-4 text-indigo-600" />
              <h2 className="text-base font-bold text-slate-900">Authorized Admin Numbers</h2>
            </div>
            <p className="text-xs text-slate-500">
              Only authorized owners and employees listed here can query reports or run ERP actions via the Admin WhatsApp Assistant.
            </p>
            <form onSubmit={(e) => void handleAddAdminUser(e)} className="space-y-3">
              <input
                type="text"
                required
                value={adminName}
                onChange={(e) => setAdminName(e.target.value)}
                placeholder="Employee / Owner Name"
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs"
              />
              <div className="grid gap-2 sm:grid-cols-2">
                <input
                  type="text"
                  required
                  value={adminPhone}
                  onChange={(e) => setAdminPhone(e.target.value)}
                  placeholder="919876543210"
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs"
                />
                <select
                  value={adminRole}
                  onChange={(e) => setAdminRole(e.target.value as AdminUserItem["role"])}
                  className="rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-xs"
                >
                  <option value="owner">Owner (Full Access)</option>
                  <option value="admin">Admin</option>
                  <option value="accountant">Accountant</option>
                  <option value="sales">Sales</option>
                  <option value="operations">Operations</option>
                  <option value="staff">Staff (Read-limited)</option>
                </select>
              </div>
              <button
                type="submit"
                disabled={savingAdmin}
                className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" />
                {savingAdmin ? "Saving..." : "Authorize Number"}
              </button>
            </form>

            <div className="divide-y divide-slate-100 pt-2">
              {adminUsers.length === 0 ? (
                <p className="py-4 text-xs text-slate-400">
                  No additional employee numbers added yet (the company profile phone acts as Owner by default).
                </p>
              ) : (
                adminUsers.map((u) => (
                  <div key={u.id} className="flex items-center justify-between py-2.5 text-xs">
                    <div>
                      <p className="font-semibold text-slate-900">
                        {u.display_name}{" "}
                        <span className="ml-1 rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-bold uppercase text-indigo-700">
                          {u.role}
                        </span>
                      </p>
                      <p className="text-slate-500">{u.normalized_phone}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleDeleteAdminUser(u.id)}
                      className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))
              )}
            </div>
          </Card>

          <Card className="p-6 lg:col-span-7 space-y-4">
            <div className="flex items-center gap-2">
              <Activity className="h-4 w-4 text-emerald-600" />
              <h2 className="text-base font-bold text-slate-900">Admin Assistant Audit History</h2>
            </div>
            {assistantLogs.length === 0 ? (
              <p className="py-8 text-center text-xs text-slate-400">
                No WhatsApp assistant actions logged yet.
              </p>
            ) : (
              <div className="max-h-[420px] space-y-2 overflow-y-auto pr-1">
                {assistantLogs.map((log) => (
                  <div key={log.id} className="rounded-xl border border-slate-100 bg-slate-50/70 p-3 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-slate-900">
                        {log.actor_name || log.actor_phone} ({log.actor_role})
                      </span>
                      <span className="text-[10px] text-slate-400">{new Date(log.created_at).toLocaleString()}</span>
                    </div>
                    <p className="mt-1 text-slate-700">{log.input_text}</p>
                    <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[10px]">
                      <span className="rounded bg-indigo-50 px-1.5 py-0.5 font-semibold text-indigo-700">{log.intent}</span>
                      <span className="rounded bg-slate-200 px-1.5 py-0.5 font-semibold text-slate-700">{log.action_taken}</span>
                      <span className="rounded bg-emerald-50 px-1.5 py-0.5 font-semibold text-emerald-700">{log.status}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      )}

      {activeTab === "analytics" && (
        <div className="space-y-6">
          {!analytics ? (
            <Card className="p-6 text-xs text-slate-400">Loading WhatsApp analytics...</Card>
          ) : (
            <>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <InfoTile label="Submitted / Sent" value={String(analytics.summary.messages_submitted)} />
                <InfoTile label="Delivered" value={`${analytics.summary.messages_delivered} (${analytics.summary.delivery_rate_pct}%)`} />
                <InfoTile label="Read" value={String(analytics.summary.messages_read)} />
                <InfoTile label="Failed Messages" value={String(analytics.summary.messages_failed)} />
                <InfoTile label="Inbound Messages" value={String(analytics.summary.messages_inbound)} />
                <InfoTile label="Conversations" value={String(analytics.summary.total_conversations)} />
                <InfoTile label="Customer Response Rate" value={`${analytics.summary.customer_response_rate_pct}%`} />
                <InfoTile label="Human Takeover" value={String(analytics.summary.human_takeover_conversations)} />
              </div>

              <Card className="p-6 space-y-3">
                <h3 className="text-base font-bold text-slate-900">Automation Outbox & Failed Job Recovery</h3>
                {analytics.outbox_jobs.length === 0 ? (
                  <p className="text-xs text-slate-400">No automated WhatsApp jobs recorded yet.</p>
                ) : (
                  <div className="divide-y divide-slate-100">
                    {analytics.outbox_jobs.map((job) => (
                      <div key={job.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs">
                        <div>
                          <span className="font-semibold text-slate-900">{job.event_key}</span>
                          <span className="ml-2 text-slate-500">
                            → {job.recipient_name || job.recipient_phone} ({job.recipient_phone})
                          </span>
                          {job.last_error && (
                            <p className="text-[11px] text-rose-600">{job.last_error}</p>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                              job.status === "sent"
                                ? "bg-emerald-50 text-emerald-700"
                                : job.status === "failed"
                                ? "bg-rose-50 text-rose-700"
                                : "bg-amber-50 text-amber-700"
                            }`}
                          >
                            {job.status}
                          </span>
                          {job.status === "failed" && !isInDevelopment && (
                            <button
                              type="button"
                              onClick={() => void handleRetryOutboxJob(job.id)}
                              className="rounded-lg bg-slate-900 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-slate-800"
                            >
                              Retry
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </Card>
            </>
          )}
        </div>
      )}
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
