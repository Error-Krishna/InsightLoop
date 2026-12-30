import React, { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  CheckCircle2,
  ClipboardCheck,
  Edit3,
  History,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import Card from "../../components/Card";
import api from "../../lib/api";
import { getCurrentUser } from "../../lib/auth";
import { getTenantCacheKey, queryKeys, withQueryBoundary } from "../../lib/queryClient";
import { useTenantWsEvent } from "../../lib/wsHub";

export interface ProposalOp {
  action_id: string;
  action_code: string;
  classification: string;
  bill_type?: "kacha" | "pakka";
  buyer_name?: string;
  buyer_phone?: string;
  buyer_address?: string;
  products?: { name: string; quantity: number; unit: string; rate: number }[];
  bill_id?: string | null;
  bill_number?: string | null;
  worker_id?: string | null;
  worker_name?: string | null;
  pay_record_id?: string | null;
  amount?: number;
  date?: string;
  account_name?: string;
  destination_account?: string;
  expense_category?: "transportation" | "misc" | "other" | null;
  notes?: string | null;
  before_summary?: string | null;
  after_summary?: string | null;
}

interface BillOption {
  id: string;
  invoice_number?: string;
  buyer?: { name?: string };
  grand_total?: number;
  balance_due?: number;
}

interface WorkerOption {
  id: string;
  name: string;
  skill?: string;
}

export interface BusinessActionProposal {
  id: string;
  version: number;
  status: string;
  source_type: string;
  source_id: string;
  source_channel: string;
  actor_label: string;
  original_text: string;
  intent: string;
  confidence: number;
  missing_fields: string[];
  clarification_question: string | null;
  rationale: string;
  warnings: string[];
  operations: ProposalOp[];
  executed_record_ids: { action_id: string; type: string; record_id: string }[];
  journal_group_id: string | null;
  failure_reason: string | null;
  rejection_reason: string | null;
  created_at: string;
}

interface ProposalsListResponse {
  counts: Record<string, number>;
  items: BusinessActionProposal[];
}

interface AuditLogEntry {
  id: string;
  event_type: string;
  actor_email: string;
  actor_role: string;
  timestamp: string;
}

const FILTER_TABS = [
  { key: "", label: "All" },
  { key: "NEEDS_CLARIFICATION", label: "Needs Clarification" },
  { key: "PENDING_APPROVAL", label: "Pending Approval" },
  { key: "EXECUTING", label: "Executing" },
  { key: "EXECUTED", label: "Executed" },
  { key: "EXECUTION_FAILED", label: "Failed" },
  { key: "REJECTED", label: "Rejected" },
];

interface ApprovalRuleItem {
  id: string;
  action_type: string;
  label: string;
  description: string;
  enabled: boolean;
  threshold_amount: number | null;
  required_permission: string;
  approver_role_slugs: string[];
}

function ApprovalsCenterPage() {
  const queryClient = useQueryClient();
  const tenantKey = getTenantCacheKey();
  const currentUser = getCurrentUser();
  const isOwner = Boolean(
    currentUser?.is_owner || currentUser?.role === "owner" || currentUser?.roles?.includes("owner")
  );
  const [statusFilter, setStatusFilter] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [showRules, setShowRules] = useState(false);

  const [editingProposal, setEditingProposal] = useState<BusinessActionProposal | null>(null);
  const [auditLogs, setAuditLogs] = useState<{ proposalId: string; logs: AuditLogEntry[] } | null>(null);
  const [rejectReason, setRejectReason] = useState<Record<string, string>>({});
  const wsFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const proposalsQuery = useQuery({
    queryKey: queryKeys.approvals.list(tenantKey, statusFilter),
    queryFn: async () => {
      const q = statusFilter ? `?status=${encodeURIComponent(statusFilter)}` : "";
      const res = await api.get<ProposalsListResponse>(`/business-actions/${q}`);
      return {
        counts: res.data?.counts ?? {},
        items: Array.isArray(res.data?.items) ? res.data.items : [],
      };
    },
  });

  const rulesQuery = useQuery({
    queryKey: [...queryKeys.approvals.all(tenantKey), "rules"],
    enabled: showRules,
    queryFn: async () => {
      const { data } = await api.get<ApprovalRuleItem[]>("/business-actions/rules/");
      return Array.isArray(data) ? data : [];
    },
  });

  async function toggleApprovalRule(rule: ApprovalRuleItem, patch: Partial<ApprovalRuleItem>) {
    try {
      await api.put(`/business-actions/rules/${encodeURIComponent(rule.action_type)}/`, {
        action_type: rule.action_type,
        label: rule.label,
        description: rule.description,
        enabled: patch.enabled ?? rule.enabled,
        threshold_amount:
          patch.threshold_amount !== undefined ? patch.threshold_amount : rule.threshold_amount,
        required_permission: rule.required_permission,
        approver_role_slugs: patch.approver_role_slugs ?? rule.approver_role_slugs,
      });
      toast.success(`Approval rule "${rule.label}" updated`);
      void queryClient.invalidateQueries({ queryKey: [...queryKeys.approvals.all(tenantKey), "rules"] });
    } catch {
      toast.error("Failed to update approval rule");
    }
  }

  const billsOptionsQuery = useQuery({
    queryKey: queryKeys.bills.list(tenantKey, "all"),
    enabled: Boolean(editingProposal),
    retry: false,
    queryFn: async () => {
      const res = await api.get<BillOption[]>("/bills/");
      return Array.isArray(res.data) ? res.data : [];
    },
  });

  const workersOptionsQuery = useQuery({
    queryKey: queryKeys.workers.list(tenantKey),
    enabled: Boolean(editingProposal),
    retry: false,
    queryFn: async () => {
      const res = await api.get<WorkerOption[]>("/workers/");
      return Array.isArray(res.data) ? res.data : [];
    },
  });

  const data: ProposalsListResponse = proposalsQuery.data ?? { counts: {}, items: [] };
  const loading = proposalsQuery.isLoading;
  const error = proposalsQuery.isError ? "Failed to load approval proposals" : null;
  const billOptions = billsOptionsQuery.data ?? [];
  const workerOptions = workersOptionsQuery.data ?? [];

  useEffect(() => {
    if (proposalsQuery.isError) {
      toast.error("Failed to load approval proposals");
    }
  }, [proposalsQuery.isError]);

  async function loadProposals() {
    await queryClient.invalidateQueries({ queryKey: queryKeys.approvals.all(tenantKey) });
  }

  useTenantWsEvent("whatsapp", (payload) => {
    const type = payload.type || "";
    if (type && type !== "whatsapp.proposal_updated" && type !== "whatsapp.message_received") {
      return;
    }
    if (wsFlushTimerRef.current) clearTimeout(wsFlushTimerRef.current);
    wsFlushTimerRef.current = setTimeout(() => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.approvals.all(tenantKey) });
    }, 150);
  });

  useEffect(() => {
    return () => {
      if (wsFlushTimerRef.current) clearTimeout(wsFlushTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!editingProposal && !auditLogs) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setEditingProposal(null);
        setAuditLogs(null);
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [editingProposal, auditLogs]);

  function updateEditingOperation(idx: number, patch: Partial<ProposalOp>) {
    setEditingProposal((prev) => {
      if (!prev) return prev;
      const operations = prev.operations.map((item, i) => (i === idx ? { ...item, ...patch } : item));
      return { ...prev, operations };
    });
  }

  function updateEditingProduct(
    idx: number,
    pIdx: number,
    patch: Partial<NonNullable<ProposalOp["products"]>[number]>
  ) {
    setEditingProposal((prev) => {
      if (!prev) return prev;
      const operations = prev.operations.map((item, i) => {
        if (i !== idx || !item.products) return item;
        const products = item.products.map((prod, j) => (j === pIdx ? { ...prod, ...patch } : prod));
        return { ...item, products };
      });
      return { ...prev, operations };
    });
  }

  async function handleApprove(p: BusinessActionProposal) {
    if (busyId) return;
    setBusyId(p.id);
    try {
      await api.post(`/business-actions/${p.id}/approve/`, { version: p.version });
      toast.success("Proposal approved and executed");
      await loadProposals();
      void queryClient.invalidateQueries({ queryKey: queryKeys.bills.all(tenantKey) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.workers.all(tenantKey) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.inventory.all(tenantKey) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard.all(tenantKey) });
    } catch (err: unknown) {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      toast.error(detail ?? "Approval execution failed");
      await loadProposals();
    } finally {
      setBusyId(null);
    }
  }

  async function handleReject(p: BusinessActionProposal) {
    if (busyId) return;
    setBusyId(p.id);
    try {
      await api.post(`/business-actions/${p.id}/reject/`, {
        version: p.version,
        reason: rejectReason[p.id] || "Declined by owner",
      });
      toast.success("Proposal rejected");
      await loadProposals();
    } catch (err: unknown) {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      toast.error(detail ?? "Rejection failed");
    } finally {
      setBusyId(null);
    }
  }

  function openEditModal(p: BusinessActionProposal) {
    setEditingProposal({
      ...p,
      operations: p.operations.map((op) => ({
        ...op,
        products: op.products ? op.products.map((prod) => ({ ...prod })) : undefined,
      })),
    });
  }

  async function handleSaveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editingProposal) return;
    setBusyId(editingProposal.id);
    try {
      await api.patch(`/business-actions/${editingProposal.id}/`, {
        version: editingProposal.version,
        operations: editingProposal.operations.map((op) => ({
          ...op,
          bill_id: op.bill_id || undefined,
          worker_id: op.worker_id || undefined,
          pay_record_id: op.pay_record_id || undefined,
          expense_category: op.expense_category || undefined,
          notes: op.notes ?? undefined,
          date: op.date ?? undefined,
          account_name: op.account_name ?? undefined,
          destination_account: op.destination_account ?? undefined,
        })),
      });
      toast.success("Proposal updated and revalidated");
      setEditingProposal(null);
      await loadProposals();
    } catch (err: unknown) {
      const dataErr = (err as { response?: { data?: { detail?: string; errors?: { message?: string; path?: string[] }[] } } })?.response?.data;
      const firstErr = dataErr?.errors?.[0];
      const msg = firstErr?.message
        ? `${firstErr.path?.join(".") || "Field"}: ${firstErr.message}`
        : dataErr?.detail;
      toast.error(msg ?? "Failed to update proposal");
    } finally {
      setBusyId(null);
    }
  }

  async function openAudit(proposalId: string) {
    try {
      const res = await api.get<AuditLogEntry[]>(`/business-actions/${proposalId}/audit/`);
      setAuditLogs({ proposalId, logs: Array.isArray(res.data) ? res.data : [] });
    } catch {
      toast.error("Failed to load audit log");
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900">Approvals Center</h1>
          <p className="text-sm text-slate-500">
            Explicit owner confirmation is required before AI-proposed orders, customer receipts, or worker payments commit to records or the financial ledger.
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs font-semibold text-emerald-700">
          <ShieldCheck className="h-4 w-4" />
          <span>Versioned CAS + Double-Entry Ledger</span>
        </div>
      </div>

      {/* Filter Tabs with Server Counts */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-2">
          {FILTER_TABS.map((t) => {
            const count = t.key
              ? data.counts[t.key] || 0
              : Object.values(data.counts).reduce((a, b) => a + b, 0);
            return (
              <button
                key={t.key || "ALL"}
                type="button"
                onClick={() => setStatusFilter(t.key)}
                className={`rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
                  statusFilter === t.key
                    ? "bg-slate-900 text-white"
                    : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                }`}
              >
                {t.label} ({count})
              </button>
            );
          })}
        </div>
        {isOwner && (
          <button
            type="button"
            onClick={() => setShowRules((prev) => !prev)}
            className="rounded-xl border border-indigo-200 bg-indigo-50 px-3.5 py-2 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
          >
            {showRules ? "Hide Approval Rules" : "Configure Approval Rules"}
          </button>
        )}
      </div>

      {showRules && isOwner && (
        <Card className="p-5 space-y-3">
          <div>
            <h2 className="text-sm font-bold text-slate-900">Configurable Approval Policies</h2>
            <p className="text-xs text-slate-500">
              Rules apply uniformly across direct REST actions, AI Notebook, and WhatsApp Assistant.
            </p>
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            {(rulesQuery.data ?? []).map((rule) => (
              <div
                key={rule.action_type}
                className="flex flex-col justify-between gap-3 rounded-2xl border border-slate-200 p-4"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-xs font-bold text-slate-900">{rule.label}</p>
                    <p className="mt-0.5 text-[11px] text-slate-500">{rule.description}</p>
                  </div>
                  <input
                    type="checkbox"
                    checked={rule.enabled}
                    onChange={(e) => void toggleApprovalRule(rule, { enabled: e.target.checked })}
                    className="h-4 w-4 accent-indigo-600"
                  />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600">
                  <span>Approvers: {rule.approver_role_slugs.join(", ")}</span>
                  {rule.threshold_amount !== null && (
                    <span>Threshold: ₹{Number(rule.threshold_amount).toLocaleString("en-IN")}</span>
                  )}
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      {error && (
        <div className="flex items-center gap-2 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {loading ? (
        <div className="py-12 text-center text-sm text-slate-400">Loading approval proposals...</div>
      ) : data.items.length === 0 ? (
        <Card className="p-10 text-center">
          <ClipboardCheck className="mx-auto h-10 w-10 text-slate-300" />
          <p className="mt-3 text-sm font-semibold text-slate-800">No proposals in this view</p>
          <p className="mt-1 text-xs text-slate-500">
            Interpretations from the AI Business Notebook appear here for approval. Automated WhatsApp order drafts are currently in development.
          </p>
        </Card>
      ) : (
        <div className="space-y-4">
          {data.items.map((p) => (
            <Card key={p.id} className="p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-bold text-slate-900">{p.intent}</span>
                    <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold text-slate-700">
                      v{p.version} · {p.source_channel}
                    </span>
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                        p.status === "EXECUTED"
                          ? "bg-emerald-100 text-emerald-800"
                          : p.status === "NEEDS_CLARIFICATION"
                          ? "bg-amber-100 text-amber-800"
                          : p.status === "REJECTED" || p.status === "EXECUTION_FAILED"
                          ? "bg-rose-100 text-rose-800"
                          : "bg-indigo-100 text-indigo-800"
                      }`}
                    >
                      {p.status}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-slate-500">
                    From {p.actor_label} · {new Date(p.created_at).toLocaleString()} · Confidence:{" "}
                    {Math.round((p.confidence || 0) * 100)}%
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void openAudit(p.id)}
                    className="inline-flex items-center gap-1 rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    <History className="h-3.5 w-3.5" />
                    Audit
                  </button>
                  {(p.status === "NEEDS_CLARIFICATION" ||
                    p.status === "PENDING_APPROVAL" ||
                    p.status === "EXECUTION_FAILED") && (
                    <button
                      type="button"
                      onClick={() => openEditModal(p)}
                      className="inline-flex items-center gap-1 rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                      Edit Fields
                    </button>
                  )}
                </div>
              </div>

              <div className="rounded-xl bg-slate-50 p-3 text-xs text-slate-800">
                <span className="font-semibold text-slate-600">Original input: </span>
                {p.original_text}
              </div>

              {(p.clarification_question || p.missing_fields.length > 0 || p.warnings.length > 0) && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 space-y-1">
                  {p.clarification_question && (
                    <p>
                      <strong>Clarification required:</strong> {p.clarification_question}
                    </p>
                  )}
                  {p.missing_fields.length > 0 && (
                    <p>
                      <strong>Missing / invalid fields:</strong> {p.missing_fields.join(", ")}
                    </p>
                  )}
                  {p.warnings.map((w, wIdx) => (
                    <p key={wIdx} className="text-amber-800">
                      <strong>Warning:</strong> {w}
                    </p>
                  ))}
                </div>
              )}

              {p.failure_reason && (
                <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800">
                  <strong>Execution failure:</strong> {p.failure_reason}
                </div>
              )}

              {/* Operations Breakdown */}
              <div className="space-y-2">
                {p.operations.map((op) => (
                  <div key={op.action_id} className="rounded-xl border border-slate-200 p-3 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-bold text-slate-900">{op.action_code}</span>
                      <span className="rounded bg-indigo-50 px-2 py-0.5 font-semibold text-indigo-800">
                        {op.classification}
                      </span>
                    </div>
                    {op.amount !== undefined && (
                      <p className="mt-1 text-slate-700">
                        Amount: <strong>₹{Number(op.amount).toLocaleString("en-IN")}</strong> · Account:{" "}
                        {op.account_name || "Cash / Bank"}
                      </p>
                    )}
                    {op.products && op.products.length > 0 && (
                      <p className="mt-1 text-slate-700">
                        Items:{" "}
                        {op.products
                          .map((line) => `${line.name} × ${line.quantity} ${line.unit} @ ₹${line.rate}`)
                          .join(", ")}
                      </p>
                    )}
                    {(op.before_summary || op.after_summary) && (
                      <p className="mt-1 text-slate-600">
                        {op.before_summary} {op.after_summary ? `→ ${op.after_summary}` : ""}
                      </p>
                    )}
                  </div>
                ))}
              </div>

              {/* Executed record references */}
              {p.executed_record_ids.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 text-xs text-emerald-800">
                  <CheckCircle2 className="h-4 w-4" />
                  <span>Executed records:</span>
                  {p.executed_record_ids.map((r) =>
                    r.type === "bill" || r.type === "bill_payment" ? (
                      <Link
                        key={r.action_id}
                        to={`/bills/order/${r.record_id}`}
                        className="rounded bg-emerald-50 px-2 py-0.5 font-semibold underline"
                      >
                        {r.type}: {r.record_id}
                      </Link>
                    ) : (
                      <span key={r.action_id} className="rounded bg-emerald-50 px-2 py-0.5 font-semibold">
                        {r.type}: {r.record_id}
                      </span>
                    )
                  )}
                </div>
              )}

              {/* Actions */}
              {(p.status === "PENDING_APPROVAL" || p.status === "NEEDS_CLARIFICATION") && (
                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3">
                  <input
                    type="text"
                    value={rejectReason[p.id] || ""}
                    onChange={(e) => setRejectReason((prev) => ({ ...prev, [p.id]: e.target.value }))}
                    placeholder="Optional rejection reason..."
                    className="min-w-[200px] flex-1 rounded-xl border border-slate-200 px-3 py-1.5 text-xs text-slate-900"
                  />
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={busyId === p.id}
                      onClick={() => void handleReject(p)}
                      className="inline-flex items-center gap-1 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                    >
                      <XCircle className="h-3.5 w-3.5" />
                      Reject
                    </button>
                    {p.status === "NEEDS_CLARIFICATION" && (
                      <span className="text-[11px] font-medium text-amber-700">
                        Complete missing fields via Edit Fields first
                      </span>
                    )}
                    <button
                      type="button"
                      disabled={busyId === p.id || p.status !== "PENDING_APPROVAL"}
                      onClick={() => void handleApprove(p)}
                      className="inline-flex items-center gap-1 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      {busyId === p.id ? "Executing..." : "Approve & Execute"}
                    </button>
                  </div>
                </div>
              )}
            </Card>
          ))}
        </div>
      )}

      {/* Edit Modal */}
      {editingProposal && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div className="w-full max-w-lg rounded-2xl bg-white p-5 shadow-xl space-y-4">
            <h2 className="text-base font-bold text-slate-900">
              Edit & Revalidate Proposal (v{editingProposal.version})
            </h2>
            {(editingProposal.missing_fields.length > 0 || editingProposal.warnings.length > 0) && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-900 space-y-1">
                {editingProposal.missing_fields.length > 0 && (
                  <p>
                    <strong>Missing / invalid fields:</strong> {editingProposal.missing_fields.join(", ")}
                  </p>
                )}
                {editingProposal.warnings.map((w, wIdx) => (
                  <p key={wIdx}>{w}</p>
                ))}
              </div>
            )}
            <form onSubmit={handleSaveEdit} className="space-y-3 max-h-[65vh] overflow-y-auto pr-1">
              {editingProposal.operations.map((op, idx) => (
                <div key={op.action_id} className="rounded-xl border border-slate-200 p-3 space-y-2 text-xs">
                  <div className="font-bold text-slate-800">{op.action_code}</div>
                  {op.amount !== undefined && (
                    <div>
                      <label htmlFor={`op-amount-${op.action_id}`} className="block font-semibold text-slate-600">Amount</label>
                      <input
                        id={`op-amount-${op.action_id}`}
                        type="number"
                        step="0.01"
                        value={op.amount}
                        onChange={(e) => updateEditingOperation(idx, { amount: Number(e.target.value) })}
                        className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-1.5"
                      />
                    </div>
                  )}
                  {(op.action_code === "RECORD_CUSTOMER_RECEIPT" ||
                    op.action_code === "RECORD_WORKER_PAYMENT") && (
                    <div>
                      <label htmlFor={`op-class-${op.action_id}`} className="block font-semibold text-slate-600">Classification</label>
                      <select
                        id={`op-class-${op.action_id}`}
                        value={op.classification}
                        onChange={(e) => updateEditingOperation(idx, { classification: e.target.value })}
                        className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5"
                      >
                        {op.action_code === "RECORD_CUSTOMER_RECEIPT" ? (
                          <>
                            {op.classification !== "INVOICE_RECEIPT" &&
                              op.classification !== "CUSTOMER_ADVANCE" && (
                                <option value={op.classification} disabled>
                                  Invalid ({op.classification}) — choose receipt type
                                </option>
                              )}
                            <option value="INVOICE_RECEIPT">INVOICE_RECEIPT</option>
                            <option value="CUSTOMER_ADVANCE">CUSTOMER_ADVANCE</option>
                          </>
                        ) : (
                          <>
                            {op.classification !== "WORKER_WAGE_EXPENSE" &&
                              op.classification !== "WORKER_ADVANCE" &&
                              op.classification !== "WORKER_SETTLEMENT" && (
                                <option value={op.classification} disabled>
                                  Invalid ({op.classification}) — choose worker payment type
                                </option>
                              )}
                            <option value="WORKER_WAGE_EXPENSE">WORKER_WAGE_EXPENSE</option>
                            <option value="WORKER_ADVANCE">WORKER_ADVANCE</option>
                            <option value="WORKER_SETTLEMENT">WORKER_SETTLEMENT</option>
                          </>
                        )}
                      </select>
                      {op.action_code === "RECORD_WORKER_PAYMENT" &&
                        op.classification === "WORKER_SETTLEMENT" &&
                        !op.pay_record_id && (
                          <p className="mt-1 text-[11px] text-amber-700">
                            WORKER_SETTLEMENT requires a Pay Record ID; choose WORKER_WAGE_EXPENSE or WORKER_ADVANCE if paying directly without an existing pay record.
                          </p>
                        )}
                    </div>
                  )}
                  {(op.action_code === "CREATE_ORDER_DRAFT" || op.action_code === "CONFIRM_ORDER") && (
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label htmlFor={`op-buyer-name-${op.action_id}`} className="block font-semibold text-slate-600">Customer Name</label>
                        <input
                          id={`op-buyer-name-${op.action_id}`}
                          type="text"
                          value={op.buyer_name ?? ""}
                          onChange={(e) => updateEditingOperation(idx, { buyer_name: e.target.value })}
                          className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-1.5"
                        />
                      </div>
                      <div>
                        <label htmlFor={`op-buyer-phone-${op.action_id}`} className="block font-semibold text-slate-600">Customer Phone</label>
                        <input
                          id={`op-buyer-phone-${op.action_id}`}
                          type="text"
                          value={op.buyer_phone ?? ""}
                          onChange={(e) => updateEditingOperation(idx, { buyer_phone: e.target.value })}
                          className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-1.5"
                        />
                      </div>
                    </div>
                  )}
                  {((op.action_code === "RECORD_CUSTOMER_RECEIPT" && op.classification === "INVOICE_RECEIPT") ||
                    op.action_code === "RECORD_EXPENSE") && (
                    <div>
                      <label htmlFor={`op-bill-${op.action_id}`} className="block font-semibold text-slate-600">
                        Linked Bill / Invoice {op.bill_number ? `(Hint: ${op.bill_number})` : ""}
                      </label>
                      {billOptions.length > 0 ? (
                        <select
                          id={`op-bill-${op.action_id}`}
                          value={op.bill_id ?? ""}
                          onChange={(e) => updateEditingOperation(idx, { bill_id: e.target.value || null })}
                          className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5"
                        >
                          <option value="">Select bill or switch to CUSTOMER_ADVANCE...</option>
                          {billOptions.map((b) => (
                            <option key={b.id} value={b.id}>
                              {b.invoice_number || b.id} — {b.buyer?.name || "Customer"} (Due: ₹{Number(b.balance_due ?? b.grand_total ?? 0).toLocaleString("en-IN")})
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          id={`op-bill-${op.action_id}`}
                          type="text"
                          value={op.bill_id ?? ""}
                          placeholder="Paste Bill ID (or switch classification to CUSTOMER_ADVANCE)"
                          onChange={(e) => updateEditingOperation(idx, { bill_id: e.target.value || null })}
                          className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-1.5"
                        />
                      )}
                    </div>
                  )}
                  {op.action_code === "RECORD_WORKER_PAYMENT" && (
                    <div>
                      <label htmlFor={`op-worker-${op.action_id}`} className="block font-semibold text-slate-600">
                        Worker {op.worker_name ? `(Hint: "${op.worker_name}")` : ""}
                      </label>
                      {workerOptions.length > 0 ? (
                        <select
                          id={`op-worker-${op.action_id}`}
                          value={op.worker_id ?? ""}
                          onChange={(e) => updateEditingOperation(idx, { worker_id: e.target.value || null })}
                          className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5"
                        >
                          <option value="">Select worker...</option>
                          {workerOptions.map((w) => (
                            <option key={w.id} value={w.id}>
                              {w.name}{w.skill ? ` (${w.skill})` : ""}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          id={`op-worker-${op.action_id}`}
                          type="text"
                          value={op.worker_id ?? ""}
                          placeholder="Paste Worker ID"
                          onChange={(e) => updateEditingOperation(idx, { worker_id: e.target.value || null })}
                          className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-1.5"
                        />
                      )}
                    </div>
                  )}
                  <div>
                    <label htmlFor={`op-account-${op.action_id}`} className="block font-semibold text-slate-600">Account Name</label>
                    <input
                      id={`op-account-${op.action_id}`}
                      type="text"
                      value={op.account_name ?? ""}
                      onChange={(e) => updateEditingOperation(idx, { account_name: e.target.value })}
                      className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-1.5"
                    />
                  </div>
                  <div>
                    <label htmlFor={`op-notes-${op.action_id}`} className="block font-semibold text-slate-600">Notes</label>
                    <input
                      id={`op-notes-${op.action_id}`}
                      type="text"
                      value={op.notes ?? ""}
                      onChange={(e) => updateEditingOperation(idx, { notes: e.target.value })}
                      className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-1.5"
                    />
                  </div>
                  {op.products?.map((prod, pIdx) => (
                      <div key={`${prod.name}-${pIdx}`} className="grid grid-cols-2 gap-2">
                        <div>
                          <label htmlFor={`op-rate-${op.action_id}-${pIdx}`} className="block font-semibold text-slate-600">Rate ({prod.name})</label>
                          <input
                            id={`op-rate-${op.action_id}-${pIdx}`}
                            type="number"
                            step="0.01"
                            value={prod.rate}
                            onChange={(e) => updateEditingProduct(idx, pIdx, { rate: Number(e.target.value) })}
                            className="mt-1 w-full rounded-lg border border-slate-200 px-2 py-1"
                          />
                        </div>
                        <div>
                          <label htmlFor={`op-qty-${op.action_id}-${pIdx}`} className="block font-semibold text-slate-600">Quantity</label>
                          <input
                            id={`op-qty-${op.action_id}-${pIdx}`}
                            type="number"
                            value={prod.quantity}
                            onChange={(e) => updateEditingProduct(idx, pIdx, { quantity: Number(e.target.value) })}
                            className="mt-1 w-full rounded-lg border border-slate-200 px-2 py-1"
                          />
                        </div>
                      </div>
                    ))}
                </div>
              ))}
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingProposal(null)}
                  className="rounded-xl border border-slate-200 px-3.5 py-2 text-xs font-semibold text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busyId === editingProposal.id}
                  className="rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white"
                >
                  Save & Revalidate
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Audit Modal */}
      {auditLogs && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div className="w-full max-w-lg rounded-2xl bg-white p-5 shadow-xl space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-slate-900">Proposal Audit Trail</h2>
              <button
                type="button"
                onClick={() => setAuditLogs(null)}
                className="text-xs font-semibold text-slate-500 hover:text-slate-800"
              >
                Close
              </button>
            </div>
            <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 text-xs">
              {auditLogs.logs.map((l) => (
                <div key={l.id} className="py-2 flex items-center justify-between">
                  <div>
                    <span className="font-bold text-slate-900">{l.event_type}</span>
                    <span className="ml-2 text-slate-500">
                      by {l.actor_email} ({l.actor_role})
                    </span>
                  </div>
                  <span className="text-slate-400">{new Date(l.timestamp).toLocaleString()}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const WrappedApprovalsCenterPage = withQueryBoundary(ApprovalsCenterPage);
export default WrappedApprovalsCenterPage;
