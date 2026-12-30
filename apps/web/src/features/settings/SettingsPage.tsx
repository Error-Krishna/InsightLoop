import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, ArrowRight, Building2, Lock, RefreshCw, ShieldCheck, SlidersHorizontal, UserCheck } from "lucide-react";
import { toast } from "sonner";
import Card from "../../components/Card";
import { WhatsAppInDevBadge, useWhatsAppFeatureStatus } from "../../components/WhatsAppStatusBanner";
import api from "../../lib/api";
import { getCurrentUser, userHasPermission } from "../../lib/auth";
import { getTenantCacheKey, queryKeys, withQueryBoundary } from "../../lib/queryClient";

interface SettingToggleConfig {
  key: "ai_assistant_enabled" | "ai_notebook_enabled" | "ai_order_intelligence_enabled";
  label: string;
  description: string;
}

const WORKSPACE_FEATURE_CONTROLS: readonly SettingToggleConfig[] = [
  {
    key: "ai_assistant_enabled",
    label: "AI Analytics Assistant",
    description:
      "Allow revenue trends, profit analysis, worker productivity, and CSV exports on the AI Assistant page.",
  },
  {
    key: "ai_notebook_enabled",
    label: "AI Business Notebook",
    description:
      "Allow interpreting typed operational notes into draft ledger and order proposals for approval.",
  },
  {
    key: "ai_order_intelligence_enabled",
    label: "AI Order Draft Extraction",
    description:
      "Automatically extract draft order and payment proposals when automated message channels are enabled.",
  },
];

