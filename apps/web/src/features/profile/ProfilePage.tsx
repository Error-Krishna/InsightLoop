import React, { useContext, useEffect, useState } from "react";
import { Link, UNSAFE_NavigationContext } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import Card from "../../components/Card";
import api from "../../lib/api";
import { clearSession, getCurrentUser, updateStoredUser } from "../../lib/auth";
import { getTenantCacheKey, queryKeys, withQueryBoundary } from "../../lib/queryClient";

interface ProfileValues {
  name: string;
  company_name: string;
  address: string;
  company_email: string;
  company_phone: string;
  gst_number: string;
  bank_account_number: string;
  ifsc_code: string;
  bank_name: string;
  branch_name: string;
}

const initialValues: ProfileValues = {
  name: "",
  company_name: "",
  address: "",
  company_email: "",
  company_phone: "",
  gst_number: "",
  bank_account_number: "",
  ifsc_code: "",
  bank_name: "",
  branch_name: "",
};

interface ProfileFiles {
  logo: File | null;
  stamp: File | null;
  signature: File | null;
}

const initialFiles: ProfileFiles = {
  logo: null,
  stamp: null,
  signature: null,
};

function ProfilePage() {
  const navCtx = useContext(UNSAFE_NavigationContext);
  const inRouter = Boolean(navCtx);
  const queryClient = useQueryClient();
  const tenantKey = getTenantCacheKey();
  const currentUser = getCurrentUser();
  const [values, setValues] = useState<ProfileValues>(initialValues);
  const [files, setFiles] = useState<ProfileFiles>(initialFiles);
  const [saving, setSaving] = useState(false);
  const [twoFaSecret, setTwoFaSecret] = useState<string | null>(null);
  const [twoFaCode, setTwoFaCode] = useState("");
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);

  const profileQuery = useQuery({
    queryKey: queryKeys.profile.current(tenantKey),
    queryFn: async () => {
      const { data } = await api.get<{
        user?: { name?: string };
        company?: Partial<Record<string, string>>;
      }>("/profile/");
      return data;
    },
  });

  useEffect(() => {
    const data = profileQuery.data;
    if (!data) return;
    setValues({
      name: data.user?.name || "",
      company_name: data.company?.name || "",
      address: data.company?.address || "",
      company_email: data.company?.email || "",
      company_phone: data.company?.phone || "",
      gst_number: data.company?.gst_number || "",
      bank_account_number: data.company?.bank_account_number || "",
      ifsc_code: data.company?.ifsc_code || "",
      bank_name: data.company?.bank_name || "",
      branch_name: data.company?.branch_name || "",
    });
  }, [profileQuery.data]);

  useEffect(() => {
    if (profileQuery.isError) {
      toast.error("Failed to load profile");
    }
  }, [profileQuery.isError]);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    const maxBytes = 5 * 1024 * 1024;
    for (const [key, file] of Object.entries(files)) {
      if (file && file.size > maxBytes) {
        toast.error(`${key.charAt(0).toUpperCase() + key.slice(1)} image must be 5 MB or smaller.`);
        return;
      }
    }

    const payload = new FormData();
    Object.entries(values).forEach(([key, value]) => {
      if (value !== null && value !== undefined) {
        payload.append(key, value);
      }
    });
    Object.entries(files).forEach(([key, file]) => {
      if (file) {
        payload.append(key, file);
      }
    });

    setSaving(true);
    try {
      await api.put("/profile/", payload, {
        headers: { "Content-Type": "multipart/form-data" },
      });
      toast.success("Profile updated");
      setFiles(initialFiles);
      void queryClient.invalidateQueries({ queryKey: queryKeys.profile.all(tenantKey) });
    } catch {
      toast.error("Failed to update profile");
    } finally {
      setSaving(false);
    }
  }

  const identityFields: [keyof ProfileValues, string, string][] = [
    ["name", "Contact Name", "e.g. John Doe"],
    ["company_name", "Company Name", "e.g. Acme Textiles Ltd"],
    ["company_email", "Company Email", "contact@acme.com"],
    ["company_phone", "Company Phone", "+91 98765 43210"],
    ["address", "Company Address", "123 Industrial Phase 2, City, State"],
  ];

  const bankingFields: [keyof ProfileValues, string, string][] = [
    ["gst_number", "GST Number", "27AAAAA0000A1Z5"],
    ["bank_account_number", "Account Number", "9876543210123"],
    ["ifsc_code", "IFSC Code", "HDFC0001234"],
    ["bank_name", "Bank Name", "HDFC Bank"],
    ["branch_name", "Branch", "Main Industrial Branch"],
  ];

  const fileFields: [keyof ProfileFiles, string, string][] = [
    ["logo", "Company Logo", "PNG, JPG or SVG for invoice header"],
    ["stamp", "Stamp", "Official round seal/stamp image"],
    ["signature", "Signature", "Authorized signatory transparent image"],
  ];

  return (
    <div className="space-y-6">
      <Card className="p-6 md:p-8">
        <div className="border-b border-slate-100 pb-5">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-slate-900">Profile & Company Settings</h1>
              <p className="mt-1 text-sm text-slate-500">
                Manage your personal contact details, organizational identity, banking information, and billing assets.
              </p>
            </div>
            <div className="flex items-center gap-3">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-600 font-bold text-lg shadow-sm border border-indigo-100">
                {values.name ? values.name.charAt(0).toUpperCase() : values.company_name ? values.company_name.charAt(0).toUpperCase() : "IL"}
              </div>
              <div className="hidden sm:block">
                <p className="text-sm font-semibold text-slate-800">{values.company_name || "InsightLoop Organization"}</p>
                <p className="text-xs text-slate-400">{values.company_email || "Active Workspace"}</p>
              </div>
            </div>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="mt-6 space-y-8">
          {/* Identity & Contact Details */}
          <div>
            <div className="mb-4">
              <h2 className="text-sm font-bold uppercase tracking-wider text-indigo-600">Company & Contact Information</h2>
              <p className="text-xs text-slate-500">Primary legal entity and correspondence information.</p>
            </div>
            <div className="grid gap-4 md:grid-cols-2">
              {identityFields.map(([key, label, placeholder]) => (
                <label key={key} className={`block text-xs font-semibold text-slate-600 ${key === "address" ? "md:col-span-2" : ""}`}>
                  {label}
                  <input
                    value={values[key] || ""}
                    placeholder={placeholder}
                    onChange={(event) => setValues((current) => ({ ...current, [key]: event.target.value }))}
                    className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-slate-50/60 px-4 py-2.5 text-sm font-medium text-slate-800 placeholder-slate-400 focus:border-indigo-500 focus:bg-white focus:ring-4 focus:ring-indigo-100 outline-none transition-all"
                  />
                </label>
              ))}
            </div>
          </div>

          {/* Tax & Banking Details */}
          <div className="border-t border-slate-100 pt-6">
            <div className="mb-4">
              <h2 className="text-sm font-bold uppercase tracking-wider text-indigo-600">Tax & Bank Account Details</h2>
              <p className="text-xs text-slate-500">Used for generating Pakka bills, payment reconciliations, and tax invoices.</p>
            </div>
            <div className="grid gap-4 md:grid-cols-2">
              {bankingFields.map(([key, label, placeholder]) => (
                <label key={key} className="block text-xs font-semibold text-slate-600">
                  {label}
                  <input
                    value={values[key] || ""}
                    placeholder={placeholder}
                    onChange={(event) => setValues((current) => ({ ...current, [key]: event.target.value }))}
                    className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-slate-50/60 px-4 py-2.5 text-sm font-medium text-slate-800 placeholder-slate-400 focus:border-indigo-500 focus:bg-white focus:ring-4 focus:ring-indigo-100 outline-none transition-all"
                  />
                </label>
              ))}
            </div>
          </div>

          {/* Assets: Logo, Stamp, Signature */}
          <div className="border-t border-slate-100 pt-6">
            <div className="mb-4">
              <h2 className="text-sm font-bold uppercase tracking-wider text-indigo-600">Invoice Branding Assets</h2>
              <p className="text-xs text-slate-500">Upload high-resolution graphics for PDF bill letterheads and official authorization.</p>
            </div>
            <div className="grid gap-4 md:grid-cols-3">
              {fileFields.map(([key, label, hint]) => (
                <label key={key} className="block rounded-xl border border-slate-200/90 bg-slate-50/40 p-4 transition-all hover:bg-slate-50/80">
                  <span className="block text-xs font-semibold text-slate-700">{label}</span>
                  <span className="block text-[11px] text-slate-400 mt-0.5">{hint}</span>
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/svg+xml"
                    onChange={(event) => setFiles((current) => ({ ...current, [key]: event.target.files?.[0] || null }))}
                    className="mt-3 block w-full text-xs text-slate-500 file:mr-2.5 file:rounded-lg file:border-0 file:bg-indigo-50 file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-indigo-600 hover:file:bg-indigo-100 transition-all cursor-pointer"
                  />
                </label>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-end border-t border-slate-100 pt-6">
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center justify-center rounded-xl bg-gradient-to-r from-indigo-600 to-indigo-700 px-6 py-2.5 text-sm font-semibold text-white shadow-sm shadow-indigo-200 hover:from-indigo-700 hover:to-indigo-800 disabled:cursor-not-allowed disabled:opacity-50 transition-all active:scale-[0.99]"
            >
              {saving ? "Saving..." : "Save Profile"}
            </button>
          </div>
        </form>
      </Card>

      {/* Account Security & 2FA */}
      <Card className="p-6 md:p-8 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-4">
          <div>
            <h2 className="text-lg font-bold text-slate-900">Account Security & Two-Factor Auth</h2>
            <p className="text-xs text-slate-500">
              Manage your password, active sessions across devices, and optional TOTP two-factor authentication.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {inRouter ? (
              <Link
                to="/change-password"
                className="rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Change Password
              </Link>
            ) : (
              <a
                href="/change-password"
                className="rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Change Password
              </a>
            )}
            <button
              type="button"
              onClick={async () => {
                try {
                  await api.post("/auth/logout-all/");
                  clearSession();
                  toast.success("Logged out from all devices.");
                  if (navCtx?.navigator) navCtx.navigator.replace("/login");
                  else window.location.replace("/login");
                } catch {
                  toast.error("Failed to revoke all sessions");
                }
              }}
              className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100"
            >
              Logout All Devices
            </button>
          </div>
        </div>

        <div className="space-y-3">
          {currentUser?.two_factor_enabled ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 p-4">
              <div>
                <p className="text-sm font-bold text-emerald-900">Two-Factor Authentication is Enabled</p>
                <p className="text-xs text-emerald-700">Enter a current 6-digit code to disable 2FA.</p>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  placeholder="6-digit code"
                  value={twoFaCode}
                  onChange={(e) => setTwoFaCode(e.target.value)}
                  className="w-32 rounded-xl border border-emerald-200 bg-white px-3 py-1.5 text-xs"
                />
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await api.post("/auth/2fa/disable/", { code: twoFaCode });
                      if (currentUser) updateStoredUser({ ...currentUser, two_factor_enabled: false });
                      setTwoFaCode("");
                      toast.success("2FA disabled");
                    } catch {
                      toast.error("Invalid verification code");
                    }
                  }}
                  className="rounded-xl bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white"
                >
                  Disable 2FA
                </button>
              </div>
            </div>
          ) : twoFaSecret ? (
            <div className="rounded-2xl border border-indigo-200 bg-indigo-50/50 p-4 space-y-3">
              <p className="text-xs font-semibold text-slate-800">
                Add this secret key to your authenticator app (Google Authenticator / Authy / 1Password):
              </p>
              <code className="block rounded-xl bg-white px-3 py-2 text-xs font-mono text-indigo-700 border border-indigo-100">
                {twoFaSecret}
              </code>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  placeholder="Enter 6-digit code"
                  value={twoFaCode}
                  onChange={(e) => setTwoFaCode(e.target.value)}
                  className="w-40 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs"
                />
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      const { data } = await api.post<{ enabled: boolean; recovery_codes: string[] }>(
                        "/auth/2fa/enable/",
                        { code: twoFaCode }
                      );
                      setRecoveryCodes(data.recovery_codes);
                      setTwoFaSecret(null);
                      setTwoFaCode("");
                      if (currentUser) updateStoredUser({ ...currentUser, two_factor_enabled: true });
                      toast.success("2FA enabled! Save your recovery codes.");
                    } catch {
                      toast.error("Invalid verification code");
                    }
                  }}
                  className="rounded-xl bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white"
                >
                  Verify & Enable
                </button>
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-between rounded-2xl border border-slate-200 bg-slate-50/70 p-4">
              <div>
                <p className="text-sm font-semibold text-slate-900">Two-Factor Authentication (TOTP)</p>
                <p className="text-xs text-slate-500">Protect your account with an authenticator app code on login.</p>
              </div>
              <button
                type="button"
                onClick={async () => {
                  try {
                    const { data } = await api.post<{ secret: string }>("/auth/2fa/setup/");
                    setTwoFaSecret(data.secret);
                  } catch {
                    toast.error("Could not start 2FA setup");
                  }
                }}
                className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
              >
                Enable 2FA
              </button>
            </div>
          )}

          {recoveryCodes && (
            <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900 space-y-2">
              <p className="font-bold">Save these one-time 2FA recovery codes safely:</p>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono">
                {recoveryCodes.map((c) => (
                  <span key={c} className="rounded bg-white px-2 py-1 border border-amber-200 text-center">
                    {c}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}

const WrappedProfilePage = withQueryBoundary(ProfilePage);
export default WrappedProfilePage;
