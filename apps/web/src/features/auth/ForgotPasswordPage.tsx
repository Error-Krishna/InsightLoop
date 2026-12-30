import React, { useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import api from "../../lib/api";

export default function ForgotPasswordPage() {
  const [identifier, setIdentifier] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    try {
      await api.post("/auth/forgot-password/", { identifier });
      setSubmitted(true);
      toast.success("Recovery request processed.");
    } catch {
      toast.error("Unable to process recovery request.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#f4f7fb] px-4 py-12">
      <div className="w-full max-w-md rounded-3xl border border-slate-200 bg-white p-8 shadow-sm">
        <h1 className="text-2xl font-bold text-slate-900">Account Recovery</h1>
        <p className="mt-1.5 text-sm text-slate-500">
          Enter your email or username. If SMTP email is configured, a recovery link will be sent; otherwise ask the Owner to generate a reset token from Staff Management.
        </p>

        {submitted ? (
          <div className="mt-6 rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800">
            If an active account matches <strong>{identifier}</strong>, recovery instructions have been processed.
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-6 space-y-4">
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500">
              Email or Username
              <input
                type="text"
                required
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                placeholder="name@company.com or username"
                className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-slate-50/60 px-4 py-2.5 text-sm text-slate-900"
              />
            </label>
            <button
              type="submit"
              disabled={loading}
              className="w-full rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-60"
            >
              {loading ? "Processing..." : "Request Password Reset"}
            </button>
          </form>
        )}

        <div className="mt-6 flex items-center justify-between text-xs">
          <Link to="/login" className="font-semibold text-indigo-600 hover:text-indigo-700">
            Back to Sign In
          </Link>
          <Link to="/reset-password" className="font-medium text-slate-500 hover:text-indigo-600">
            Have a reset token?
          </Link>
        </div>
      </div>
    </div>
  );
}
