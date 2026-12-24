import React, { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  BookOpenText,
  Bot,
  CheckCircle2,
  Download,
  ExternalLink,
  FileText,
  Filter,
  MessageSquarePlus,
  Navigation,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import Card from "../../components/Card";
import api from "../../lib/api";
import { getTenantCacheKey, queryKeys, withQueryBoundary } from "../../lib/queryClient";
import { useDebouncedValue } from "../../lib/useDebouncedValue";
import { useTenantWsEvent } from "../../lib/wsHub";
import type { BusinessActionProposal } from "../approvals/ApprovalsCenterPage";

export interface BusinessNoteItem {
  id: string;
  original_text: string;
  channel: "website" | "whatsapp";
  author_email: string;
  source_message_id: string | null;
  source_phone: string | null;
  interpretation_version: number;
  interpretation_status: "RECEIVED" | "INTERPRETING" | "NEEDS_CLARIFICATION" | "PROPOSAL_CREATED" | "FAILED";
  ai_intent: string | null;
  ai_confidence: number | null;
  ai_rationale: string | null;
  clarification_question: string | null;
  error_message: string | null;
  proposal_ids: string[];
  created_at: string;
  updated_at: string;
}

export interface AssistantReply {
  action: "display" | "download" | "download_pdf" | "navigate" | "message";
  content?: string;
  file_url?: string;
  url?: string;
  message?: string;
  bill_id?: string;
  bill_number?: string;
}

const UNIFIED_STARTER_PROMPTS = [
  "Create a new worker named ",
  "Create a pakka bill for ",
  "Update finished inventory ",
  "Download PDF for invoice ",
  "Show me revenue trends",
  "Export business trends",
];

function formatReplyText(reply: AssistantReply): string {
  if (reply.action !== "display" || !reply.content) {
    return reply.message || reply.content || "Completed.";
  }
  try {
    const parsed = JSON.parse(reply.content) as { type?: string; data?: unknown };
    const typeLabel = String(parsed.type || "analytics").replaceAll("_", " ");
    const data = parsed.data;
    if (Array.isArray(data)) {
      if (data.length === 0) return `No ${typeLabel} data found for the last 30 days.`;
      return `${typeLabel}: ${data
        .slice(0, 6)
        .map((row) =>
          Object.entries(row as Record<string, unknown>)
            .map(([k, v]) => `${k.replaceAll("_", " ")}: ${String(v)}`)
            .join(", ")
        )
        .join(" | ")}`;
    }
  } catch {
    // Plain text fallback below
  }
  return reply.content;
}

async function triggerAuthenticatedDownload(fileUrl: string, fallbackName: string) {
  try {
    const normalized = fileUrl.startsWith("/api/v1") ? fileUrl.slice("/api/v1".length) : fileUrl;
    if (normalized.startsWith("/media/")) {
      const originBase = import.meta.env.VITE_API_BASE_URL
        ? new URL(import.meta.env.VITE_API_BASE_URL).origin
        : "";
      const res = await fetch(`${originBase}${normalized}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = normalized.split("/").pop() || fallbackName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
      return;
    }

    const res = await api.get<Blob>(normalized, { responseType: "blob" });
    const blobUrl = window.URL.createObjectURL(res.data);
    const link = document.createElement("a");
    link.href = blobUrl;
    link.download = fallbackName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.URL.revokeObjectURL(blobUrl);
  } catch {
    toast.error("Failed to download file");
  }
}

function AiNotebookPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const tenantKey = getTenantCacheKey();
  const [noteText, setNoteText] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [followupAnswers, setFollowupAnswers] = useState<Record<string, string>>({});
  const [followupBusyId, setFollowupBusyId] = useState<string | null>(null);
  const [approvalBusyId, setApprovalBusyId] = useState<string | null>(null);
  const [latestReply, setLatestReply] = useState<AssistantReply | null>(null);

  const [channelFilter, setChannelFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebouncedValue(search, 250);
  const [flushedSearch, setFlushedSearch] = useState<string | null>(null);
  const effectiveSearch = (flushedSearch ?? debouncedSearch).trim();

  const notesQuery = useQuery({
    queryKey: queryKeys.notebook.list(tenantKey, {
      channel: channelFilter,
      status: statusFilter,
      search: effectiveSearch,
    }),
    queryFn: async () => {
      const params = new URLSearchParams();
      if (channelFilter) params.set("channel", channelFilter);
      if (statusFilter) params.set("status", statusFilter);
      if (effectiveSearch) params.set("search", effectiveSearch);
      const q = params.toString();
      const res = await api.get<BusinessNoteItem[]>(`/business-notes/${q ? `?${q}` : ""}`);
      return Array.isArray(res.data) ? res.data : [];
    },
  });

  const notes = useMemo(() => notesQuery.data ?? [], [notesQuery.data]);
  const hasLinkedProposals = useMemo(() => notes.some((n) => n.proposal_ids.length > 0), [notes]);

  const proposalsQuery = useQuery({
    queryKey: queryKeys.approvals.list(tenantKey, ""),
    enabled: hasLinkedProposals,
    retry: false,
    queryFn: async () => {
      const res = await api.get<{ items?: BusinessActionProposal[] }>("/business-actions/");
      return Array.isArray(res.data?.items) ? res.data.items : [];
    },
  });

  const proposalById = useMemo(() => {
    const map = new Map<string, BusinessActionProposal>();
    for (const p of proposalsQuery.data ?? []) {
      map.set(p.id, p);
    }
    return map;
  }, [proposalsQuery.data]);

  const loading = notesQuery.isLoading;
  const error = notesQuery.isError ? "Failed to load business notes" : null;

  useEffect(() => {
    if (notesQuery.isError) {
      toast.error("Failed to load business notes");
    }
  }, [notesQuery.isError]);

  async function refreshAll() {
    setFlushedSearch(search);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.notebook.all(tenantKey) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.approvals.all(tenantKey) }),
    ]);
  }

  useTenantWsEvent("whatsapp", (payload) => {
    if (payload.type === "notebook.note_processed" || payload.type === "whatsapp.proposal_updated") {
      void refreshAll();
    }
  });

  async function handleCreateNote(e: React.FormEvent) {
    e.preventDefault();
    if (!noteText.trim()) {
      toast.error("Write a command or business note before submitting");
      return;
    }

    setSubmitting(true);
    try {
      const res = await api.post<{
        note: BusinessNoteItem;
        proposal: BusinessActionProposal | null;
        assistant_reply?: AssistantReply | null;
      }>("/business-notes/", { text: noteText.trim() });

      setNoteText("");
      const reply = res.data?.assistant_reply ?? null;
      setLatestReply(reply);

      if (reply?.action === "download" && reply.file_url) {
        void triggerAuthenticatedDownload(reply.file_url, "insightloop-export.csv");
      } else if (reply?.action === "download_pdf" && reply.file_url) {
        void triggerAuthenticatedDownload(reply.file_url, `${reply.bill_number || "invoice"}.pdf`);
      }

      if (res.data?.note?.interpretation_status === "FAILED") {
        toast.info("Note saved safely; AI interpretation unavailable for retry");
      } else if (res.data?.note?.interpretation_status === "INTERPRETING") {
        toast.info("Note saved; AI interpretation running in background");
      } else if (res.data?.note?.interpretation_status === "NEEDS_CLARIFICATION") {
        toast.info("Please answer the AI clarification question below");
      } else if (reply && !res.data?.proposal) {
        toast.success(reply.message || "Assistant request completed");
      } else {
        toast.success("Note recorded and AI proposal queued for approval");
      }
      await refreshAll();
    } catch (err: unknown) {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      toast.error(detail ?? "Failed to submit business note");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleFollowupSubmit(e: React.FormEvent, noteId: string) {
    e.preventDefault();
    const answer = (followupAnswers[noteId] || "").trim();
    if (!answer) {
      toast.error("Enter your clarification answer first");
      return;
    }
    setFollowupBusyId(noteId);
    try {
      const res = await api.post<{
        note: BusinessNoteItem;
        proposal: BusinessActionProposal | null;
        assistant_reply?: AssistantReply | null;
      }>(`/business-notes/${noteId}/followup/`, { answer });

      setFollowupAnswers((prev) => ({ ...prev, [noteId]: "" }));
      if (res.data?.assistant_reply) {
        setLatestReply(res.data.assistant_reply);
        if (res.data.assistant_reply.action === "download_pdf" && res.data.assistant_reply.file_url) {
          void triggerAuthenticatedDownload(res.data.assistant_reply.file_url, "invoice.pdf");
        }
      }
      if (res.data?.proposal?.status === "PENDING_APPROVAL") {
        toast.success("Clarification applied — proposal ready for approval");
      } else if (res.data?.note?.interpretation_status === "NEEDS_CLARIFICATION") {
        toast.info("Additional details requested below");
      } else {
        toast.success("Follow-up processed");
      }
      await refreshAll();
    } catch (err: unknown) {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      toast.error(detail ?? "Failed to apply follow-up");
    } finally {
      setFollowupBusyId(null);
    }
  }

  async function handleInlineApprove(proposal: BusinessActionProposal) {
    setApprovalBusyId(proposal.id);
    try {
      await api.post(`/business-actions/${proposal.id}/approve/`, { version: proposal.version });
      toast.success("Approved and executed successfully");
      await Promise.all([
        refreshAll(),
        queryClient.invalidateQueries({ queryKey: queryKeys.bills.all(tenantKey) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.workers.all(tenantKey) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.inventory.all(tenantKey) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.dashboard.all(tenantKey) }),
      ]);
    } catch (err: unknown) {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      toast.error(detail ?? "Execution failed");
      await refreshAll();
    } finally {
      setApprovalBusyId(null);
    }
  }

  async function handleInlineReject(proposal: BusinessActionProposal) {
    setApprovalBusyId(proposal.id);
    try {
      await api.post(`/business-actions/${proposal.id}/reject/`, { version: proposal.version, reason: "Rejected from AI Workspace" });
      toast.success("Proposal rejected");
      await refreshAll();
    } catch (err: unknown) {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      toast.error(detail ?? "Reject failed");
    } finally {
      setApprovalBusyId(null);
    }
  }

  async function handleRetry(noteId: string) {
    setRetryingId(noteId);
    try {
      await api.post(`/business-notes/${noteId}/retry/`);
      toast.success("Note re-interpreted");
      await refreshAll();
    } catch {
      toast.error("Retry interpretation failed");
    } finally {
      setRetryingId(null);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900">AI Business Notebook &amp; Assistant</h1>
          <p className="text-sm text-slate-500">
            Execute any ERP task, query analytics, download bills, or record notes in plain language. The agent asks before acting on incomplete inputs and requires approval before any database change.
          </p>
        </div>
        <Link
          to="/approvals"
          className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
        >
          <CheckCircle2 className="h-3.5 w-3.5" />
          Open Approvals Center
        </Link>
      </div>

      {/* Unified Command & Business Note Composer */}
      <Card className="p-5">
        <form onSubmit={handleCreateNote} className="space-y-3">
          <div className="flex items-center gap-2 text-sm font-bold text-slate-900">
            <Sparkles className="h-4 w-4 text-indigo-600" />
            <span>Ask AI Assistant or Record Business Note</span>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {UNIFIED_STARTER_PROMPTS.map((chip) => (
              <button
                key={chip}
                type="button"
                onClick={() => setNoteText(chip)}
                className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700"
              >
                {chip.trim()}
              </button>
            ))}
          </div>

          <textarea
            rows={3}
            value={noteText}
            onChange={(e) => setNoteText(e.target.value)}
            placeholder="e.g. Amount 5000 received from Client Acme has directly been transferred to Worker Ramesh's account, or 'Create worker Suresh', 'Download PDF for INV-001'..."
            className="w-full rounded-2xl border border-slate-200 p-3 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none"
          />
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-slate-500">
              Original entries remain immutable. Mutations stage human-verified proposals; analytics &amp; exports run immediately.
            </p>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" />
              {submitting ? "Interpreting..." : "Save & Propose"}
            </button>
          </div>
        </form>
      </Card>

      {/* Instant Assistant Read / Export / PDF / Navigation Output */}
      {latestReply && (
        <Card className="border-indigo-200 bg-indigo-50/50 p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1 text-sm text-slate-800">
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-indigo-800">
                <Bot className="h-4 w-4" />
                Assistant Response
              </div>
              <p className="font-medium">{formatReplyText(latestReply)}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {(latestReply.action === "download" || latestReply.action === "download_pdf") && latestReply.file_url && (
                <button
                  type="button"
                  onClick={() =>
                    void triggerAuthenticatedDownload(
                      latestReply.file_url!,
                      latestReply.action === "download_pdf"
                        ? `${latestReply.bill_number || "invoice"}.pdf`
                        : "insightloop-export.csv"
                    )
                  }
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
                >
                  <Download className="h-3.5 w-3.5" />
                  {latestReply.action === "download_pdf" ? "Download PDF" : "Download CSV"}
                </button>
              )}
              {latestReply.action === "navigate" && latestReply.url && (
                <button
                  type="button"
                  onClick={() => void navigate(latestReply.url!)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
                >
                  <Navigation className="h-3.5 w-3.5" />
                  Open {latestReply.url}
                </button>
              )}
            </div>
          </div>
        </Card>
      )}

      {/* Filters */}
      <Card className="p-4">
        <div className="flex flex-wrap items-center gap-3">
          <Filter className="h-4 w-4 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => {
              setFlushedSearch(null);
              setSearch(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") void refreshAll();
            }}
            placeholder="Search notes & commands..."
            className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs text-slate-900"
          />
          <select
            aria-label="Channel filter"
            value={channelFilter}
            onChange={(e) => setChannelFilter(e.target.value)}
            className="rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-700"
          >
            <option value="">All channels</option>
            <option value="website">Website</option>
            <option value="whatsapp">WhatsApp</option>
          </select>
          <select
            aria-label="Status filter"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-700"
          >
            <option value="">All statuses</option>
            <option value="INTERPRETING">INTERPRETING</option>
            <option value="PROPOSAL_CREATED">PROPOSAL_CREATED</option>
            <option value="NEEDS_CLARIFICATION">NEEDS_CLARIFICATION</option>
            <option value="FAILED">FAILED</option>
          </select>
          <button
            type="button"
            onClick={() => void refreshAll()}
            className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            Apply
          </button>
        </div>
      </Card>

      {error && (
        <div className="flex items-center gap-2 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {loading ? (
        <div className="py-12 text-center text-sm text-slate-400">Loading AI Business Notebook...</div>
      ) : notes.length === 0 ? (
        <Card className="p-10 text-center">
          <BookOpenText className="mx-auto h-10 w-10 text-slate-300" />
          <p className="mt-3 text-sm font-semibold text-slate-800">No business notes recorded yet</p>
          <p className="mt-1 text-xs text-slate-500">
            Enter a command or note above to run analytics, download bills, or stage human-approved operations.
          </p>
        </Card>
      ) : (
        <div className="space-y-4">
          {notes.map((n) => {
            const linkedProposals = n.proposal_ids
              .map((pid) => proposalById.get(pid))
              .filter((p): p is BusinessActionProposal => Boolean(p));
            const activeProposal =
              linkedProposals.find((p) => p.status !== "SUPERSEDED") ??
              linkedProposals[linkedProposals.length - 1] ??
              null;
            const followupTurns = activeProposal?.operations?.[0]
              ? ((activeProposal.operations[0] as unknown as {
                  followup_history?: { role: "user" | "assistant"; text: string }[];
                }).followup_history ?? [])
              : [];

            return (
              <Card key={n.id} className="p-5">
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  {/* Original Note (Immutable) */}
                  <div className="rounded-2xl bg-slate-50 p-4">
                    <div className="flex items-center justify-between text-xs text-slate-500">
                      <span className="font-bold uppercase tracking-wider text-slate-700">
                        Original Input ({n.channel})
                      </span>
                      <span>{new Date(n.created_at).toLocaleString()}</span>
                    </div>
                    <p className="mt-2 whitespace-pre-wrap text-sm font-medium text-slate-900">
                      {n.original_text}
                    </p>
                    <p className="mt-2 text-[11px] text-slate-500">Author: {n.author_email}</p>

                    {followupTurns.length > 0 && (
                      <div className="mt-3 space-y-1.5 border-t border-slate-200 pt-2.5">
                        <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                          Follow-up History
                        </p>
                        {followupTurns.map((turn, idx) => (
                          <div
                            key={idx}
                            className={`rounded-lg px-2.5 py-1.5 text-xs ${
                              turn.role === "user"
                                ? "bg-indigo-50 text-indigo-900"
                                : "bg-white text-slate-700 border border-slate-200"
                            }`}
                          >
                            <strong>{turn.role === "user" ? "You:" : "Agent:"}</strong> {turn.text}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* AI Interpretation & Human-in-the-loop Actions */}
                  <div className="rounded-2xl border border-indigo-100 bg-indigo-50/40 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-bold text-indigo-900">
                        <Bot className="h-3.5 w-3.5" />
                        AI Agent Plan (v{n.interpretation_version})
                      </span>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                          n.interpretation_status === "FAILED"
                            ? "bg-rose-100 text-rose-800"
                            : n.interpretation_status === "NEEDS_CLARIFICATION"
                            ? "bg-amber-100 text-amber-800"
                            : n.interpretation_status === "INTERPRETING" || n.interpretation_status === "RECEIVED"
                            ? "bg-indigo-100 text-indigo-800"
                            : "bg-emerald-100 text-emerald-800"
                        }`}
                      >
                        {activeProposal?.status || n.interpretation_status}
                      </span>
                    </div>

                    {n.ai_intent && (
                      <p className="mt-2 text-xs text-indigo-900">
                        Intent: <strong>{n.ai_intent}</strong>
                        {n.ai_confidence !== null ? ` (${Math.round(n.ai_confidence * 100)}%)` : ""}
                      </p>
                    )}

                    {n.ai_rationale && (
                      <p className="mt-1 text-xs text-slate-700">{n.ai_rationale}</p>
                    )}

                    {/* Clarification prompt & inline reply */}
                    {(n.clarification_question || activeProposal?.status === "NEEDS_CLARIFICATION") && (
                      <div className="mt-3 space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                        <p>
                          <strong>Clarification needed:</strong>{" "}
                          {activeProposal?.clarification_question ||
                            n.clarification_question ||
                            "Please supply the missing details."}
                        </p>
                        {activeProposal?.missing_fields?.length ? (
                          <p className="text-[11px] text-amber-800">
                            Missing: {activeProposal.missing_fields.join(", ")}
                          </p>
                        ) : null}
                        <form
                          onSubmit={(e) => void handleFollowupSubmit(e, n.id)}
                          className="flex flex-wrap gap-2 pt-1"
                        >
                          <input
                            type="text"
                            value={followupAnswers[n.id] || ""}
                            onChange={(e) =>
                              setFollowupAnswers((prev) => ({ ...prev, [n.id]: e.target.value }))
                            }
                            placeholder="Reply with the requested details..."
                            className="flex-1 min-w-[180px] rounded-xl border border-amber-300 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
                          />
                          <button
                            type="submit"
                            disabled={followupBusyId === n.id}
                            className="inline-flex items-center gap-1 rounded-xl bg-amber-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-800 disabled:opacity-50"
                          >
                            <MessageSquarePlus className="h-3.5 w-3.5" />
                            {followupBusyId === n.id ? "Updating..." : "Send Reply"}
                          </button>
                        </form>
                      </div>
                    )}

                    {/* Operations summary preview when activeProposal is loaded */}
                    {activeProposal && activeProposal.operations.length > 0 && (
                      <div className="mt-2 space-y-1.5">
                        {activeProposal.operations.map((op) => (
                          <div
                            key={op.action_id}
                            className="rounded-xl border border-indigo-100 bg-white/80 px-3 py-2 text-xs text-slate-700"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-bold text-slate-900">{op.action_code}</span>
                              {op.amount !== undefined && (
                                <span className="font-semibold text-indigo-700">
                                  ₹{Number(op.amount).toLocaleString("en-IN")}
                                </span>
                              )}
                            </div>
                            {op.before_summary && (
                              <p className="mt-0.5 text-[11px] text-slate-500">{op.before_summary}</p>
                            )}
                          </div>
                        ))}
                        {activeProposal.warnings.map((w, idx) => (
                          <p key={idx} className="text-[11px] font-medium text-amber-800">
                            Warning: {w}
                          </p>
                        ))}
                      </div>
                    )}

                    {/* Inline Executed Record Quick Links */}
                    {activeProposal?.status === "EXECUTED" &&
                      activeProposal.executed_record_ids.length > 0 && (
                        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-2.5 text-xs text-emerald-900">
                          <span className="font-semibold">Executed cleanly.</span>
                          {activeProposal.executed_record_ids
                            .filter((r) => r.type === "bill" || r.type === "bill_payment")
                            .map((r) => (
                              <React.Fragment key={`${r.action_id}-${r.record_id}`}>
                                <Link
                                  to={`/bills/order/${r.record_id}`}
                                  className="inline-flex items-center gap-1 rounded-lg bg-white px-2.5 py-1 text-[11px] font-semibold text-emerald-800 border border-emerald-200 hover:bg-emerald-100"
                                >
                                  <ExternalLink className="h-3 w-3" />
                                  Open Order
                                </Link>
                                <button
                                  type="button"
                                  onClick={() =>
                                    void triggerAuthenticatedDownload(
                                      `/bills/${r.record_id}/pdf`,
                                      `invoice-${r.record_id}.pdf`
                                    )
                                  }
                                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-700 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-800"
                                >
                                  <FileText className="h-3 w-3" />
                                  Download PDF
                                </button>
                              </React.Fragment>
                            ))}
                        </div>
                      )}

                    {n.error_message && (
                      <div className="mt-2 rounded-xl bg-rose-50 p-2 text-xs text-rose-800">
                        {n.error_message}
                      </div>
                    )}

                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      {activeProposal?.status === "PENDING_APPROVAL" && (
                        <>
                          <button
                            type="button"
                            disabled={approvalBusyId === activeProposal.id}
                            onClick={() => void handleInlineApprove(activeProposal)}
                            className="inline-flex items-center gap-1 rounded-xl bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                          >
                            <ShieldCheck className="h-3.5 w-3.5" />
                            {approvalBusyId === activeProposal.id ? "Executing..." : "Approve & Execute"}
                          </button>
                          <button
                            type="button"
                            disabled={approvalBusyId === activeProposal.id}
                            onClick={() => void handleInlineReject(activeProposal)}
                            className="inline-flex items-center gap-1 rounded-xl border border-rose-200 bg-white px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                          >
                            <XCircle className="h-3.5 w-3.5" />
                            Reject
                          </button>
                        </>
                      )}

                      {n.proposal_ids.length > 0 && (
                        <Link
                          to="/approvals"
                          className="rounded-xl bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
                        >
                          Review Proposal ({n.proposal_ids.length})
                        </Link>
                      )}
                      {n.interpretation_status === "FAILED" && (
                        <button
                          type="button"
                          disabled={retryingId === n.id}
                          onClick={() => void handleRetry(n.id)}
                          className="inline-flex items-center gap-1 rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                        >
                          <RefreshCw className="h-3 w-3" />
                          {retryingId === n.id ? "Retrying..." : "Retry Interpretation"}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}

const WrappedAiNotebookPage = withQueryBoundary(AiNotebookPage);
export default WrappedAiNotebookPage;
