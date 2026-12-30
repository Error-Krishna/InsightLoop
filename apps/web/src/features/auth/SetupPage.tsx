import React, { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Building2, CheckCircle2, ShieldAlert } from "lucide-react";
import { toast } from "sonner";
import api from "../../lib/api";
import { setSession, type User } from "../../lib/auth";

export default function SetupPage() {
  const navigate = useNavigate();
  const [statusLoading, setStatusLoading] = useState(true);
  const [initialized, setInitialized] = useState(false);
  const [tokenRequired, setTokenRequired] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const [form, setForm] = useState({
    owner_name: "",
    owner_email: "",
    owner_username: "",
    owner_phone: "",
    password: "",
    confirm_password: "",
    company_name: "Shiv Shambhu Jute",
    timezone: "Asia/Kolkata",
    currency: "INR",
    financial_year_start_month: 4,
    address: "",
    gst_number: "",
    company_email: "",
    company_phone: "",
    setup_token: "",
  });

  useEffect(() => {
    let cancelled = false;
    api
      .get<{ initialized: boolean; company_name?: string; setup_token_required?: boolean }>(
        "/auth/setup/status/"
      )
      .then(({ data }) => {
        if (!cancelled) {
          setInitialized(Boolean(data?.initialized));
          setTokenRequired(Boolean(data?.setup_token_required));
          if (data?.company_name) {
            setForm((prev) => ({ ...prev, company_name: data.company_name || "Shiv Shambhu Jute" }));
          }
        }
      })
      .catch(() => {
        // Keep form visible on error
      })
      .finally(() => {
        if (!cancelled) setStatusLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (form.password !== form.confirm_password) {
      toast.error("Passwords do not match.");
      return;
    }
    setSubmitting(true);
    try {
      const payload: Record<string, unknown> = {
        owner_name: form.owner_name,
        owner_email: form.owner_email,
        owner_username: form.owner_username || undefined,
        owner_phone: form.owner_phone || undefined,
        password: form.password,
        company_name: form.company_name,
        timezone: form.timezone,
        currency: form.currency,
        financial_year_start_month: Number(form.financial_year_start_month) || 4,
        address: form.address || undefined,
        gst_number: form.gst_number || undefined,
        company_email: form.company_email || undefined,
        company_phone: form.company_phone || undefined,
        ...(form.setup_token ? { setup_token: form.setup_token } : {}),
      };
      const { data } = await api.post<{
        tokens: { access: string; refresh: string };
        user: User;
      }>("/auth/setup/bootstrap/", payload);

      setSession({
        access: data.tokens.access,
        refresh: data.tokens.refresh,
        user: data.user,
      });
      toast.success("Shiv Shambhu Jute system initialized!");
      void navigate("/dashboard", { replace: true });
    } catch (err: unknown) {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      toast.error(detail ?? "Setup initialization failed");
    } finally {
      setSubmitting(false);
    }
  }

  if (statusLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#f4f7fb]">
        <div className="text-sm font-medium text-slate-500">Checking system initialization status...</div>
      </div>
    );
  }

  if (initialized) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#f4f7fb] px-4">
        <div className="w-full max-w-md rounded-3xl border border-slate-200 bg-white p-8 text-center shadow-sm">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-600">
            <CheckCircle2 className="h-6 w-6" />
          </div>
          <h1 className="text-xl font-bold text-slate-900">System Already Initialized</h1>
          <p className="mt-2 text-sm text-slate-500">
            The initial Owner account and Shiv Shambhu Jute workspace are already configured. Setup endpoints are locked.
          </p>
          <Link
            to="/login"
            className="mt-6 inline-flex items-center justify-center rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700"
          >
            Go to Staff Sign In
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#f4f7fb] px-4 py-10">
      <div className="w-full max-w-2xl rounded-3xl border border-slate-200 bg-white p-8 shadow-sm sm:p-10">
        <div className="flex items-center gap-3 border-b border-slate-100 pb-5">
          <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-indigo-600 text-white">
            <Building2 className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-2xl font-bold text-slate-900">First-Run System Setup</h1>
            <p className="text-xs text-slate-500">
              Initialize Shiv Shambhu Jute company settings and create the initial Owner account.
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="mt-6 space-y-6">
          <div>
            <h2 className="text-xs font-bold uppercase tracking-wider text-indigo-600">
              1. Initial Owner Account
            </h2>
            <div className="mt-3 grid gap-4 sm:grid-cols-2">
              <label className="block text-xs font-semibold text-slate-600">
                Owner Full Name *
                <input
                  type="text"
                  required
                  value={form.owner_name}
                  onChange={(e) => setForm({ ...form, owner_name: e.target.value })}
                  placeholder="Deepak Goyal"
                  className="mt-1 block w-full rounded-xl border border-slate-200 bg-slate-50/60 px-3.5 py-2 text-sm text-slate-900"
                />
              </label>
              <label className="block text-xs font-semibold text-slate-600">
                Owner Email *
                <input
                  type="email"
                  required
                  value={form.owner_email}
                  onChange={(e) => setForm({ ...form, owner_email: e.target.value })}
                  placeholder="owner@shivshambhujute.com"
                  className="mt-1 block w-full rounded-xl border border-slate-200 bg-slate-50/60 px-3.5 py-2 text-sm text-slate-900"
                />
              </label>
              <label className="block text-xs font-semibold text-slate-600">
                Username (optional)
                <input
                  type="text"
                  value={form.owner_username}
                  onChange={(e) => setForm({ ...form, owner_username: e.target.value })}
                  placeholder="deepak.owner"
                  className="mt-1 block w-full rounded-xl border border-slate-200 bg-slate-50/60 px-3.5 py-2 text-sm text-slate-900"
                />
              </label>
              <label className="block text-xs font-semibold text-slate-600">
                Phone (optional)
                <input
                  type="text"
                  value={form.owner_phone}
                  onChange={(e) => setForm({ ...form, owner_phone: e.target.value })}
                  placeholder="+91 98765 43210"
                  className="mt-1 block w-full rounded-xl border border-slate-200 bg-slate-50/60 px-3.5 py-2 text-sm text-slate-900"
                />
              </label>
              <label className="block text-xs font-semibold text-slate-600">
                Strong Password * (min 8 chars, upper, lower, digit)
                <input
                  type="password"
                  required
                  value={form.password}
                  onChange={(e) => setForm({ ...form, password: e.target.value })}
                  className="mt-1 block w-full rounded-xl border border-slate-200 bg-slate-50/60 px-3.5 py-2 text-sm text-slate-900"
                />
              </label>
              <label className="block text-xs font-semibold text-slate-600">
                Confirm Password *
                <input
                  type="password"
                  required
                  value={form.confirm_password}
                  onChange={(e) => setForm({ ...form, confirm_password: e.target.value })}
                  className="mt-1 block w-full rounded-xl border border-slate-200 bg-slate-50/60 px-3.5 py-2 text-sm text-slate-900"
                />
              </label>
            </div>
          </div>

          <div>
            <h2 className="text-xs font-bold uppercase tracking-wider text-indigo-600">
              2. Company & Regional Settings
            </h2>
            <div className="mt-3 grid gap-4 sm:grid-cols-2">
              <label className="block text-xs font-semibold text-slate-600">
                Business Name *
                <input
                  type="text"
                  required
                  value={form.company_name}
                  onChange={(e) => setForm({ ...form, company_name: e.target.value })}
                  className="mt-1 block w-full rounded-xl border border-slate-200 bg-slate-50/60 px-3.5 py-2 text-sm text-slate-900"
                />
              </label>
              <label className="block text-xs font-semibold text-slate-600">
                GST Number
                <input
                  type="text"
                  value={form.gst_number}
                  onChange={(e) => setForm({ ...form, gst_number: e.target.value })}
                  placeholder="27AAAAA0000A1Z5"
                  className="mt-1 block w-full rounded-xl border border-slate-200 bg-slate-50/60 px-3.5 py-2 text-sm text-slate-900"
                />
              </label>
              <label className="block text-xs font-semibold text-slate-600">
                Timezone
                <input
                  type="text"
                  required
                  value={form.timezone}
                  onChange={(e) => setForm({ ...form, timezone: e.target.value })}
                  className="mt-1 block w-full rounded-xl border border-slate-200 bg-slate-50/60 px-3.5 py-2 text-sm text-slate-900"
                />
              </label>
              <label className="block text-xs font-semibold text-slate-600">
                Currency
                <input
                  type="text"
                  required
                  value={form.currency}
                  onChange={(e) => setForm({ ...form, currency: e.target.value })}
                  className="mt-1 block w-full rounded-xl border border-slate-200 bg-slate-50/60 px-3.5 py-2 text-sm text-slate-900"
                />
              </label>
              <label className="block text-xs font-semibold text-slate-600 sm:col-span-2">
                Company Address
                <input
                  type="text"
                  value={form.address}
                  onChange={(e) => setForm({ ...form, address: e.target.value })}
                  className="mt-1 block w-full rounded-xl border border-slate-200 bg-slate-50/60 px-3.5 py-2 text-sm text-slate-900"
                />
              </label>
            </div>
          </div>

          {tokenRequired && (
            <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4">
              <div className="flex items-center gap-2 text-xs font-bold text-amber-900">
                <ShieldAlert className="h-4 w-4" />
                Bootstrap Setup Token Required
              </div>
              <input
                type="password"
                required
                value={form.setup_token}
                onChange={(e) => setForm({ ...form, setup_token: e.target.value })}
                placeholder="Enter BOOTSTRAP_SETUP_TOKEN"
                className="mt-2 block w-full rounded-xl border border-amber-200 bg-white px-3.5 py-2 text-sm text-slate-900"
              />
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-xl bg-indigo-600 px-5 py-3 text-sm font-semibold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-60"
          >
            {submitting ? "Initializing..." : "Complete Setup & Create Owner Account"}
          </button>
        </form>
      </div>
    </div>
  );
}
