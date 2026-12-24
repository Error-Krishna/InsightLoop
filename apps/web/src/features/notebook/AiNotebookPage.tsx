import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  BookOpenText,
  Bot,
  CheckCircle2,
  Filter,
  RefreshCw,
  Send,
  Sparkles,
} from "lucide-react";
import { toast } from "sonner";
import Card from "../../components/Card";
import api from "../../lib/api";
import { getTenantCacheKey, queryKeys, withQueryBoundary } from "../../lib/queryClient";
import { useDebouncedValue } from "../../lib/useDebouncedValue";
import { useTenantWsEvent } from "../../lib/wsHub";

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

function AiNotebookPage() {
  const queryClient = useQueryClient();
  const tenantKey = getTenantCacheKey();
  const [noteText, setNoteText] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [retryingId, setRetryingId] = useState<string | null>(null);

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

  const notes = notesQuery.data ?? [];
  const loading = notesQuery.isLoading;
  const error = notesQuery.isError ? "Failed to load business notes" : null;

  useEffect(() => {
    if (notesQuery.isError) {
      toast.error("Failed to load business notes");
    }
  }, [notesQuery.isError]);

  async function loadNotes() {
    setFlushedSearch(search);
    await queryClient.invalidateQueries({ queryKey: queryKeys.notebook.all(tenantKey) });
  }

  useTenantWsEvent("whatsapp", (payload) => {
    if (payload.type === "notebook.note_processed") {
      void queryClient.invalidateQueries({ queryKey: queryKeys.notebook.all(tenantKey) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.approvals.all(tenantKey) });
    }
  });

  async function handleCreateNote(e: React.FormEvent) {
    e.preventDefault();
    if (!noteText.trim()) {
      toast.error("Write a business note before submitting");
      return;
    }

    setSubmitting(true);
    try {
      const res = await api.post<{ note: BusinessNoteItem; proposal: { id: string; status: string } | null }>(
        "/business-notes/",
        { text: noteText.trim() }
      );
      setNoteText("");
      if (res.data?.note?.interpretation_status === "FAILED") {
        toast.info("Note saved safely; AI interpretation unavailable for retry");
      } else if (res.data?.note?.interpretation_status === "INTERPRETING") {
        toast.info("Note saved; AI interpretation running in background");
      } else {
        toast.success("Note recorded and AI proposal queued for approval");
      }
      await loadNotes();
    } catch (err: unknown) {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      toast.error(detail ?? "Failed to submit business note");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRetry(noteId: string) {
    setRetryingId(noteId);
    try {
      await api.post(`/business-notes/${noteId}/retry/`);
      toast.success("Note re-interpreted");
      await loadNotes();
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
          <h1 className="text-xl font-bold tracking-tight text-slate-900">AI Business Notebook</h1>
          <p className="text-sm text-slate-500">
            Capture plain-language business notes. Original notes remain immutable and require owner approval before any database mutation.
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

      {/* Natural Language Note Composer */}
      <Card className="p-5">
        <form onSubmit={handleCreateNote} className="space-y-3">
          <div className="flex items-center gap-2 text-sm font-bold text-slate-900">
            <Sparkles className="h-4 w-4 text-indigo-600" />
            <span>New Immutable Business Note</span>
          </div>
          <textarea
            rows={3}
            value={noteText}
            onChange={(e) => setNoteText(e.target.value)}
            placeholder="e.g. Amount 5000 received from Client Acme has directly been transferred to Worker Ramesh's account."
            className="w-full rounded-2xl border border-slate-200 p-3 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none"
          />
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-slate-500">
              Record operational notes for AI proposal interpretation. (WhatsApp <code>/note</code> ingestion is currently in development.)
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
              if (e.key === "Enter") void loadNotes();
            }}
            placeholder="Search notes..."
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
            onClick={() => void loadNotes()}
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
            Enter a note above to generate structured financial or operational proposals for review.
          </p>
        </Card>
      ) : (
        <div className="space-y-4">
          {notes.map((n) => (
            <Card key={n.id} className="p-5">
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {/* Original Note (Immutable) */}
                <div className="rounded-2xl bg-slate-50 p-4">
                  <div className="flex items-center justify-between text-xs text-slate-500">
                    <span className="font-bold uppercase tracking-wider text-slate-700">
                      Original Note ({n.channel})
                    </span>
                    <span>{new Date(n.created_at).toLocaleString()}</span>
                  </div>
                  <p className="mt-2 whitespace-pre-wrap text-sm font-medium text-slate-900">
                    {n.original_text}
                  </p>
                  <p className="mt-2 text-[11px] text-slate-500">Author: {n.author_email}</p>
                </div>

                {/* AI Interpretation */}
                <div className="rounded-2xl border border-indigo-100 bg-indigo-50/40 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-bold text-indigo-900">
                      <Bot className="h-3.5 w-3.5" />
                      AI Interpretation (v{n.interpretation_version})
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
                      {n.interpretation_status}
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

                  {n.clarification_question && (
                    <div className="mt-2 rounded-xl bg-amber-50 p-2 text-xs text-amber-900">
                      <strong>Clarification needed:</strong> {n.clarification_question}
                    </div>
                  )}

                  {n.error_message && (
                    <div className="mt-2 rounded-xl bg-rose-50 p-2 text-xs text-rose-800">
                      {n.error_message}
                    </div>
                  )}

                  <div className="mt-3 flex flex-wrap items-center gap-2">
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
          ))}
        </div>
      )}
    </div>
  );
}

const WrappedAiNotebookPage = withQueryBoundary(AiNotebookPage);
export default WrappedAiNotebookPage;
