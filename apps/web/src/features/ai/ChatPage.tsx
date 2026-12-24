import React, { useEffect, useRef, useState } from "react";
import { Bot, Send, Sparkles, Download, Navigation, AlertCircle } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { getAccessToken } from "../../lib/auth";
import { buildWsUrl } from "../../lib/ws";

const STARTER_PROMPTS = [
  "Export business trends",
  "Export worker management",
  "Show revenue trends",
  "Show worker productivity",
  "Export complete analytics",
];

interface ChatMessage {
  role: "user" | "assistant";
  content: string;
  type?: string;
  action?: string;
  fileUrl?: string;
  timestamp?: string;
}

interface AssistantPayload {
  action?: string;
  content?: string;
  message?: string;
  url?: string;
  file_url?: string;
}

function resolveMediaUrl(fileUrl: string): string {
  if (/^https?:\/\//i.test(fileUrl)) return fileUrl;
  const rawBase = import.meta.env.VITE_API_BASE_URL || "";
  if (/^https?:\/\//i.test(rawBase)) {
    try {
      return `${new URL(rawBase).origin}${fileUrl.startsWith("/") ? "" : "/"}${fileUrl}`;
    } catch {
      // fall through to relative URL
    }
  }
  return fileUrl;
}

async function triggerCsvDownload(resolvedUrl: string): Promise<void> {
  const filename = resolvedUrl.split("/").pop()?.split("?")[0] || "insightloop-export.csv";
  try {
    const response = await fetch(resolvedUrl);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const contentType = response.headers.get("content-type") || "";
    if (contentType.includes("text/html")) {
      throw new Error("Received HTML instead of CSV export");
    }
    const blob = await response.blob();
    const blobUrl = window.URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = blobUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.URL.revokeObjectURL(blobUrl);
  } catch {
    toast.error("Failed to download CSV export");
  }
}

function formatAssistantMessage(payload: AssistantPayload): string {
  if (payload.action !== "display" || !payload.content) {
    return payload.content || payload.message || "Done.";
  }

  try {
    const parsed = JSON.parse(payload.content);
    const metricType = String(parsed.type || "");
    const typeLabel = metricType.replaceAll("_", " ") || "analysis";
    const data = parsed.data;

    if (data?.labels && data?.profit) {
      return `Here is your ${typeLabel}: ${data.labels.map((label: string, index: number) => `${label}: ₹${Number(data.profit[index] || 0).toLocaleString("en-IN")}`).join(", ")}`;
    }
    if (data?.labels && data?.revenue) {
      return `Here is your ${typeLabel}: ${data.labels.map((label: string, index: number) => `${label}: revenue ₹${Number(data.revenue[index] || 0).toLocaleString("en-IN")}, expenses ₹${Number(data.expenses?.[index] || 0).toLocaleString("en-IN")}`).join(" | ")}`;
    }
    if (Array.isArray(data)) {
      if (data.length === 0) {
        return `No ${typeLabel} data found for the last 30 days.`;
      }
      if (metricType === "revenue_trends") {
        return `Revenue trends (last 30 days): ${data.map((r: { date?: string; revenue?: number }) => `${r.date}: ₹${Number(r.revenue || 0).toLocaleString("en-IN")}`).join(" | ")}`;
      }
      if (metricType === "profit_analysis") {
        return `Profit analysis (last 30 days): ${data.map((p: { date?: string; profit?: number }) => `${p.date}: ₹${Number(p.profit || 0).toLocaleString("en-IN")}`).join(" | ")}`;
      }
      if (metricType === "worker_performance") {
        return `Worker productivity: ${data
          .map(
            (w: { name?: string; total_units?: number; avg_pay_rate?: number; efficiency?: number }) =>
              `${w.name || "Worker"} — ${Number(w.total_units || 0)} units · ₹${Number(w.avg_pay_rate || 0).toLocaleString("en-IN")} avg pay rate · ${Number(w.efficiency || 0).toFixed(1)}% efficiency`
          )
          .join(" | ")}`;
      }
      return `${typeLabel}: ${data
        .slice(0, 5)
        .map((item: Record<string, unknown>) =>
          Object.entries(item)
            .map(([k, v]) => `${k.replaceAll("_", " ")}: ${String(v)}`)
            .join(", ")
        )
        .join(" | ")}`;
    }
  } catch {
    // Fall back to the raw message below.
  }

  return payload.content || payload.message || "Done.";
}

function MessageBubble({ message }: { message: ChatMessage }) {
  const isUser = message.role === "user";
  const isError = message.type === "error" || message.action === "error";

  return (
    <div className={`flex gap-3 ${isUser ? "flex-row-reverse" : "flex-row"}`}>
      {!isUser && (
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-[#4F6BF5] shadow-xs">
          <Bot className="h-4 w-4" />
        </div>
      )}
      <div
        className={`max-w-[75%] rounded-2xl px-4 py-3 text-sm leading-relaxed ${
          isUser
            ? "bg-[#4F6BF5] text-white shadow-md shadow-[#4F6BF5]/15 rounded-br-xs"
            : isError
            ? "border border-rose-200 bg-rose-50 text-rose-700 rounded-bl-xs"
            : "border border-slate-100 bg-white text-slate-800 shadow-2xs rounded-bl-xs"
        }`}
      >
        {message.action === "download" && (
          <div className="mb-2 flex items-center gap-2 text-xs font-semibold text-emerald-600">
            <Download className="h-3.5 w-3.5" />
            Export ready – downloading…
          </div>
        )}
        {message.action === "navigate" && (
          <div className="mb-2 flex items-center gap-2 text-xs font-semibold text-indigo-200">
            <Navigation className="h-3.5 w-3.5" />
            Navigating…
          </div>
        )}
        {isError && (
          <div className="mb-1 flex items-center gap-1.5 text-xs font-bold">
            <AlertCircle className="h-3.5 w-3.5" /> Error
          </div>
        )}
        <p className="font-medium">{message.content}</p>
        {message.fileUrl && (
          <button
            type="button"
            onClick={() => void triggerCsvDownload(message.fileUrl!)}
            className="mt-2 inline-flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-700 transition hover:bg-emerald-100/70"
          >
            <Download className="h-3.5 w-3.5" />
            Download CSV
          </button>
        )}
        {message.timestamp && (
          <p className={`mt-1 text-right text-[10px] font-medium ${isUser ? "text-indigo-200" : "text-slate-400"}`}>
            {message.timestamp}
          </p>
        )}
      </div>
    </div>
  );
}

export default function ChatPage() {
  const navigate = useNavigate();
  const socketRef = useRef<WebSocket | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      role: "assistant",
      content: "Hi! I'm your AI assistant. Ask me to export reports, show analytics, or navigate to any section.",
      timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
    },
  ]);
  const [input, setInput] = useState("");
  const [connected, setConnected] = useState(false);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    const token = getAccessToken();
    if (!token) {
      toast.error("Please sign in again to use the AI assistant");
      return undefined;
    }

    const socket = new WebSocket(buildWsUrl(`/ws/ai-assistant/?token=${token}`));
    socketRef.current = socket;

    socket.onopen = () => setConnected(true);
    socket.onclose = () => setConnected(false);
    socket.onerror = () => {
      toast.error("AI assistant connection failed");
    };

    socket.onmessage = (event) => {
      try {
        const payload: AssistantPayload & { type?: string } = JSON.parse(event.data);
        if (payload.type === "session_status") return; // auth ack – ignore
        const ts = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

        const resolvedFileUrl =
          payload.action === "download" && payload.file_url ? resolveMediaUrl(payload.file_url) : undefined;

        setMessages((prev) => [
          ...prev,
          {
            role: "assistant",
            content: formatAssistantMessage(payload),
            type: payload.type,
            action: payload.action,
            fileUrl: resolvedFileUrl,
            timestamp: ts,
          },
        ]);

        if (payload.action === "navigate" && payload.url) {
          setTimeout(() => { void navigate(payload.url!); }, 800);
        }
        if (resolvedFileUrl) {
          void triggerCsvDownload(resolvedFileUrl);
        }
      } catch {
        // ignore malformed frames
      } finally {
        setSending(false);
      }
    };

    return () => socket.close();
  }, [navigate]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  function send(text?: string) {
    const command = (text || input).trim();
    if (!command || socketRef.current?.readyState !== WebSocket.OPEN) return;
    const ts = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    setMessages((prev) => [...prev, { role: "user", content: command, timestamp: ts }]);
    setInput("");
    setSending(true);
    socketRef.current.send(JSON.stringify({ command, assistant: "jarvis" }));
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      send();
    }
  }

  return (
    <div className="flex h-[calc(100vh-7rem)] flex-col overflow-hidden rounded-3xl border border-slate-100 bg-white shadow-[0_2px_12px_rgba(15,23,42,0.03)]">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-slate-100 bg-white px-6 py-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-indigo-50 text-[#4F6BF5]">
            <Bot className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-base font-bold tracking-tight text-slate-900">AI Assistant</h1>
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Ask for exports, analytics, or navigation help
            </p>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <Link
            to="/ai-notebook"
            className="hidden sm:inline-flex items-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
          >
            <Sparkles className="h-3.5 w-3.5" />
            Unified AI Notebook &amp; Agent
          </Link>
          <div className="flex items-center gap-2 rounded-full border border-slate-200/80 bg-slate-50/80 px-3 py-1 shadow-2xs">
            <span className={`h-2 w-2 rounded-full ${connected ? "bg-emerald-500 animate-pulse" : "bg-red-400"}`} />
            <span className="text-xs font-semibold text-slate-600">{connected ? "Connected" : "Disconnected"}</span>
          </div>
        </div>
      </div>

      {/* Messages */}
      <div className="flex-1 space-y-4 overflow-y-auto bg-[#f4f7fb]/70 p-6">
        {messages.map((msg, i) => (
          <MessageBubble key={i} message={msg} />
        ))}
        {sending && (
          <div className="flex gap-3">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-indigo-50 text-[#4F6BF5]">
              <Bot className="h-4 w-4" />
            </div>
            <div className="flex items-center gap-1.5 rounded-2xl border border-slate-100 bg-white px-4 py-3 shadow-2xs">
              {[0, 1, 2].map((i) => (
                <span
                  key={i}
                  className="h-1.5 w-1.5 animate-bounce rounded-full bg-[#4F6BF5]"
                  style={{ animationDelay: `${i * 0.15}s` }}
                />
              ))}
            </div>
          </div>
        )}
        <div ref={messagesEndRef} />
      </div>

      {/* Starter prompts */}
      <div className="border-t border-slate-100 bg-white px-6 py-3">
        <div className="flex flex-wrap gap-2">
          {STARTER_PROMPTS.map((prompt) => (
            <button
              key={prompt}
              type="button"
              onClick={() => send(prompt)}
              className="inline-flex items-center gap-1.5 rounded-full border border-slate-200/80 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-700 shadow-2xs transition hover:border-[#4F6BF5] hover:bg-indigo-50/50 hover:text-[#4F6BF5]"
            >
              <Sparkles className="h-3 w-3 text-[#4F6BF5]" />
              {prompt}
            </button>
          ))}
        </div>
      </div>

      {/* Input */}
      <div className="border-t border-slate-100 bg-white p-4">
        <div className="flex gap-3">
          <input
            ref={inputRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Try: Export business trends…"
            className="flex-1 rounded-full border border-slate-200/80 bg-slate-50/70 px-5 py-3 text-sm text-slate-800 placeholder:text-slate-400 shadow-2xs outline-none transition focus:border-[#4F6BF5] focus:bg-white focus:ring-4 focus:ring-[#4F6BF5]/10"
          />
          <button
            type="button"
            onClick={() => send()}
            disabled={!input.trim() || !connected || sending}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#4F6BF5] text-white shadow-md shadow-[#4F6BF5]/20 transition-all hover:bg-[#435CE6] disabled:opacity-40"
          >
            <Send className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );
}
