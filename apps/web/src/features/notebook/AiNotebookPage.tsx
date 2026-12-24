import React, { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  Bot,
  CheckCircle2,
  Download,
  ExternalLink,
  FileText,
  Filter,
  Loader2,
  MessageSquare,
  MessageSquarePlus,
  Navigation,
  PanelLeft,
  PanelLeftClose,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  User,
  X,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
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

interface StarterPrompt {
  title: string;
  subtitle: string;
  prompt: string;
}

const STARTER_PROMPTS: StarterPrompt[] = [
  {
    title: "Create a worker",
    subtitle: "Add staff with role, phone & wage",
    prompt: "Create a new worker named ",
  },
  {
    title: "Create a pakka bill",
    subtitle: "Draft GST invoice with line items",
    prompt: "Create a pakka bill for ",
  },
  {
    title: "Update inventory stock",
    subtitle: "Adjust quantities, rates or raw stock",
    prompt: "Update finished inventory ",
  },
  {
    title: "Download invoice PDF",
    subtitle: "Fetch & download any bill PDF",
    prompt: "Download PDF for invoice ",
  },
  {
    title: "Show me revenue trends",
    subtitle: "Instant summary of recent performance",
    prompt: "Show me revenue trends",
  },
  {
    title: "Export business trends",
    subtitle: "Download structured CSV report",
    prompt: "Export business trends",
  },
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

function getConversationTitle(text: string): string {
  const singleLine = text.replace(/\s+/g, " ").trim();
  if (singleLine.length <= 46) return singleLine || "Untitled chat";
  return `${singleLine.slice(0, 43)}...`;
}

function getDateBucket(isoDate: string): "Today" | "Yesterday" | "Previous 7 Days" | "Older" {
  const created = new Date(isoDate);
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfCreated = new Date(created.getFullYear(), created.getMonth(), created.getDate()).getTime();
  const diffDays = Math.floor((startOfToday - startOfCreated) / (1000 * 60 * 60 * 24));
  if (diffDays <= 0) return "Today";
  if (diffDays === 1) return "Yesterday";
  if (diffDays <= 7) return "Previous 7 Days";
  return "Older";
}

function getStatusBadgeInfo(
  note: BusinessNoteItem,
  proposal: BusinessActionProposal | null
): { label: string; dotClass: string; pillClass: string } {
  const effectiveStatus = proposal?.status || note.interpretation_status;
  switch (effectiveStatus) {
    case "NEEDS_CLARIFICATION":
      return {
        label: "Needs reply",
        dotClass: "bg-amber-500",
        pillClass: "bg-amber-100 text-amber-800",
      };
    case "PENDING_APPROVAL":
      return {
        label: "Pending approval",
        dotClass: "bg-indigo-600",
        pillClass: "bg-indigo-100 text-indigo-800",
      };
    case "EXECUTED":
      return {
        label: "Executed",
        dotClass: "bg-emerald-500",
        pillClass: "bg-emerald-100 text-emerald-800",
      };
    case "PROPOSAL_CREATED":
      return {
        label: "Completed",
        dotClass: "bg-emerald-500",
        pillClass: "bg-emerald-100 text-emerald-800",
      };
    case "FAILED":
    case "EXECUTION_FAILED":
      return {
        label: "Failed",
        dotClass: "bg-rose-500",
        pillClass: "bg-rose-100 text-rose-800",
      };
    case "REJECTED":
      return {
        label: "Rejected",
        dotClass: "bg-slate-400",
        pillClass: "bg-slate-200 text-slate-700",
      };
    case "INTERPRETING":
    case "RECEIVED":
    case "EXECUTING":
    default:
      return {
        label: "Processing",
        dotClass: "bg-indigo-400 animate-pulse",
        pillClass: "bg-indigo-50 text-indigo-700",
      };
  }
}

function AiNotebookPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const tenantKey = getTenantCacheKey();

  const [composerText, setComposerText] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [pendingOptimisticText, setPendingOptimisticText] = useState<string | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [approvalBusyId, setApprovalBusyId] = useState<string | null>(null);

  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(null);
  const [forceFollowupMode, setForceFollowupMode] = useState(false);
  const [repliesByNoteId, setRepliesByNoteId] = useState<Record<string, AssistantReply>>({});

  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState(true);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [filtersVisible, setFiltersVisible] = useState(false);
  const [channelFilter, setChannelFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebouncedValue(search, 250);
  const [flushedSearch, setFlushedSearch] = useState<string | null>(null);
  const effectiveSearch = (flushedSearch ?? debouncedSearch).trim();

  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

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

  const noteProposalMap = useMemo(() => {
    const map = new Map<string, BusinessActionProposal | null>();
    for (const n of notes) {
      const linked = n.proposal_ids
        .map((pid) => proposalById.get(pid))
        .filter((p): p is BusinessActionProposal => Boolean(p));
      const active =
        linked.find((p) => p.status !== "SUPERSEDED") ??
        linked[linked.length - 1] ??
        null;
      map.set(n.id, active);
    }
    return map;
  }, [notes, proposalById]);

  const groupedNotes = useMemo(() => {
    const buckets: Record<"Today" | "Yesterday" | "Previous 7 Days" | "Older", BusinessNoteItem[]> = {
      Today: [],
      Yesterday: [],
      "Previous 7 Days": [],
      Older: [],
    };
    for (const n of notes) {
      buckets[getDateBucket(n.created_at)].push(n);
    }
    return (["Today", "Yesterday", "Previous 7 Days", "Older"] as const)
      .map((label) => ({ label, items: buckets[label] }))
      .filter((group) => group.items.length > 0);
  }, [notes]);

  const selectedNote = useMemo(
    () => notes.find((n) => n.id === selectedNoteId) ?? null,
    [notes, selectedNoteId]
  );

  const selectedProposal = selectedNote ? (noteProposalMap.get(selectedNote.id) ?? null) : null;

  const selectedFollowupTurns = useMemo(() => {
    const op = selectedProposal?.operations?.[0] as
      | { followup_history?: { role: "user" | "assistant"; text: string }[] }
      | undefined;
    return Array.isArray(op?.followup_history) ? op.followup_history : [];
  }, [selectedProposal]);

  const awaitingClarification = Boolean(
    selectedNote &&
      (selectedNote.interpretation_status === "NEEDS_CLARIFICATION" ||
        selectedProposal?.status === "NEEDS_CLARIFICATION")
  );

  const canFollowupPending = Boolean(
    selectedNote &&
      selectedProposal &&
      (selectedProposal.status === "PENDING_APPROVAL" || selectedProposal.status === "DRAFT")
  );

  const isReplyingInActiveThread = Boolean(
    selectedNote && (awaitingClarification || (forceFollowupMode && canFollowupPending))
  );

  const pendingApprovalsCount = useMemo(() => {
    let count = 0;
    for (const prop of proposalById.values()) {
      if (prop.status === "PENDING_APPROVAL" || prop.status === "NEEDS_CLARIFICATION") {
        count += 1;
      }
    }
    return count;
  }, [proposalById]);

  const loading = notesQuery.isLoading;
  const error = notesQuery.isError ? "Failed to load business notes" : null;

  useEffect(() => {
    if (notesQuery.isError) {
      toast.error("Failed to load business notes");
    }
  }, [notesQuery.isError]);

  useEffect(() => {
    if (typeof messagesEndRef.current?.scrollIntoView === "function") {
      messagesEndRef.current.scrollIntoView({ behavior: "smooth" });
    }
  }, [selectedNote?.id, selectedFollowupTurns.length, pendingOptimisticText, submitting]);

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

  function handleStartNewChat() {
    setSelectedNoteId(null);
    setForceFollowupMode(false);
    setMobileSidebarOpen(false);
    setPendingOptimisticText(null);
    composerRef.current?.focus();
  }

  function handleSelectConversation(noteId: string) {
    setSelectedNoteId(noteId);
    setForceFollowupMode(false);
    setMobileSidebarOpen(false);
    setPendingOptimisticText(null);
  }

  function handlePickStarterPrompt(promptText: string) {
    setSelectedNoteId(null);
    setForceFollowupMode(false);
    setComposerText(promptText);
    composerRef.current?.focus();
  }

  async function handleComposerSubmit(e?: React.FormEvent) {
    e?.preventDefault();
    const trimmed = composerText.trim();
    if (!trimmed) {
      toast.error("Write a message or command before sending");
      return;
    }

    setSubmitting(true);
    setComposerText("");
    setPendingOptimisticText(trimmed);

    try {
      if (isReplyingInActiveThread && selectedNote) {
        const res = await api.post<{
          note: BusinessNoteItem;
          proposal: BusinessActionProposal | null;
          assistant_reply?: AssistantReply | null;
        }>(`/business-notes/${selectedNote.id}/followup/`, { answer: trimmed });

        const reply = res.data?.assistant_reply ?? null;
        if (reply) {
          setRepliesByNoteId((prev) => ({ ...prev, [selectedNote.id]: reply }));
          if (reply.action === "download" && reply.file_url) {
            void triggerAuthenticatedDownload(reply.file_url, "insightloop-export.csv");
          } else if (reply.action === "download_pdf" && reply.file_url) {
            void triggerAuthenticatedDownload(reply.file_url, `${reply.bill_number || "invoice"}.pdf`);
          }
        }

        setForceFollowupMode(false);

        if (res.data?.proposal?.status === "PENDING_APPROVAL") {
          toast.success("Clarification applied — proposal ready for approval");
        } else if (res.data?.note?.interpretation_status === "NEEDS_CLARIFICATION") {
          toast.info("Additional details requested in chat");
        } else {
          toast.success("Follow-up processed");
        }
        await refreshAll();
        return;
      }

      const res = await api.post<{
        note: BusinessNoteItem;
        proposal: BusinessActionProposal | null;
        assistant_reply?: AssistantReply | null;
      }>("/business-notes/", { text: trimmed });

      const createdNote = res.data?.note;
      const reply = res.data?.assistant_reply ?? null;

      if (createdNote?.id) {
        setSelectedNoteId(createdNote.id);
        setForceFollowupMode(false);
        if (reply) {
          setRepliesByNoteId((prev) => ({ ...prev, [createdNote.id]: reply }));
        }
      }

      if (reply?.action === "download" && reply.file_url) {
        void triggerAuthenticatedDownload(reply.file_url, "insightloop-export.csv");
      } else if (reply?.action === "download_pdf" && reply.file_url) {
        void triggerAuthenticatedDownload(reply.file_url, `${reply.bill_number || "invoice"}.pdf`);
      }

      if (createdNote?.interpretation_status === "FAILED") {
        toast.info("Message saved; AI interpretation unavailable for retry");
      } else if (createdNote?.interpretation_status === "INTERPRETING") {
        toast.info("Message saved; AI interpretation running in background");
      } else if (createdNote?.interpretation_status === "NEEDS_CLARIFICATION") {
        toast.info("Please reply to the assistant's clarification question");
      } else if (reply && !res.data?.proposal) {
        toast.success(reply.message || "Assistant request completed");
      } else {
        toast.success("Action proposal prepared in chat");
      }
      await refreshAll();
    } catch (err: unknown) {
      setComposerText(trimmed);
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      toast.error(detail ?? "Failed to send message");
    } finally {
      setPendingOptimisticText(null);
      setSubmitting(false);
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
      await api.post(`/business-actions/${proposal.id}/reject/`, {
        version: proposal.version,
        reason: "Rejected from AI Chat",
      });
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

  const activeReply = selectedNote ? (repliesByNoteId[selectedNote.id] ?? null) : null;
  const activeStatusBadge = selectedNote ? getStatusBadgeInfo(selectedNote, selectedProposal) : null;

  const sidebarBody = (
    <div className="flex h-full flex-col">
      {/* Sidebar Top: New Chat */}
      <div className="flex items-center gap-2 border-b border-slate-200/80 p-3">
        <button
          type="button"
          onClick={handleStartNewChat}
          className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-slate-900 px-3 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-slate-800"
        >
          <MessageSquarePlus className="h-3.5 w-3.5" />
          New Chat
        </button>
        <button
          type="button"
          onClick={() => setFiltersVisible((v) => !v)}
          aria-label="Toggle history filters"
          className={`rounded-xl border p-2 text-xs transition ${
            filtersVisible || channelFilter || statusFilter
              ? "border-indigo-300 bg-indigo-50 text-indigo-700"
              : "border-slate-200 bg-white text-slate-500 hover:bg-slate-100"
          }`}
        >
          <Filter className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Search & Filters */}
      <div className="space-y-2 border-b border-slate-200/60 p-3">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-400" />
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
            placeholder="Search conversations..."
            className="w-full rounded-xl border border-slate-200 bg-white py-1.5 pl-8 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none"
          />
        </div>

        {(filtersVisible || channelFilter || statusFilter) && (
          <div className="grid grid-cols-2 gap-1.5 pt-1">
            <select
              aria-label="Channel filter"
              value={channelFilter}
              onChange={(e) => setChannelFilter(e.target.value)}
              className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-700"
            >
              <option value="">All channels</option>
              <option value="website">Website</option>
              <option value="whatsapp">WhatsApp</option>
            </select>
            <select
              aria-label="Status filter"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-700"
            >
              <option value="">All statuses</option>
              <option value="NEEDS_CLARIFICATION">Needs reply</option>
              <option value="PROPOSAL_CREATED">Ready / Done</option>
              <option value="INTERPRETING">Processing</option>
              <option value="FAILED">Failed</option>
            </select>
          </div>
        )}
      </div>

      {/* Saved Conversations History */}
      <div className="flex-1 overflow-y-auto px-2 py-2" aria-label="Conversation history">
        {loading ? (
          <div className="flex items-center justify-center gap-2 py-10 text-xs text-slate-400">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            <span>Loading history...</span>
          </div>
        ) : notes.length === 0 ? (
          <div className="px-3 py-8 text-center">
            <MessageSquare className="mx-auto h-7 w-7 text-slate-300" />
            <p className="mt-2 text-xs font-medium text-slate-500">No saved conversations</p>
          </div>
        ) : (
          <div className="space-y-4">
            {groupedNotes.map((group) => (
              <div key={group.label}>
                <p className="px-2 pb-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  {group.label}
                </p>
                <div className="space-y-0.5">
                  {group.items.map((n) => {
                    const prop = noteProposalMap.get(n.id) ?? null;
                    const badge = getStatusBadgeInfo(n, prop);
                    const isSelected = n.id === selectedNoteId;
                    return (
                      <button
                        key={n.id}
                        type="button"
                        onClick={() => handleSelectConversation(n.id)}
                        className={`group flex w-full flex-col gap-1 rounded-xl px-2.5 py-2 text-left transition ${
                          isSelected
                            ? "bg-white text-slate-900 shadow-xs ring-1 ring-slate-200"
                            : "text-slate-700 hover:bg-white/80"
                        }`}
                      >
                        <div className="flex items-center gap-2">
                          <span className={`h-2 w-2 shrink-0 rounded-full ${badge.dotClass}`} />
                          <span className="truncate text-xs font-medium">
                            {getConversationTitle(n.original_text)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between pl-4 text-[10px] text-slate-400">
                          <span className="truncate">
                            {n.channel === "whatsapp" ? "WhatsApp" : badge.label}
                          </span>
                          <span>
                            {new Date(n.created_at).toLocaleTimeString([], {
                              hour: "2-digit",
                              minute: "2-digit",
                            })}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Sidebar Footer */}
      <div className="border-t border-slate-200/80 p-3">
        <Link
          to="/approvals"
          className="flex items-center justify-between rounded-xl border border-indigo-200/80 bg-indigo-50/70 px-3 py-2 text-xs font-semibold text-indigo-800 transition hover:bg-indigo-100/70"
        >
          <span className="inline-flex items-center gap-1.5">
            <CheckCircle2 className="h-3.5 w-3.5" />
            Approvals Center
          </span>
          {pendingApprovalsCount > 0 && (
            <span className="rounded-full bg-indigo-600 px-1.5 py-0.5 text-[10px] font-bold text-white">
              {pendingApprovalsCount}
            </span>
          )}
        </Link>
      </div>
    </div>
  );

  return (
    <div className="relative flex h-[calc(100vh-8.5rem)] min-h-[540px] overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-xs">
      {/* Desktop Conversation Sidebar */}
      {desktopSidebarOpen && (
        <aside className="hidden w-72 shrink-0 border-r border-slate-200/80 bg-slate-50/80 md:block">
          {sidebarBody}
        </aside>
      )}

      {/* Mobile Drawer Sidebar */}
      {mobileSidebarOpen && (
        <div className="fixed inset-0 z-50 flex md:hidden">
          <button
            type="button"
            aria-label="Close conversation history"
            className="absolute inset-0 bg-slate-900/40 backdrop-blur-xs"
            onClick={() => setMobileSidebarOpen(false)}
          />
          <aside className="relative z-10 flex h-full w-72 flex-col border-r border-slate-200 bg-slate-50 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-3 py-2.5">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-600">
                History
              </span>
              <button
                type="button"
                aria-label="Close drawer"
                onClick={() => setMobileSidebarOpen(false)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-200/70"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="min-h-0 flex-1">{sidebarBody}</div>
          </aside>
        </div>
      )}

      {/* Main Chatbot Container */}
      <div className="flex min-w-0 flex-1 flex-col bg-white">
        {/* Top Chat Header */}
        <header className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              type="button"
              onClick={() => setDesktopSidebarOpen((o) => !o)}
              aria-label="Toggle desktop history sidebar"
              className="hidden rounded-xl p-1.5 text-slate-500 transition hover:bg-slate-100 md:inline-flex"
            >
              {desktopSidebarOpen ? (
                <PanelLeftClose className="h-4 w-4" />
              ) : (
                <PanelLeft className="h-4 w-4" />
              )}
            </button>
            <button
              type="button"
              onClick={() => setMobileSidebarOpen(true)}
              aria-label="Open conversation history"
              className="inline-flex rounded-xl p-1.5 text-slate-500 transition hover:bg-slate-100 md:hidden"
            >
              <PanelLeft className="h-4 w-4" />
            </button>

            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[#4F6BF5] to-indigo-600 text-white shadow-xs">
              <Sparkles className="h-4 w-4" />
            </div>

            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="truncate text-sm font-bold text-slate-900">
                  {selectedNote
                    ? getConversationTitle(selectedNote.original_text)
                    : "AI Business Notebook & Assistant"}
                </h1>
                {activeStatusBadge && (
                  <span
                    className={`hidden shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold sm:inline-block ${activeStatusBadge.pillClass}`}
                  >
                    {activeStatusBadge.label}
                  </span>
                )}
              </div>
              <p className="truncate text-[11px] text-slate-400">
                InsightLoop ERP Agent • Clarifies missing details &amp; verifies before saving changes
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {selectedNote && (
              <button
                type="button"
                onClick={handleStartNewChat}
                className="inline-flex items-center gap-1 rounded-xl border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                <MessageSquarePlus className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">New Chat</span>
              </button>
            )}
            <button
              type="button"
              aria-label="Refresh conversations"
              onClick={() => void refreshAll()}
              className="rounded-xl border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-50 hover:text-slate-800"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
          </div>
        </header>

        {/* Scrollable Chat Messages Area */}
        <div className="flex-1 overflow-y-auto px-4 py-6 md:px-8">
          {error && (
            <div className="mx-auto mb-4 flex max-w-3xl items-center gap-2 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {loading ? (
            <div className="flex h-full flex-col items-center justify-center gap-2 py-16 text-sm text-slate-400">
              <Loader2 className="h-6 w-6 animate-spin text-indigo-500" />
              <span>Loading AI Business Notebook...</span>
            </div>
          ) : !selectedNote ? (
            /* Welcome / New Chat Screen (ChatGPT / Gemini style) */
            <div className="mx-auto flex h-full max-w-2xl flex-col items-center justify-center py-6">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-[#4F6BF5] to-indigo-600 text-white shadow-md shadow-indigo-500/20">
                <Sparkles className="h-6 w-6" />
              </div>
              <h2 className="mt-4 text-center text-xl font-bold tracking-tight text-slate-900">
                What can I help you manage today?
              </h2>
              <p className="mt-2 max-w-lg text-center text-xs leading-relaxed text-slate-500">
                Create bills, workers, inventory or warehouses, download invoice PDFs, query live
                analytics, or log transactions in plain language. Missing inputs trigger quick
                follow-up questions before any action runs.
              </p>

              {notes.length === 0 && (
                <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 px-4 py-2 text-xs font-medium text-slate-600">
                  No business notes recorded yet — send your first message below or pick a template.
                </div>
              )}

              {pendingOptimisticText && (
                <div className="mt-6 w-full space-y-4">
                  <div className="flex justify-end">
                    <div className="max-w-[82%] rounded-2xl rounded-tr-sm bg-[#4F6BF5] px-4 py-2.5 text-sm text-white shadow-xs">
                      {pendingOptimisticText}
                    </div>
                  </div>
                  <div className="flex items-start gap-3">
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-indigo-100 text-indigo-700">
                      <Bot className="h-4 w-4" />
                    </div>
                    <div className="inline-flex items-center gap-2 rounded-2xl rounded-tl-sm border border-slate-200 bg-slate-50 px-4 py-2.5 text-xs text-slate-600">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-600" />
                      <span>Thinking and checking ERP records...</span>
                    </div>
                  </div>
                </div>
              )}

              {!pendingOptimisticText && (
                <div className="mt-7 grid w-full grid-cols-1 gap-2.5 sm:grid-cols-2">
                  {STARTER_PROMPTS.map((item) => (
                    <button
                      key={item.title}
                      type="button"
                      onClick={() => handlePickStarterPrompt(item.prompt)}
                      className="flex flex-col items-start rounded-2xl border border-slate-200/90 bg-slate-50/50 p-3.5 text-left transition hover:border-indigo-300 hover:bg-indigo-50/40"
                    >
                      <span className="text-xs font-semibold text-slate-900">{item.title}</span>
                      <span className="mt-0.5 text-[11px] text-slate-500">{item.subtitle}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            /* Active Conversation Message Stream */
            <div className="mx-auto max-w-3xl space-y-5">
              {/* 1. Initial User Prompt Bubble (Right-aligned) */}
              <div className="flex items-end justify-end gap-2.5">
                <div className="flex max-w-[85%] flex-col items-end gap-1">
                  <div className="rounded-2xl rounded-tr-sm bg-[#4F6BF5] px-4 py-3 text-sm text-white shadow-xs">
                    <p className="whitespace-pre-wrap">{selectedNote.original_text}</p>
                  </div>
                  <span className="px-1 text-[10px] text-slate-400">
                    {selectedNote.channel === "whatsapp" ? "WhatsApp" : "You"} •{" "}
                    {new Date(selectedNote.created_at).toLocaleString()}
                  </span>
                </div>
                <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-slate-200 text-slate-700">
                  <User className="h-3.5 w-3.5" />
                </div>
              </div>

              {/* 2. Follow-up Q&A History Turns (Chronological chat bubbles) */}
              {selectedFollowupTurns.map((turn, idx) =>
                turn.role === "user" ? (
                  <div key={idx} className="flex items-end justify-end gap-2.5">
                    <div className="max-w-[85%] rounded-2xl rounded-tr-sm bg-[#4F6BF5] px-4 py-2.5 text-sm text-white shadow-xs">
                      <p className="whitespace-pre-wrap">{turn.text}</p>
                    </div>
                    <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-slate-200 text-slate-700">
                      <User className="h-3.5 w-3.5" />
                    </div>
                  </div>
                ) : (
                  <div key={idx} className="flex items-start gap-3">
                    <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-indigo-100 text-indigo-700">
                      <Bot className="h-3.5 w-3.5" />
                    </div>
                    <div className="max-w-[85%] rounded-2xl rounded-tl-sm border border-slate-200/80 bg-slate-50 px-4 py-2.5 text-sm text-slate-800">
                      <p className="whitespace-pre-wrap">{turn.text}</p>
                    </div>
                  </div>
                )
              )}

              {/* Optimistic user follow-up message while submitting */}
              {pendingOptimisticText && isReplyingInActiveThread && (
                <div className="flex items-end justify-end gap-2.5">
                  <div className="max-w-[85%] rounded-2xl rounded-tr-sm bg-[#4F6BF5] px-4 py-2.5 text-sm text-white shadow-xs">
                    <p className="whitespace-pre-wrap">{pendingOptimisticText}</p>
                  </div>
                  <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-slate-200 text-slate-700">
                    <User className="h-3.5 w-3.5" />
                  </div>
                </div>
              )}

              {/* 3. Latest Assistant Reply / Clarification / Action Verification Bubble */}
              <div className="flex items-start gap-3">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-[#4F6BF5] to-indigo-600 text-white shadow-xs">
                  <Bot className="h-4 w-4" />
                </div>

                <div className="min-w-0 flex-1 space-y-3 rounded-2xl rounded-tl-sm border border-slate-200/90 bg-slate-50/70 p-4 text-sm text-slate-800">
                  {pendingOptimisticText && isReplyingInActiveThread ? (
                    <div className="flex items-center gap-2 text-xs text-slate-600">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-600" />
                      <span>Updating plan with your reply...</span>
                    </div>
                  ) : selectedNote.interpretation_status === "INTERPRETING" ||
                    selectedNote.interpretation_status === "RECEIVED" ? (
                    <div className="flex items-center gap-2 text-xs text-slate-600">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-600" />
                      <span>Analyzing your request and checking records...</span>
                    </div>
                  ) : selectedNote.interpretation_status === "FAILED" ? (
                    <div className="space-y-3">
                      <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
                        {selectedNote.error_message || "AI interpretation failed."}
                      </div>
                      <button
                        type="button"
                        disabled={retryingId === selectedNote.id}
                        onClick={() => void handleRetry(selectedNote.id)}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        {retryingId === selectedNote.id ? "Retrying..." : "Retry Interpretation"}
                      </button>
                    </div>
                  ) : (
                    <>
                      {/* Direct Read / Export / PDF / Navigate Output */}
                      {activeReply && !selectedProposal && (
                        <div className="space-y-2.5">
                          <p className="whitespace-pre-wrap text-sm font-medium text-slate-900">
                            {formatReplyText(activeReply)}
                          </p>
                          <div className="flex flex-wrap items-center gap-2">
                            {(activeReply.action === "download" || activeReply.action === "download_pdf") &&
                              activeReply.file_url && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    void triggerAuthenticatedDownload(
                                      activeReply.file_url!,
                                      activeReply.action === "download_pdf"
                                        ? `${activeReply.bill_number || "invoice"}.pdf`
                                        : "insightloop-export.csv"
                                    )
                                  }
                                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
                                >
                                  <Download className="h-3.5 w-3.5" />
                                  {activeReply.action === "download_pdf" ? "Download PDF" : "Download CSV"}
                                </button>
                              )}
                            {activeReply.action === "navigate" && activeReply.url && (
                              <button
                                type="button"
                                onClick={() => void navigate(activeReply.url!)}
                                className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
                              >
                                <Navigation className="h-3.5 w-3.5" />
                                Open {activeReply.url}
                              </button>
                            )}
                          </div>
                        </div>
                      )}

                      {/* Intent + Rationale Summary */}
                      {(!activeReply || selectedProposal) && (
                        <div className="space-y-1.5">
                          {selectedNote.ai_rationale ? (
                            <p className="text-sm text-slate-800">{selectedNote.ai_rationale}</p>
                          ) : (
                            <p className="text-sm text-slate-600">
                              Analyzed your request and prepared an action plan.
                            </p>
                          )}
                          <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                            {selectedNote.ai_intent && (
                              <span className="rounded-md bg-white px-2 py-0.5 font-medium text-slate-700 ring-1 ring-slate-200/80">
                                {selectedNote.ai_intent}
                              </span>
                            )}
                            {selectedNote.ai_confidence !== null && (
                              <span>Confidence: {Math.round(selectedNote.ai_confidence * 100)}%</span>
                            )}
                            <span>• v{selectedNote.interpretation_version}</span>
                          </div>
                        </div>
                      )}

                      {/* Clarification Prompt */}
                      {awaitingClarification && (
                        <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                          <p className="font-semibold">
                            {selectedProposal?.clarification_question ||
                              selectedNote.clarification_question ||
                              "Please provide the missing details below."}
                          </p>
                          {selectedProposal?.missing_fields?.length ? (
                            <p className="mt-1 text-[11px] text-amber-800">
                              Missing: {selectedProposal.missing_fields.join(", ")}
                            </p>
                          ) : null}
                          <p className="mt-1.5 text-[11px] text-amber-700">
                            Type your answer in the chat box below to continue.
                          </p>
                        </div>
                      )}

                      {/* Action Proposal Verification Card inside AI Reply */}
                      {selectedProposal && selectedProposal.operations.length > 0 && (
                        <div className="space-y-2 rounded-xl border border-slate-200 bg-white p-3">
                          <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-slate-500">
                            <span>Proposed ERP Action</span>
                            <span>{selectedProposal.status}</span>
                          </div>

                          <div className="space-y-1.5">
                            {selectedProposal.operations.map((op) => (
                              <div
                                key={op.action_id}
                                className="rounded-lg border border-slate-100 bg-slate-50 px-3 py-2 text-xs text-slate-700"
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
                                {op.after_summary && (
                                  <p className="mt-0.5 text-[11px] text-emerald-700">{op.after_summary}</p>
                                )}
                              </div>
                            ))}
                          </div>

                          {selectedProposal.warnings.map((w, idx) => (
                            <p key={idx} className="text-[11px] font-medium text-amber-800">
                              Warning: {w}
                            </p>
                          ))}

                          {selectedProposal.rejection_reason && (
                            <p className="text-[11px] text-rose-700">
                              Rejected: {selectedProposal.rejection_reason}
                            </p>
                          )}
                          {selectedProposal.failure_reason && (
                            <p className="text-[11px] text-rose-700">
                              Failed: {selectedProposal.failure_reason}
                            </p>
                          )}

                          {/* Inline Approve / Reject Controls */}
                          {selectedProposal.status === "PENDING_APPROVAL" && (
                            <div className="flex flex-wrap items-center gap-2 pt-1">
                              <button
                                type="button"
                                disabled={approvalBusyId === selectedProposal.id}
                                onClick={() => void handleInlineApprove(selectedProposal)}
                                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                              >
                                <ShieldCheck className="h-3.5 w-3.5" />
                                {approvalBusyId === selectedProposal.id ? "Executing..." : "Approve & Execute"}
                              </button>
                              <button
                                type="button"
                                disabled={approvalBusyId === selectedProposal.id}
                                onClick={() => void handleInlineReject(selectedProposal)}
                                className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-white px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                              >
                                <XCircle className="h-3.5 w-3.5" />
                                Reject
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setForceFollowupMode((f) => !f);
                                  composerRef.current?.focus();
                                }}
                                className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
                              >
                                {forceFollowupMode ? "Cancel Follow-up" : "Modify in Chat"}
                              </button>
                              <Link
                                to="/approvals"
                                className="ml-auto text-xs font-semibold text-indigo-600 hover:underline"
                              >
                                Open Approvals
                              </Link>
                            </div>
                          )}

                          {/* Executed Quick Links */}
                          {selectedProposal.status === "EXECUTED" && (
                            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-2.5 text-xs text-emerald-900">
                              <span className="font-semibold">Executed cleanly.</span>
                              {selectedProposal.executed_record_ids
                                .filter((r) => r.type === "bill" || r.type === "bill_payment")
                                .map((r) => (
                                  <React.Fragment key={`${r.action_id}-${r.record_id}`}>
                                    <Link
                                      to={`/bills/order/${r.record_id}`}
                                      className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-100"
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
                        </div>
                      )}
                    </>
                  )}
                </div>
              </div>

              <div ref={messagesEndRef} />
            </div>
          )}
        </div>

        {/* Bottom Unified ChatGPT / Gemini Composer */}
        <div className="shrink-0 border-t border-slate-100 bg-white px-4 py-3 md:px-8">
          <form onSubmit={(e) => void handleComposerSubmit(e)} className="mx-auto max-w-3xl space-y-2">
            {isReplyingInActiveThread && selectedNote && (
              <div className="flex items-center justify-between rounded-xl border border-amber-200 bg-amber-50 px-3 py-1.5 text-[11px] text-amber-900">
                <span className="font-medium">
                  {awaitingClarification
                    ? "Replying to clarification question in this chat"
                    : "Modifying pending proposal via follow-up message"}
                </span>
                <button
                  type="button"
                  onClick={handleStartNewChat}
                  className="font-semibold text-amber-800 underline hover:text-amber-950"
                >
                  Start new chat instead
                </button>
              </div>
            )}

            <div className="flex items-end gap-2 rounded-2xl border border-slate-200 bg-slate-50/70 p-2 shadow-2xs transition focus-within:border-[#4F6BF5] focus-within:bg-white focus-within:ring-2 focus-within:ring-[#4F6BF5]/15">
              <textarea
                ref={composerRef}
                rows={1}
                value={composerText}
                onChange={(e) => setComposerText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void handleComposerSubmit();
                  }
                }}
                placeholder={
                  isReplyingInActiveThread
                    ? "Reply with the requested details..."
                    : "Message InsightLoop AI — create workers, bills, inventory, ask analytics..."
                }
                className="max-h-36 min-h-[40px] flex-1 resize-none bg-transparent px-2 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none"
              />
              <button
                type="submit"
                disabled={submitting || !composerText.trim()}
                aria-label="Send message"
                className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-xl bg-[#4F6BF5] px-4 text-xs font-semibold text-white shadow-xs transition hover:bg-indigo-600 disabled:cursor-not-allowed disabled:opacity-45"
              >
                {submitting ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Send className="h-4 w-4" />
                )}
                <span className="hidden sm:inline">
                  {submitting ? "Sending..." : isReplyingInActiveThread ? "Send Reply" : "Send"}
                </span>
              </button>
            </div>

            <p className="text-center text-[10px] text-slate-400">
              InsightLoop AI asks for missing details rather than guessing, and saves database mutations only after your approval.
            </p>
          </form>
        </div>
      </div>
    </div>
  );
}

const WrappedAiNotebookPage = withQueryBoundary(AiNotebookPage);
export default WrappedAiNotebookPage;
