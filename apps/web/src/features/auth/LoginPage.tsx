import React, { useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { LoginSchema, type LoginInput } from "@insightloop/shared";
import { Building2, KeyRound, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import api from "../../lib/api";
import { setSession, User } from "../../lib/auth";
import GoogleSignInButton from "./GoogleSignInButton";

interface LoginResponse {
  tokens: {
    access: string;
    refresh: string;
  };
  user: User;
}

export default function LoginPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const [loading, setLoading] = useState(false);
  const [requires2fa, setRequires2fa] = useState(false);
  const [setupStatus, setSetupStatus] = useState<{
    initialized: boolean;
    company_name: string;
    google_login_enabled?: boolean;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .get<{ initialized: boolean; company_name: string; google_login_enabled?: boolean }>(
        "/auth/setup/status/"
      )
      .then(({ data }) => {
        if (!cancelled && data) {
          setSetupStatus(data);
        }
      })
      .catch(() => {
        // Ignore status check failures in offline/unit-test environments
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const {
    register,
    handleSubmit: handleFormSubmit,
    formState: { errors },
  } = useForm<Record<string, string>, unknown, LoginInput>({
    resolver: zodResolver(LoginSchema) as never,
    defaultValues: { identifier: "", password: "", totp_code: "" },
  });

  async function onSubmit(form: LoginInput) {
    setLoading(true);
    try {
      const idValue = (form.identifier ?? form.email ?? "").trim().toLowerCase();
      const payload: Record<string, string> = {
        identifier: idValue,
        email: idValue,
        password: form.password,
      };
      if (form.totp_code?.trim()) {
        payload.totp_code = form.totp_code.trim();
      }
      const { data } = await api.post<LoginResponse>("/auth/login/", payload);
      setSession({
        access: data.tokens.access,
        refresh: data.tokens.refresh,
        user: data.user,
      });
      toast.success("Welcome back");
      if (data.user.must_change_password) {
        void navigate("/change-password", { replace: true });
        return;
      }
      const target = (location.state as { from?: string } | null)?.from ?? "/dashboard";
      void navigate(target, { replace: true });
    } catch (error: unknown) {
      const respData = (error as { response?: { data?: { detail?: string; code?: string } } })?.response?.data;
      if (respData?.code === "TWO_FACTOR_REQUIRED") {
        setRequires2fa(true);
        toast.info("Enter your 6-digit 2FA authenticator code.");
        return;
      }
      toast.error(respData?.detail ?? "Login failed");
    } finally {
      setLoading(false);
    }
  }

  const companyName = setupStatus?.company_name || "Shiv Shambhu Jute";

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#f4f7fb] px-4 py-12 relative overflow-hidden">
      <div className="absolute -top-40 -left-40 h-96 w-96 rounded-full bg-indigo-100/60 blur-3xl pointer-events-none" />
      <div className="absolute -bottom-40 -right-40 h-96 w-96 rounded-full bg-blue-100/60 blur-3xl pointer-events-none" />

      <div className="w-full max-w-md relative z-10">
        <div className="mb-8 text-center">
          <div className="inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-tr from-[#4F6BF5] to-indigo-500 text-white shadow-lg shadow-indigo-500/20 mb-3">
            <Building2 className="h-6 w-6" />
          </div>
          <p className="text-xl font-bold tracking-tight text-slate-900">{companyName}</p>
          <p className="text-xs font-medium text-slate-500">Private Business Management System</p>
        </div>

        {setupStatus && !setupStatus.initialized && (
          <div className="mb-4 rounded-2xl border border-indigo-200 bg-indigo-50 p-4 text-center">
            <p className="text-xs font-semibold text-indigo-900">
              First-time system setup is required to initialize the Owner account.
            </p>
            <Link
              to="/setup"
              className="mt-2 inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
            >
              Launch First-Run Setup
            </Link>
          </div>
        )}

        <form
          onSubmit={handleFormSubmit(onSubmit)}
          className="rounded-3xl bg-white p-8 sm:p-10 shadow-[0_10px_35px_-5px_rgba(15,23,42,0.06),0_2px_10px_rgba(15,23,42,0.02)] border border-slate-100"
        >
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
            Staff Sign In
          </h1>
          <p className="mt-2 text-sm text-slate-500">
            Use your assigned {companyName} email or username.
          </p>

          <div className="mt-8 space-y-4">
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500">
              Email or Username
              <input
                type="text"
                required
                autoComplete="username"
                placeholder="name@company.com or username"
                {...register("identifier")}
                className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-slate-50/60 px-4 py-2.5 text-sm font-medium text-slate-900 placeholder-slate-400 focus:border-indigo-500 focus:bg-white focus:ring-4 focus:ring-indigo-100 outline-none transition-all"
              />
              {(errors.identifier?.message || errors.email?.message) && (
                <span className="mt-1 block text-xs font-medium normal-case tracking-normal text-rose-600">
                  {errors.identifier?.message || errors.email?.message}
                </span>
              )}
            </label>

            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500">
              Password
              <input
                type="password"
                required
                autoComplete="current-password"
                placeholder="••••••••"
                {...register("password")}
                className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-slate-50/60 px-4 py-2.5 text-sm font-medium text-slate-900 placeholder-slate-400 focus:border-indigo-500 focus:bg-white focus:ring-4 focus:ring-indigo-100 outline-none transition-all"
              />
              {errors.password?.message && (
                <span className="mt-1 block text-xs font-medium normal-case tracking-normal text-rose-600">
                  {errors.password.message}
                </span>
              )}
            </label>

            {requires2fa && (
              <label className="block text-xs font-semibold uppercase tracking-wider text-indigo-600">
                <span className="flex items-center gap-1.5">
                  <ShieldCheck className="h-3.5 w-3.5" />
                  2FA Code or Recovery Code
                </span>
                <input
                  type="text"
                  autoComplete="one-time-code"
                  placeholder="123456"
                  {...register("totp_code")}
                  className="mt-1.5 block w-full rounded-xl border border-indigo-200 bg-indigo-50/40 px-4 py-2.5 text-sm font-medium text-slate-900 placeholder-slate-400 focus:border-indigo-500 focus:bg-white focus:ring-4 focus:ring-indigo-100 outline-none transition-all"
                />
              </label>
            )}
          </div>

          <div className="mt-3 flex items-center justify-between text-xs">
            <button
              type="button"
              onClick={() => setRequires2fa((prev) => !prev)}
              className="inline-flex items-center gap-1 font-medium text-slate-500 hover:text-indigo-600"
            >
              <KeyRound className="h-3.5 w-3.5" />
              {requires2fa ? "Hide 2FA field" : "Have a 2FA code?"}
            </button>
            <Link
              to="/forgot-password"
              className="font-semibold text-indigo-600 hover:text-indigo-700"
            >
              Forgot password?
            </Link>
          </div>

          <button
            type="submit"
            disabled={loading}
            className="mt-6 w-full rounded-xl bg-gradient-to-r from-indigo-600 to-indigo-700 px-4 py-3 text-sm font-semibold text-white shadow-sm shadow-indigo-200 hover:from-indigo-700 hover:to-indigo-800 transition-all active:scale-[0.99] disabled:opacity-60"
          >
            {loading ? "Signing in..." : "Sign In"}
          </button>

          {setupStatus?.google_login_enabled && (
            <div className="mt-6">
              <GoogleSignInButton
                onSuccess={() =>
                  navigate((location.state as { from?: string } | null)?.from || "/dashboard", {
                    replace: true,
                  })
                }
              />
            </div>
          )}

          <p className="mt-6 text-center text-xs text-slate-400">
            Accounts are provisioned exclusively by the {companyName} Owner or Admin.
          </p>
        </form>
      </div>
    </div>
  );
}
