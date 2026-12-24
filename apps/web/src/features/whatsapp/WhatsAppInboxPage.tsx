import React, { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  Bot,
  CheckCheck,
  Clock,
  FileText,
  MessageCircle,
  Paperclip,
  PauseCircle,
  PlayCircle,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  UserCheck,
} from "lucide-react";
import { toast } from "sonner";
import Card from "../../components/Card";
import { useWhatsAppFeatureStatus, WhatsAppInDevBadge, WhatsAppInDevBanner } from "../../components/WhatsAppStatusBanner";
import api from "../../lib/api";
import { getTenantCacheKey, queryKeys, withQueryBoundary } from "../../lib/queryClient";
import { useDebouncedValue } from "../../lib/useDebouncedValue";
import { useTenantWsEvent } from "../../lib/wsHub";

export interface ConversationSummary {
  id: string;
  contact_id: string;
  normalized_phone: string;
  display_name: string;
  last_message_preview: string;
  last_message_direction: string;
  last_message_at: string;
  last_customer_message_at: string | null;
  service_window_open: boolean;
  last_intent: string | null;
  last_processing_status: string | null;
  unread_count: number;
  has_customer_match: boolean;
  status: string;
  automation_paused?: boolean;
  paused_by?: string | null;
  assigned_to?: string | null;
  needs_human?: boolean;
  is_admin_thread?: boolean;
  opt_in_status?: "unknown" | "opted_in" | "opted_out";
}

export interface InboxMessage {
  id: string;
  conversation_id: string | null;
  direction: "inbound" | "outbound" | "owner_echo";
  from_phone: string;
  to_phone: string;
  contact_name: string | null;
  type: string;
  text: string;
  media_ref: {
    provider_media_id?: string | null;
    storage_key?: string | null;
    media_status?: string | null;
    mime_type?: string | null;
    filename?: string | null;
    transcript?: string | null;
    extracted_summary?: string | null;
  } | null;
  bill_id: string | null;
  provider_status: string;
  processing_status: string;
  failure_reason: string | null;
  ai_classification: {
    intent: string;
    confidence: number;
    reason: string;
  } | null;
  linked_proposal_id: string | null;
  timestamp: string;
}

export interface ConversationDetailResponse {
  conversation: ConversationSummary;
  messages: InboxMessage[];
  customerContext: {
    hasCustomerMatch: boolean;
    customerName: string | null;
    totalInvoiced: number;
    totalReceived: number;
    outstandingBalance: number;
    matchingBills: {
      id: string;
      invoice_number: string;
      bill_type: string;
      order_status: string;
      grand_total: number;
      balance_due: number;
    }[];
    recentPayments: {
      billId: string;
      invoiceNumber: string;
      amount: number;
      date: string;
      notes: string;
    }[];
  };
  linkedProposals: {
    id: string;
    status: string;
    intent: string;
    version: number;
    confidence: number | null;
    missing_fields: string[];
    clarification_question: string | null;
    rationale: string;
  }[];
}

