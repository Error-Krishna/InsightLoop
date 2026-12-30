import { useEffect, useState } from "react";
import {
  ArrowRight,
  Bot,
  BriefcaseBusiness,
  Building2,
  ChartColumnBig,
  ClipboardCheck,
  Lock,
  ReceiptIndianRupee,
  ShieldCheck,
  Warehouse,
} from "lucide-react";
import { Link } from "react-router-dom";
import api from "../../lib/api";
import { isAuthenticated } from "../../lib/auth";

const capabilities = [
  {
    icon: ReceiptIndianRupee,
    title: "Orders, Kacha & Pakka GST Billing",
    description: "Manage customer orders, partial shipments, GST invoices, and payment tracking.",
  },
  {
    icon: Warehouse,
    title: "Raw, WIP & Finished Inventory",
    description: "Track jute raw stock, warehouse balances, stock movements, and reorder alerts.",
  },
  {
    icon: BriefcaseBusiness,
    title: "Production & Workforce",
    description: "Assign materials, record production batches, wastage, wages, and worker payroll.",
  },
  {
    icon: ChartColumnBig,
    title: "Double-Entry Ledger & Reports",
    description: "Automated accounting journals, receivables, payables, and permission-scoped exports.",
  },
  {
    icon: Bot,
    title: "AI Notebook & WhatsApp Ops",
    description: "WhatsApp Cloud API customer threads, admin assistant, and AI operational drafts.",
  },
  {
    icon: ClipboardCheck,
    title: "Approvals & Audit Trail",
    description: "Configurable approval policies, immutable audit history, and granular staff RBAC.",
  },
];

export default function LandingPage() {
  const authed = isAuthenticated();
  const [initialized, setInitialized] = useState<boolean | null>(null);
  const [companyName, setCompanyName] = useState("Shiv Shambhu Jute");

  useEffect(() => {
    let cancelled = false;
    api
      .get<{ initialized: boolean; company_name?: string }>("/auth/setup/status/")
      .then(({ data }) => {
        if (!cancelled) {
          setInitialized(data.initialized);
          if (data.company_name) setCompanyName(data.company_name);
        }
      })
      .catch(() => {
        if (!cancelled) setInitialized(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="min-h-screen bg-[#f4f7fb] text-slate-900 font-sans">
      <header className="sticky top-0 z-50 border-b border-slate-100 bg-white/85 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-tr from-[#4F6BF5] to-indigo-500 text-white shadow-sm">
              <Building2 className="h-5 w-5" />
            </div>
            <div>
              <span className="block text-lg font-bold tracking-tight text-slate-900">{companyName}</span>
              <span className="block text-[10px] font-semibold uppercase tracking-widest text-slate-400">
                Private Business Management System
              </span>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <span className="hidden sm:inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-700">
              <Lock className="h-3 w-3" />
              Internal Access Only
            </span>
            {initialized === false ? (
              <Link
                to="/setup"
                className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-indigo-700"
              >
                Initial Setup
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            ) : (
              <Link
                to={authed ? "/dashboard" : "/login"}
                className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-indigo-700"
              >
                {authed ? "Open Workspace" : "Staff Sign In"}
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-6 py-16">
        <div className="rounded-3xl border border-slate-200/70 bg-white p-8 shadow-sm sm:p-12">
          <div className="inline-flex items-center gap-2 rounded-full border border-indigo-100 bg-indigo-50 px-3.5 py-1 text-xs font-semibold text-indigo-700">
            <ShieldCheck className="h-3.5 w-3.5" />
            Private Single-Company ERP · {companyName}
          </div>

          <h1 className="mt-6 max-w-3xl text-3xl font-extrabold tracking-tight text-slate-900 sm:text-5xl">
            {companyName} Operations, Accounting & Workforce Portal
          </h1>
          <p className="mt-4 max-w-2xl text-base text-slate-600 leading-relaxed">
            Centralized private workspace for billing, GST invoicing, inventory, production batches, payroll, double-entry ledger, and WhatsApp operations. Access is restricted to authorized {companyName} personnel.
          </p>

          <div className="mt-8 flex flex-wrap items-center gap-4">
            {initialized === false ? (
              <Link
                to="/setup"
                className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-indigo-600 to-indigo-700 px-6 py-3 text-sm font-semibold text-white shadow-md shadow-indigo-200 hover:from-indigo-700 hover:to-indigo-800"
              >
                Initialize Owner Workspace
                <ArrowRight className="h-4 w-4" />
              </Link>
            ) : (
              <Link
                to={authed ? "/dashboard" : "/login"}
                className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-indigo-600 to-indigo-700 px-6 py-3 text-sm font-semibold text-white shadow-md shadow-indigo-200 hover:from-indigo-700 hover:to-indigo-800"
              >
                {authed ? "Enter Workspace" : "Sign In to Workspace"}
                <ArrowRight className="h-4 w-4" />
              </Link>
            )}
            <Link
              to="/forgot-password"
              className="inline-flex items-center rounded-xl border border-slate-200 bg-white px-5 py-3 text-sm font-semibold text-slate-700 hover:bg-slate-50"
            >
              Account Recovery
            </Link>
          </div>
        </div>

        <section className="mt-12 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {capabilities.map(({ icon: Icon, title, description }) => (
            <div
              key={title}
              className="rounded-2xl border border-slate-200/70 bg-white p-6 shadow-2xs"
            >
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
                <Icon className="h-5 w-5" />
              </div>
              <h2 className="mt-4 text-base font-bold text-slate-900">{title}</h2>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-500">{description}</p>
            </div>
          ))}
        </section>
      </main>

      <footer className="border-t border-slate-200/60 bg-white/70 py-6">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-6 text-xs text-slate-500">
          <span>{companyName} — Private Business Management System</span>
          <span>Powered by InsightLoop Core</span>
        </div>
      </footer>
    </div>
  );
}
