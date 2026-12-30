import React, { useState } from "react";
import { useNavigate } from "react-router-dom";
import { KeyRound } from "lucide-react";
import { toast } from "sonner";
import api from "../../lib/api";
import { clearSession, getCurrentUser, setSession, type User } from "../../lib/auth";

export default function ChangePasswordPage() {
  const navigate = useNavigate();
  const user = getCurrentUser();
  const mustChange = Boolean(user?.must_change_password);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (newPassword !== confirmPassword) {
      toast.error("New passwords do not match.");
      return;
    }
    setLoading(true);
    try {
      const { data } = await api.post<{
        detail: string;
        tokens: { access: string; refresh: string };
      }>("/auth/change-password/", {
        ...(currentPassword ? { current_password: currentPassword } : {}),
        new_password: newPassword,
      });

      const updatedUser: User | null = user ? { ...user, must_change_password: false } : null;
      setSession({
        access: data.tokens.access,
        refresh: data.tokens.refresh,
        user: updatedUser,
      });
      toast.success("Password updated successfully.");
      void navigate("/dashboard", { replace: true });
    } catch (err: unknown) {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      toast.error(detail ?? "Failed to update password");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#f4f7fb] px-4 py-12">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-md rounded-3xl border border-slate-200 bg-white p-8 shadow-sm"
      >
        <div className="mb-4 flex h-11 w-11 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-600">
          <KeyRound className="h-5 w-5" />
        </div>
        <h1 className="text-2xl font-bold text-slate-900">
          {mustChange ? "Set Your Permanent Password" : "Change Password"}
        </h1>
        <p className="mt-1.5 text-sm text-slate-500">
          {mustChange
            ? "Your administrator requires you to change your temporary password before continuing."
            : "Update your account password. All other active sessions will be revoked."}
        </p>

        <div className="mt-6 space-y-4">
          <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500">
            Current Password
            <input
              type="password"
              required={!mustChange}
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-slate-50/60 px-4 py-2.5 text-sm text-slate-900"
            />
          </label>
          <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500">
            New Password (min 8 chars, upper, lower, digit)
            <input
              type="password"
              required
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-slate-50/60 px-4 py-2.5 text-sm text-slate-900"
            />
          </label>
          <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500">
            Confirm New Password
            <input
              type="password"
              required
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-slate-50/60 px-4 py-2.5 text-sm text-slate-900"
            />
          </label>
        </div>

        <button
          type="submit"
          disabled={loading}
          className="mt-6 w-full rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-60"
        >
          {loading ? "Updating..." : "Update Password"}
        </button>

        <button
          type="button"
          onClick={() => {
            clearSession();
            void navigate("/login", { replace: true });
          }}
          className="mt-3 w-full rounded-xl border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50"
        >
          Sign Out
        </button>
      </form>
    </div>
  );
}