function WhatsAppInboxPage() {
  const { conversationId } = useParams<{ conversationId?: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const tenantKey = getTenantCacheKey();

  const [search, setSearch] = useState("");
  const debouncedSearch = useDebouncedValue(search, 250);
  const [flushedSearch, setFlushedSearch] = useState<string | null>(null);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [intentFilter, setIntentFilter] = useState("");

  const [replyText, setReplyText] = useState("");
  const [sendMode, setSendMode] = useState<"text" | "template">("text");
  const [templateName, setTemplateName] = useState("hello_world");
  const [sending, setSending] = useState(false);
  const [updatingControl, setUpdatingControl] = useState(false);
  const [dispatchingBillId, setDispatchingBillId] = useState<string | null>(null);
  const { isInDevelopment } = useWhatsAppFeatureStatus();
  const wsFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingConvIdsRef = useRef<Set<string>>(new Set());

  const effectiveSearch = (flushedSearch ?? debouncedSearch).trim();

  const listQueryKey = queryKeys.whatsapp.conversations(tenantKey, {
    search: effectiveSearch,
    unread: unreadOnly,
    intent: intentFilter,
  });

  const conversationsQuery = useQuery({
    queryKey: listQueryKey,
    queryFn: async () => {
      const params: Record<string, string> = {};
      if (effectiveSearch) params.search = effectiveSearch;
      if (unreadOnly) params.unreadOnly = "true";
      if (intentFilter) params.intent = intentFilter;
      const res = await api.get<ConversationSummary[]>("/whatsapp/conversations/", { params });
      return Array.isArray(res.data) ? res.data : [];
    },
  });

  const conversations = conversationsQuery.data ?? [];
  const activeConversationId = conversationId || conversations[0]?.id || "";

  const detailQuery = useQuery({
    queryKey: queryKeys.whatsapp.conversation(tenantKey, activeConversationId),
    enabled: Boolean(activeConversationId),
    queryFn: async () => {
      const res = await api.get<ConversationDetailResponse>(
        `/whatsapp/conversations/${activeConversationId}/messages/`
      );
      if (res.data?.conversation) {
        queryClient.setQueryData<ConversationSummary[]>(listQueryKey, (prev) =>
          Array.isArray(prev)
            ? prev.map((c) => (c.id === activeConversationId ? { ...c, unread_count: 0 } : c))
            : prev
        );
      }
      return res.data;
    },
  });

  const selectedDetail = detailQuery.data ?? null;
  const loadingList = conversationsQuery.isLoading;
  const loadingDetail = detailQuery.isLoading;
  const listError = conversationsQuery.isError ? "Failed to load WhatsApp conversations" : null;

  useEffect(() => {
    if (conversationsQuery.isError) {
      toast.error("Failed to load WhatsApp conversations");
    }
  }, [conversationsQuery.isError]);

  useEffect(() => {
    if (detailQuery.isError) {
      toast.error("Failed to load conversation messages");
    }
  }, [detailQuery.isError]);

  useEffect(() => {
    if (selectedDetail?.conversation && !selectedDetail.conversation.service_window_open) {
      setSendMode("template");
    } else if (selectedDetail?.conversation) {
      setSendMode("text");
    }
  }, [selectedDetail?.conversation]);

  async function loadConversations() {
    setFlushedSearch(search);
    await conversationsQuery.refetch();
  }

  useTenantWsEvent("whatsapp", (payload) => {
    const type = payload.type || "";
    if (
      type &&
      type !== "whatsapp.message_created" &&
      type !== "whatsapp.message_received" &&
      type !== "whatsapp.message_status" &&
      type !== "whatsapp.proposal_updated"
    ) {
      return;
    }
    if (typeof payload.conversationId === "string" && payload.conversationId) {
      pendingConvIdsRef.current.add(payload.conversationId);
    }
    if (wsFlushTimerRef.current) clearTimeout(wsFlushTimerRef.current);
    wsFlushTimerRef.current = setTimeout(() => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.whatsapp.conversations(tenantKey) });
      for (const convId of pendingConvIdsRef.current) {
        void queryClient.invalidateQueries({
          queryKey: queryKeys.whatsapp.conversation(tenantKey, convId),
        });
      }
      pendingConvIdsRef.current.clear();
    }, 150);
  });

  useEffect(() => {
    return () => {
      if (wsFlushTimerRef.current) clearTimeout(wsFlushTimerRef.current);
    };
  }, []);

  async function handleSendReply(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedDetail?.conversation) return;
    if (sendMode === "text" && !replyText.trim()) {
      toast.error("Enter a reply message");
      return;
    }

    setSending(true);
    try {
      await api.post("/whatsapp/messages/", {
        conversationId: selectedDetail.conversation.id,
        type: sendMode,
        ...(sendMode === "text"
          ? { text: replyText.trim() }
          : { templateName: templateName.trim() || "hello_world", languageCode: "en_US" }),
      });
      setReplyText("");
      toast.success("Message sent");
      await queryClient.invalidateQueries({
        queryKey: queryKeys.whatsapp.conversation(tenantKey, selectedDetail.conversation.id),
      });
      await queryClient.invalidateQueries({
        queryKey: queryKeys.whatsapp.conversations(tenantKey),
      });
    } catch (err: unknown) {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      toast.error(detail ?? "Failed to send message");
    } finally {
      setSending(false);
    }
  }

  async function openPrivateMedia(msg: InboxMessage) {
    try {
      const res = await api.get<Blob>(`/whatsapp/media/${msg.id}/`, { responseType: "blob" });
      const url = window.URL.createObjectURL(res.data);
      window.open(url, "_blank", "noopener,noreferrer");
      setTimeout(() => window.URL.revokeObjectURL(url), 10000);
    } catch {
      toast.error("Failed to download private attachment");
    }
  }

  async function toggleAutomationPause() {
    if (!selectedDetail?.conversation) return;
    setUpdatingControl(true);
    try {
      const nextPaused = !selectedDetail.conversation.automation_paused;
      await api.put(`/whatsapp/conversations/${selectedDetail.conversation.id}/control`, {
        automation_paused: nextPaused,
        ...(nextPaused ? {} : { needs_human: false }),
      });
      toast.success(nextPaused ? "AI automation paused (Human Takeover active)" : "AI automation resumed");
      await queryClient.invalidateQueries({
        queryKey: queryKeys.whatsapp.conversation(tenantKey, selectedDetail.conversation.id),
      });
      await queryClient.invalidateQueries({
        queryKey: queryKeys.whatsapp.conversations(tenantKey),
      });
    } catch {
      toast.error("Failed to update conversation takeover status");
    } finally {
      setUpdatingControl(false);
    }
  }

  async function updateOptInStatus(nextStatus: "opted_in" | "opted_out") {
    if (!selectedDetail?.conversation) return;
    setUpdatingControl(true);
    try {
      await api.put(`/whatsapp/conversations/${selectedDetail.conversation.id}/control`, {
        opt_in_status: nextStatus,
      });
      toast.success(`Customer marked as ${nextStatus.replace("_", " ")}`);
      await queryClient.invalidateQueries({
        queryKey: queryKeys.whatsapp.conversation(tenantKey, selectedDetail.conversation.id),
      });
    } catch {
      toast.error("Failed to update customer consent status");
    } finally {
      setUpdatingControl(false);
    }
  }

  async function quickSendBillInvoice(billId: string) {
    if (!selectedDetail?.conversation) return;
    setDispatchingBillId(billId);
    try {
      await api.post(`/bills/${billId}/whatsapp`, {
        phone: selectedDetail.conversation.normalized_phone,
      });
      toast.success("Invoice PDF sent via WhatsApp");
      await queryClient.invalidateQueries({
        queryKey: queryKeys.whatsapp.conversation(tenantKey, selectedDetail.conversation.id),
      });
    } catch (err: unknown) {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      toast.error(detail ?? "Failed to send invoice via WhatsApp");
    } finally {
      setDispatchingBillId(null);
    }
  }

  async function quickSendReminder(billId: string) {
    if (!selectedDetail?.conversation) return;
    setDispatchingBillId(billId);
    try {
      await api.post("/whatsapp/reminders", {
        billId,
        phone: selectedDetail.conversation.normalized_phone,
      });
      toast.success("Payment reminder sent");
      await queryClient.invalidateQueries({
        queryKey: queryKeys.whatsapp.conversation(tenantKey, selectedDetail.conversation.id),
      });
    } catch (err: unknown) {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      toast.error(detail ?? "Failed to send payment reminder");
    } finally {
      setDispatchingBillId(null);
    }
  }

  const activeConv = selectedDetail?.conversation ?? null;

  return (
    <div className="space-y-4">
      {isInDevelopment && (
        <WhatsAppInDevBanner
          compact
          title="WhatsApp Inbox — In Development"
          description="Live WhatsApp message delivery and webhooks are disabled while Meta Cloud API integration is in development. Historical test/sandbox logs remain viewable in read-only mode."
        />
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-bold tracking-tight text-slate-900">WhatsApp Inbox</h1>
            {isInDevelopment && <WhatsAppInDevBadge />}
          </div>
          <p className="text-sm text-slate-500">
            View customer conversations, media attachments, AI classifications, and pending order proposals.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link
            to="/settings/integrations/whatsapp"
            className="rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            Integration Status
          </Link>
          <button
            type="button"
            onClick={() => void loadConversations()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
        </div>
      </div>

      {listError && (
        <div className="flex items-center gap-2 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{listError}</span>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Conversation List */}
        <Card className="p-4 lg:col-span-4">
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => {
                    setFlushedSearch(null);
                    setSearch(e.target.value);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void loadConversations();
                  }}
                  placeholder="Search phone or name..."
                  className="w-full rounded-xl border border-slate-200 py-2 pl-9 pr-3 text-xs text-slate-900 focus:border-[#4F6BF5] focus:outline-none"
                />
              </div>
              <button
                type="button"
                onClick={() => void loadConversations()}
                className="rounded-xl border border-slate-200 px-2.5 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50"
              >
                Go
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setUnreadOnly((v) => !v)}
                className={`rounded-lg px-2.5 py-1 text-xs font-semibold ${
                  unreadOnly ? "bg-[#4F6BF5] text-white" : "bg-slate-100 text-slate-600"
                }`}
              >
                Unread Only
              </button>
              <select
                aria-label="Filter by intent"
                value={intentFilter}
                onChange={(e) => setIntentFilter(e.target.value)}
                className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs text-slate-700"
              >
                <option value="">All intents</option>
                <option value="ORDER_INTENT">ORDER_INTENT</option>
                <option value="PRODUCT_ENQUIRY">PRODUCT_ENQUIRY</option>
                <option value="INVOICE_REQUEST">INVOICE_REQUEST</option>
                <option value="PAYMENT_NOTIFICATION">PAYMENT_NOTIFICATION</option>
                <option value="GENERAL">GENERAL</option>
                <option value="NOTE_COMMAND">NOTE_COMMAND</option>
              </select>
            </div>
          </div>

          <div className="mt-4 divide-y divide-slate-100">
            {loadingList ? (
              <p className="py-8 text-center text-xs text-slate-400">Loading WhatsApp conversations...</p>
            ) : conversations.length === 0 ? (
              <div className="py-8 text-center">
                <MessageCircle className="mx-auto h-8 w-8 text-slate-300" />
                <p className="mt-2 text-sm font-semibold text-slate-700">No WhatsApp conversations yet</p>
                <p className="mt-1 text-xs text-slate-500">
                  Inbound messages or sent bill PDFs will appear here once active.
                </p>
              </div>
            ) : (
              conversations.map((conv) => {
                const isSelected = activeConv?.id === conv.id;
                return (
                  <button
                    key={conv.id}
                    type="button"
                    onClick={() => {
                      void navigate(`/whatsapp/${conv.id}`);
                      if (conv.id === activeConversationId) {
                        void queryClient.invalidateQueries({
                          queryKey: queryKeys.whatsapp.conversation(tenantKey, conv.id),
                        });
                      }
                    }}
                    className={`w-full py-3 px-2 text-left transition rounded-xl ${
                      isSelected ? "bg-[#EEF2FF]" : "hover:bg-slate-50"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-sm font-semibold text-slate-900">
                        {conv.display_name}
                      </span>
                      {conv.unread_count > 0 && (
                        <span className="rounded-full bg-emerald-600 px-2 py-0.5 text-[11px] font-bold text-white">
                          {conv.unread_count}
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 truncate text-xs text-slate-500">{conv.last_message_preview}</p>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      {conv.last_intent && (
                        <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700">
                          {conv.last_intent}
                        </span>
                      )}
                      {conv.has_customer_match && (
                        <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700">
                          Customer matched
                        </span>
                      )}
                      {conv.last_processing_status === "failed" && (
                        <span className="rounded bg-rose-50 px-1.5 py-0.5 text-[10px] font-semibold text-rose-700">
                          AI Retry Needed
                        </span>
                      )}
                      {conv.needs_human && (
                        <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                          Needs Human
                        </span>
                      )}
                      {conv.automation_paused && !conv.needs_human && (
                        <span className="rounded bg-slate-200 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700">
                          Manual Mode
                        </span>
                      )}
                      {conv.is_admin_thread && (
                        <span className="rounded bg-purple-50 px-1.5 py-0.5 text-[10px] font-semibold text-purple-700">
                          Admin Chat
                        </span>
                      )}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </Card>

        {/* Thread Pane */}
        <Card className="flex flex-col p-4 lg:col-span-5">
          {!activeConv ? (
            <div className="flex flex-1 flex-col items-center justify-center py-16 text-center text-slate-400">
              <MessageCircle className="h-10 w-10 text-slate-300" />
              <p className="mt-2 text-sm font-medium text-slate-600">Select a conversation to view messages</p>
            </div>
          ) : (
            <>
              <div className="border-b border-slate-100 pb-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <h2 className="text-base font-bold text-slate-900">{activeConv.display_name}</h2>
                      {activeConv.needs_human && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800">
                          <ShieldAlert className="h-3 w-3" />
                          Human Requested
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-slate-500">{activeConv.normalized_phone}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={updatingControl}
                      onClick={() => void toggleAutomationPause()}
                      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold transition ${
                        activeConv.automation_paused
                          ? "bg-amber-100 text-amber-900 hover:bg-amber-200"
                          : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                      }`}
                    >
                      {activeConv.automation_paused ? (
                        <>
                          <PlayCircle className="h-3.5 w-3.5" />
                          Resume AI
                        </>
                      ) : (
                        <>
                          <PauseCircle className="h-3.5 w-3.5" />
                          Take Over
                        </>
                      )}
                    </button>
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                        activeConv.service_window_open
                          ? "bg-emerald-50 text-emerald-700"
                          : "bg-amber-50 text-amber-700"
                      }`}
                    >
                      <Clock className="h-3 w-3" />
                      {activeConv.service_window_open ? "24h Window Open" : "Template Required"}
                    </span>
                  </div>
                </div>
              </div>

              <div className="my-3 flex-1 space-y-3 overflow-y-auto max-h-[440px] pr-1">
                {loadingDetail ? (
                  <p className="py-8 text-center text-xs text-slate-400">Loading messages...</p>
                ) : (
                  selectedDetail?.messages.map((m) => {
                    const isOutbound = m.direction === "outbound";
                    const isEcho = m.direction === "owner_echo";
                    return (
                      <div
                        key={m.id}
                        className={`rounded-2xl p-3 text-xs ${
                          isOutbound
                            ? "ml-6 bg-slate-900 text-white"
                            : isEcho
                            ? "ml-6 border border-amber-200 bg-amber-50 text-slate-900"
                            : "mr-6 border border-slate-200 bg-slate-50 text-slate-900"
                        }`}
                      >
                        <div className="mb-1 flex items-center justify-between gap-2 text-[10px] opacity-75">
                          <span className="font-semibold uppercase tracking-wide">
                            {isOutbound ? "Sent via InsightLoop" : isEcho ? "Owner Business App Echo" : "Customer"}
                          </span>
                          <span>{new Date(m.timestamp).toLocaleString()}</span>
                        </div>
                        <p className="whitespace-pre-wrap text-sm">{m.text || `[${m.type}]`}</p>

                        {m.media_ref && (
                          <div className="mt-2 space-y-1.5">
                            <div className="flex items-center gap-2 rounded-lg bg-white/10 px-2.5 py-1.5 text-[11px]">
                              <Paperclip className="h-3.5 w-3.5" />
                              <span className="truncate">{m.media_ref.filename || m.media_ref.mime_type || "Attachment"}</span>
                              {m.media_ref.storage_key ? (
                                <button
                                  type="button"
                                  onClick={() => void openPrivateMedia(m)}
                                  className="ml-auto font-semibold underline"
                                >
                                  View
                                </button>
                              ) : (
                                <span className="ml-auto opacity-75">{m.media_ref.media_status || "pending"}</span>
                              )}
                            </div>
                            {m.media_ref.transcript && (
                              <p className="rounded-lg bg-indigo-50/70 px-2.5 py-1.5 text-[11px] text-slate-700">
                                <strong>Voice Transcript:</strong> {m.media_ref.transcript}
                              </p>
                            )}
                            {m.media_ref.extracted_summary && !m.media_ref.transcript && (
                              <p className="rounded-lg bg-slate-100 px-2.5 py-1.5 text-[11px] text-slate-700">
                                <strong>Extracted:</strong> {m.media_ref.extracted_summary}
                              </p>
                            )}
                          </div>
                        )}

                        {m.ai_classification && (
                          <div className="mt-2 flex items-center gap-1.5 rounded-lg bg-indigo-50 px-2 py-1 text-[11px] text-indigo-800">
                            <Bot className="h-3.5 w-3.5 shrink-0" />
                            <span>
                              AI Generated: <strong>{m.ai_classification.intent}</strong> (
                              {Math.round(m.ai_classification.confidence * 100)}%)
                            </span>
                            {m.linked_proposal_id && (
                              <Link to="/approvals" className="ml-auto font-semibold underline">
                                Review Proposal
                              </Link>
                            )}
                          </div>
                        )}

                        {isOutbound && (
                          <div className="mt-1 flex items-center justify-end gap-1 text-[10px] opacity-75">
                            <CheckCheck className="h-3 w-3" />
                            <span>
                              {m.provider_status === "sent"
                                ? "Accepted by Meta"
                                : m.provider_status === "failed"
                                ? `Failed${m.failure_reason ? `: ${m.failure_reason}` : ""}`
                                : m.provider_status}
                            </span>
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>

              <form onSubmit={handleSendReply} className="border-t border-slate-100 pt-3 space-y-2">
                <div className="flex items-center gap-2 text-xs">
                  <button
                    type="button"
                    disabled={isInDevelopment || !activeConv.service_window_open}
                    onClick={() => setSendMode("text")}
                    className={`rounded-lg px-2.5 py-1 font-semibold ${
                      sendMode === "text" ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-600"
                    } disabled:opacity-40`}
                  >
                    Free-form Reply
                  </button>
                  <button
                    type="button"
                    disabled={isInDevelopment}
                    onClick={() => setSendMode("template")}
                    className={`rounded-lg px-2.5 py-1 font-semibold ${
                      sendMode === "template" ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-600"
                    } disabled:opacity-40`}
                  >
                    Approved Template
                  </button>
                </div>

                {sendMode === "template" ? (
                  <input
                    type="text"
                    disabled={isInDevelopment}
                    value={templateName}
                    onChange={(e) => setTemplateName(e.target.value)}
                    placeholder="Approved template name (e.g. hello_world)"
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs text-slate-900 disabled:cursor-not-allowed disabled:bg-slate-50"
                  />
                ) : (
                  <textarea
                    rows={2}
                    disabled={isInDevelopment}
                    value={replyText}
                    onChange={(e) => setReplyText(e.target.value)}
                    placeholder={
                      isInDevelopment
                        ? "WhatsApp messaging is currently in development (reply disabled)"
                        : "Type reply within 24h customer window..."
                    }
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-[#4F6BF5] focus:outline-none disabled:cursor-not-allowed disabled:bg-slate-50"
                  />
                )}

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={sending || isInDevelopment}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Send className="h-3.5 w-3.5" />
                    {sending ? "Sending..." : sendMode === "template" ? "Send Template" : "Send Reply"}
                  </button>
                </div>
              </form>
            </>
          )}
        </Card>

        {/* Customer Context & Linked Proposals */}
        <Card className="p-4 lg:col-span-3 space-y-4">
          <div className="flex items-center gap-2">
            <UserCheck className="h-4 w-4 text-slate-500" />
            <h2 className="text-sm font-bold text-slate-900">Customer Context</h2>
          </div>

          {!selectedDetail ? (
            <p className="text-xs text-slate-400">Open a conversation to inspect customer bills and proposals.</p>
          ) : (
            <>
              <div className="flex items-center justify-between rounded-xl border border-slate-100 bg-slate-50 p-2.5 text-xs">
                <div>
                  <span className="font-semibold text-slate-700">Consent: </span>
                  <span
                    className={`font-semibold ${
                      selectedDetail.conversation.opt_in_status === "opted_out"
                        ? "text-rose-600"
                        : selectedDetail.conversation.opt_in_status === "opted_in"
                        ? "text-emerald-700"
                        : "text-slate-600"
                    }`}
                  >
                    {selectedDetail.conversation.opt_in_status === "opted_out"
                      ? "Opted Out"
                      : selectedDetail.conversation.opt_in_status === "opted_in"
                      ? "Opted In"
                      : "Unknown"}
                  </span>
                </div>
                <button
                  type="button"
                  disabled={updatingControl}
                  onClick={() =>
                    void updateOptInStatus(
                      selectedDetail.conversation.opt_in_status === "opted_out" ? "opted_in" : "opted_out"
                    )
                  }
                  className="rounded-lg bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 ring-1 ring-slate-200 hover:bg-slate-100"
                >
                  {selectedDetail.conversation.opt_in_status === "opted_out" ? "Opt In" : "Opt Out"}
                </button>
              </div>

              {selectedDetail.customerContext.hasCustomerMatch ? (
                <div className="space-y-2 text-xs">
                  <div className="rounded-xl bg-slate-50 p-3">
                    <div className="font-semibold text-slate-900">
                      {selectedDetail.customerContext.customerName || "Matched Customer"}
                    </div>
                    <div className="mt-1 text-slate-600">
                      Outstanding: ₹{selectedDetail.customerContext.outstandingBalance.toLocaleString("en-IN")}
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    {selectedDetail.customerContext.matchingBills.slice(0, 5).map((b) => (
                      <div key={b.id} className="rounded-xl border border-slate-100 p-2 space-y-1.5">
                        <Link
                          to={`/bills/order/${b.id}`}
                          className="flex items-center justify-between hover:underline"
                        >
                          <span className="inline-flex items-center gap-1.5 font-semibold text-slate-800">
                            <FileText className="h-3.5 w-3.5 text-slate-400" />
                            {b.invoice_number}
                          </span>
                          <span className="text-slate-600">₹{b.grand_total.toLocaleString("en-IN")}</span>
                        </Link>
                        {!isInDevelopment && (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={dispatchingBillId === b.id}
                              onClick={() => void quickSendBillInvoice(b.id)}
                              className="rounded-lg bg-emerald-50 px-2 py-1 text-[10px] font-semibold text-emerald-700 hover:bg-emerald-100 disabled:opacity-50"
                            >
                              Send PDF
                            </button>
                            {b.balance_due > 0 && (
                              <button
                                type="button"
                                disabled={dispatchingBillId === b.id}
                                onClick={() => void quickSendReminder(b.id)}
                                className="rounded-lg bg-amber-50 px-2 py-1 text-[10px] font-semibold text-amber-800 hover:bg-amber-100 disabled:opacity-50"
                              >
                                Remind (₹{b.balance_due.toLocaleString("en-IN")})
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <p className="text-xs text-slate-500">No existing customer bill matches this number yet.</p>
              )}

              <div className="border-t border-slate-100 pt-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-bold uppercase tracking-wide text-slate-500">AI Proposals</h3>
                  <Link to="/approvals" className="text-xs font-semibold text-[#4F6BF5] hover:underline">
                    Approvals Center
                  </Link>
                </div>
                {selectedDetail.linkedProposals.length === 0 ? (
                  <p className="mt-2 text-xs text-slate-400">No pending or historical proposals from this chat.</p>
                ) : (
                  <div className="mt-2 space-y-2">
                    {selectedDetail.linkedProposals.map((p) => (
                      <Link
                        key={p.id}
                        to="/approvals"
                        className="block rounded-xl border border-slate-200 p-2.5 text-xs hover:bg-slate-50"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-slate-900">{p.intent}</span>
                          <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-bold text-amber-800">
                            {p.status}
                          </span>
                        </div>
                        {p.missing_fields.length > 0 && (
                          <p className="mt-1 text-[11px] text-rose-600">
                            Missing: {p.missing_fields.join(", ")}
                          </p>
                        )}
                      </Link>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </Card>
      </div>
    </div>
  );
}

const WrappedWhatsAppInboxPage = withQueryBoundary(WhatsAppInboxPage);
export default WrappedWhatsAppInboxPage;