function SettingsPage() {
  const queryClient = useQueryClient();
  const tenantKey = getTenantCacheKey();
  const user = getCurrentUser();
  const userRole = user?.role ?? "owner";
  const canEditWorkspaceSettings = userHasPermission("settings.edit", "all", user);
  const { isInDevelopment: isWhatsAppInDev, connection: waConnection } = useWhatsAppFeatureStatus();

  const [draftSettings, setDraftSettings] = useState<Record<string, boolean> | null>(null);
  const [saving, setSaving] = useState(false);

  const settingsQuery = useQuery({
    queryKey: queryKeys.profile.settings(tenantKey),
    queryFn: async () => {
      const { data } = await api.get<{
        workspace_settings?: Record<string, boolean>;
      }>("/profile/settings/");
      return data;
    },
  });

  const loading = settingsQuery.isLoading;

  const savedSnapshot = useMemo(
    () => ({
      ai_assistant_enabled: settingsQuery.data?.workspace_settings?.ai_assistant_enabled ?? true,
      ai_notebook_enabled: settingsQuery.data?.workspace_settings?.ai_notebook_enabled ?? true,
      ai_order_intelligence_enabled:
        settingsQuery.data?.workspace_settings?.ai_order_intelligence_enabled ?? true,
    }),
    [settingsQuery.data]
  );

  const settings = draftSettings ?? savedSnapshot;

  useEffect(() => {
    if (settingsQuery.isError) {
      toast.error("Failed to load workspace settings");
    }
  }, [settingsQuery.isError]);

  const hasUnsavedChanges = useMemo(() => {
    if (!draftSettings) return false;
    return WORKSPACE_FEATURE_CONTROLS.some(
      (ctrl) => Boolean(draftSettings[ctrl.key]) !== Boolean(savedSnapshot[ctrl.key])
    );
  }, [draftSettings, savedSnapshot]);

  async function saveSettings() {
    if (!canEditWorkspaceSettings) {
      toast.error("Only a workspace owner or admin can update workspace settings");
      return;
    }
    setSaving(true);
    try {
      const payload = {
        ai_assistant_enabled: Boolean(settings.ai_assistant_enabled),
        ai_notebook_enabled: Boolean(settings.ai_notebook_enabled),
        ai_order_intelligence_enabled: Boolean(settings.ai_order_intelligence_enabled),
      };
      const { data } = await api.put<{ workspace_settings?: Record<string, boolean> }>(
        "/profile/settings/",
        payload
      );
      const updated = {
        ai_assistant_enabled: data.workspace_settings?.ai_assistant_enabled ?? payload.ai_assistant_enabled,
        ai_notebook_enabled: data.workspace_settings?.ai_notebook_enabled ?? payload.ai_notebook_enabled,
        ai_order_intelligence_enabled:
          data.workspace_settings?.ai_order_intelligence_enabled ?? payload.ai_order_intelligence_enabled,
      };
      queryClient.setQueryData(queryKeys.profile.settings(tenantKey), {
        ...data,
        workspace_settings: updated,
      });
      setDraftSettings(null);
      void queryClient.invalidateQueries({ queryKey: queryKeys.profile.settings(tenantKey) });
      toast.success("Settings updated");
    } catch (err: unknown) {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      toast.error(detail ?? "Failed to save settings");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      {settingsQuery.isError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
        >
          <span className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0 text-rose-600" />
            Unable to load workspace settings from the server.
          </span>
          <button
            type="button"
            onClick={() => void settingsQuery.refetch()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-white px-3 py-1.5 text-xs font-semibold text-rose-700 ring-1 ring-rose-200 hover:bg-rose-50"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Retry
          </button>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Workspace Overview & Company Shortcuts */}
        <Card className="p-6 md:p-8">
          <div className="border-b border-slate-100 pb-5">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
                <Building2 className="h-5 w-5" />
              </div>
              <div>
                <h1 className="text-xl font-bold tracking-tight text-slate-900">Workspace Settings</h1>
                <p className="text-xs text-slate-500">
                  Your organization identity, access role, and feature controls.
                </p>
              </div>
            </div>
          </div>

          <div className="mt-6 space-y-3.5">
            <InfoTile
              icon={<Building2 className="h-4 w-4 text-indigo-600" />}
              label="Active Workspace"
              value={user?.company_name || "Your Company Workspace"}
            />
            <InfoTile
              icon={<UserCheck className="h-4 w-4 text-emerald-600" />}
              label="Signed-in Account"
              value={user?.email || "Authenticated session"}
            />
            <InfoTile
              icon={<ShieldCheck className="h-4 w-4 text-sky-600" />}
              label="Access Role"
              value={userRole.charAt(0).toUpperCase() + userRole.slice(1)}
            />
          </div>

          <div className="mt-6 rounded-2xl border border-indigo-100/80 bg-indigo-50/60 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-xs font-semibold text-indigo-950">
                  Company Identity, GST & Billing Assets
                </p>
                <p className="mt-0.5 text-xs text-indigo-700/90">
                  Edit your company name, GST number, bank account details, logo, stamp, and signature.
                </p>
              </div>
              <Link
                to="/profile"
                className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white shadow-2xs transition hover:bg-indigo-700"
              >
                Open Profile
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          </div>

          <div className="mt-4 rounded-2xl border border-slate-200 bg-slate-50/70 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <p className="text-xs font-semibold text-slate-900">WhatsApp Business Cloud API</p>
                  {isWhatsAppInDev ? (
                    <WhatsAppInDevBadge />
                  ) : (
                    <span className="inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-emerald-700">
                      {waConnection?.connected ? "Connected" : "Ready"}
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-500">
                  {isWhatsAppInDev
                    ? "WhatsApp messaging is currently in development and disabled until official setup is complete."
                    : waConnection?.connected
                    ? "WhatsApp Business Cloud API is active for customer notifications, inbox, and admin assistant."
                    : "Connect your official WhatsApp Business Account to enable customer notifications and admin assistant."}
                </p>
              </div>
              <Link
                to="/settings/integrations/whatsapp"
                className="rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-100"
              >
                {isWhatsAppInDev ? "View Status" : "Manage WhatsApp"}
              </Link>
            </div>
          </div>
        </Card>

        {/* Functional Operational Feature Toggles */}
        <Card className="p-6 md:p-8">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-5">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
                <SlidersHorizontal className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-xl font-bold tracking-tight text-slate-900">Feature Controls</h2>
                <p className="text-xs text-slate-500">
                  Saved operational defaults applied across your workspace.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void saveSettings()}
              disabled={loading || saving || !canEditWorkspaceSettings || (!hasUnsavedChanges && !settingsQuery.isError)}
              className="inline-flex items-center justify-center rounded-xl bg-gradient-to-r from-indigo-600 to-indigo-700 px-5 py-2.5 text-xs font-semibold text-white shadow-sm shadow-indigo-200 transition-all hover:from-indigo-700 hover:to-indigo-800 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {saving ? "Saving..." : "Save"}
            </button>
          </div>

          {!canEditWorkspaceSettings && (
            <div className="mt-4 flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-800">
              <Lock className="h-3.5 w-3.5 shrink-0" />
              <span>Only a workspace owner or admin can modify workspace feature controls.</span>
            </div>
          )}

          {loading ? (
            <div className="mt-6 space-y-3" aria-busy="true" aria-label="Loading workspace settings">
              {[1, 2, 3].map((idx) => (
                <div key={idx} className="h-20 animate-pulse rounded-xl bg-slate-100" />
              ))}
            </div>
          ) : (
            <div className="mt-6 space-y-3">
              {WORKSPACE_FEATURE_CONTROLS.map((ctrl) => (
                <Toggle
                  key={ctrl.key}
                  label={ctrl.label}
                  description={ctrl.description}
                  checked={Boolean(settings[ctrl.key])}
                  disabled={loading || saving || !canEditWorkspaceSettings}
                  onChange={(checked) =>
                    setDraftSettings((current) => ({
                      ...(current ?? savedSnapshot),
                      [ctrl.key]: checked,
                    }))
                  }
                />
              ))}

              {isWhatsAppInDev ? (
                <div className="flex items-start justify-between gap-4 rounded-xl border border-slate-200/70 bg-slate-50/40 px-4 py-3.5 opacity-75">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-slate-700">WhatsApp Inbox & Invoice Share</span>
                      <WhatsAppInDevBadge />
                    </div>
                    <p className="mt-0.5 text-xs text-slate-500">
                      Unavailable while Meta Cloud API approval and onboarding are in development.
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={false}
                    disabled
                    aria-label="WhatsApp Inbox & Invoice Share (In Development)"
                    className="mt-1 h-4 w-4 cursor-not-allowed rounded border-slate-300 text-slate-400"
                  />
                </div>
              ) : (
                <div className="flex items-start justify-between gap-4 rounded-xl border border-emerald-200/70 bg-emerald-50/30 px-4 py-3.5">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-slate-800">WhatsApp Inbox & Invoice Share</span>
                      <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold uppercase text-emerald-700">
                        Active
                      </span>
                    </div>
                    <p className="mt-0.5 text-xs text-slate-500">
                      Configure automated notifications, templates, and team permissions in WhatsApp Settings.
                    </p>
                  </div>
                  <Link
                    to="/settings/integrations/whatsapp"
                    className="rounded-lg bg-white px-2.5 py-1 text-xs font-semibold text-indigo-600 ring-1 ring-slate-200 hover:bg-slate-50"
                  >
                    Configure
                  </Link>
                </div>
              )}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}

interface ToggleProps {
  label: string;
  description: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}

function Toggle({ label, description, checked, onChange, disabled }: ToggleProps) {
  return (
    <label
      className={`flex items-start justify-between gap-4 rounded-xl border border-slate-200/80 bg-slate-50/40 px-4 py-3.5 transition-colors ${
        disabled ? "cursor-not-allowed opacity-70" : "cursor-pointer hover:bg-slate-50"
      }`}
    >
      <div>
        <span className="block text-sm font-medium text-slate-800 select-none">{label}</span>
        <span className="mt-0.5 block text-xs leading-relaxed text-slate-500">{description}</span>
      </div>
      <div className="relative mt-1 inline-flex shrink-0 items-center">
        <input
          type="checkbox"
          checked={checked}
          disabled={disabled}
          onChange={(event) => onChange(event.target.checked)}
          className="h-4 w-4 cursor-pointer rounded border-slate-300 text-indigo-600 accent-indigo-600 transition-all focus:ring-indigo-500 disabled:cursor-not-allowed"
        />
      </div>
    </label>
  );
}

function InfoTile({ label, value, icon }: { label: string; value: string; icon?: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between rounded-xl border border-slate-100 bg-slate-50/70 p-4 transition-all hover:bg-slate-50">
      <div className="flex min-w-0 items-center gap-3">
        {icon && (
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-slate-100 bg-white shadow-xs">
            {icon}
          </div>
        )}
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">{label}</p>
          <p className="mt-0.5 truncate text-sm font-medium text-slate-800">{value}</p>
        </div>
      </div>
    </div>
  );
}

const WrappedSettingsPage = withQueryBoundary(SettingsPage);
export default WrappedSettingsPage;
