import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  CheckCircle2,
  Download,
  IndianRupee,
  MessageCircle,
  Plus,
  Truck,
  Users,
  X,
  BadgeCheck,
  History,
} from "lucide-react";
import { toast } from "sonner";
import Card from "../../components/Card";
import { useWhatsAppFeatureStatus, WhatsAppInDevBadge, WhatsAppInDevBanner } from "../../components/WhatsAppStatusBanner";
import api from "../../lib/api";
import { getTenantCacheKey, queryKeys, withQueryBoundary } from "../../lib/queryClient";
import { OrderStatusBadge, ProfitConfirmationModal } from "./BillManager";
import type {
  Bill,
  BillLineProgress,
  CostItem,
  InventoryItemRef,
  ShipmentRecord,
  StockMovement,
  WorkerAssignment,
} from "./types";

interface WorkerRef {
  id: string;
  name: string;
  is_active?: boolean;
}

function normalizeBillDetail(raw: Bill | null | undefined): Bill | null {
  if (!raw) return null;
  return {
    ...raw,
    lines: (raw.lines || []).map((l) => ({
      ...l,
      product_name: l.product_name || l.name || "",
    })),
  };
}

function OrderDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const tenantKey = getTenantCacheKey();
  const [confirmingProfit, setConfirmingProfit] = useState(false);

  const billQuery = useQuery({
    queryKey: queryKeys.bills.detail(tenantKey, id || ""),
    enabled: Boolean(id),
    queryFn: async () => {
      const res = await api.get<Bill | null>(`/bills/${id}/`);
      return normalizeBillDetail(res.data);
    },
  });

  const assignmentsQuery = useQuery({
    queryKey: queryKeys.bills.assignments(tenantKey, id || ""),
    enabled: Boolean(id),
    queryFn: async () => {
      const res = await api.get<WorkerAssignment[]>(`/bills/${id}/assignments/`);
      return Array.isArray(res.data) ? res.data : [];
    },
  });

  const workersQuery = useQuery({
    queryKey: queryKeys.workers.list(tenantKey),
    enabled: Boolean(id),
    queryFn: async () => {
      const res = await api.get<WorkerRef[]>("/workers/");
      return Array.isArray(res.data) ? res.data : [];
    },
  });

  const rawItemsQuery = useQuery({
    queryKey: queryKeys.inventory.items(tenantKey, "raw"),
    enabled: Boolean(id),
    queryFn: async () => {
      const res = await api.get<InventoryItemRef[]>("/inventory/raw/");
      return Array.isArray(res.data) ? res.data : [];
    },
  });

  const movementsQuery = useQuery({
    queryKey: [tenantKey, "bills", "movements", id || ""] as const,
    enabled: Boolean(id),
    queryFn: async () => {
      const res = await api.get<StockMovement[]>(`/inventory/movements?bill_id=${id}`);
      return Array.isArray(res.data) ? res.data : [];
    },
  });

  useEffect(() => {
    const err = billQuery.error as { response?: { data?: { detail?: string } } } | null;
    if (err) {
      toast.error(err?.response?.data?.detail ?? "Failed to load order");
    }
  }, [billQuery.error]);

  async function loadAll() {
    if (!id) return;
    await Promise.all([
      billQuery.refetch(),
      assignmentsQuery.refetch(),
      movementsQuery.refetch(),
    ]);
    void queryClient.invalidateQueries({ queryKey: queryKeys.bills.all(tenantKey) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.inventory.all(tenantKey) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard.all(tenantKey) });
  }

  const bill = billQuery.data ?? null;
  const assignments = assignmentsQuery.data ?? [];
  const workers = workersQuery.data ?? [];
  const rawItems = rawItemsQuery.data ?? [];
  const movements = movementsQuery.data ?? [];
  const loading = billQuery.isLoading;

  if (loading && !bill) {
    return <div className="p-8 text-center text-sm font-medium text-slate-400">Loading order…</div>;
  }
  if (!bill) {
    return <div className="p-8 text-center text-sm font-medium text-rose-500">Order not found.</div>;
  }

  return (
    <div className="space-y-6">
      <button
        type="button"
        onClick={() => navigate(`/bills/${bill.bill_type}`)}
        className="inline-flex items-center gap-2 text-sm font-semibold text-slate-500 transition-colors hover:text-[#4F6BF5]"
      >
        <ArrowLeft className="h-4 w-4" />
        Back to {bill.bill_type === "pakka" ? "Pakka" : "Kacha"} Bills
      </button>

      <OrderHeader bill={bill} />

      <ProductionSection
        bill={bill}
        assignments={assignments}
        workers={workers}
        rawItems={rawItems}
        onChanged={loadAll}
      />

      <ShipmentSection bill={bill} onChanged={loadAll} />

      <MovementHistorySection movements={movements} workers={workers} />

      <ProfitSection
        bill={bill}
        onConfirmProfit={() => setConfirmingProfit(true)}
      />

      <CostsPanel bill={bill} onChanged={loadAll} />

      {confirmingProfit && (
        <ProfitConfirmationModal
          bill={bill}
          onClose={() => setConfirmingProfit(false)}
          onConfirmed={(updated) => {
            if (id) {
              queryClient.setQueryData<Bill | null>(
                queryKeys.bills.detail(tenantKey, id),
                normalizeBillDetail(updated)
              );
            }
            void queryClient.invalidateQueries({ queryKey: queryKeys.bills.all(tenantKey) });
            void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard.all(tenantKey) });
            setConfirmingProfit(false);
          }}
        />
      )}
    </div>
  );
}

interface BillWhatsAppMessage {
  id: string;
  to_phone: string;
  provider_status: string;
  provider_message_id: string | null;
  failure_reason?: string | null;
  conversation_id?: string | null;
  created_at: string;
}

function OrderHeader({ bill }: { bill: Bill }) {
  const [downloading, setDownloading] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [showWhatsappModal, setShowWhatsappModal] = useState(false);
  const [recipientPhone, setRecipientPhone] = useState(bill.buyer?.phone || "");
  const [templateName, setTemplateName] = useState("");
  const [deliveryHistory, setDeliveryHistory] = useState<BillWhatsAppMessage[]>([]);
  const { isInDevelopment: isWhatsAppInDevelopment } = useWhatsAppFeatureStatus();

  useEffect(() => {
    setRecipientPhone(bill.buyer?.phone || "");
  }, [bill.buyer?.phone]);

  useEffect(() => {
    let active = true;
    api
      .get<BillWhatsAppMessage[]>(`/bills/${bill.id}/whatsapp/`)
      .then((res) => {
        if (active && Array.isArray(res.data)) {
          setDeliveryHistory(res.data);
        }
      })
      .catch(() => {
        // Optional delivery log fetch; keep UI responsive if offline
      });
    return () => {
      active = false;
    };
  }, [bill.id]);

  async function downloadPdf() {
    setDownloading(true);
    try {
      const response = await api.get(`/bills/${bill.id}/pdf/`, { responseType: "blob" });
      const url = window.URL.createObjectURL(new Blob([response.data], { type: "application/pdf" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `${bill.invoice_number}.pdf`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    } catch {
      toast.error("Failed to generate PDF");
    } finally {
      setDownloading(false);
    }
  }

  async function confirmSendWhatsapp(e: React.FormEvent) {
    e.preventDefault();
    const cleaned = recipientPhone.trim();
    if (!cleaned) {
      toast.error("Enter a valid WhatsApp recipient phone number");
      return;
    }
    setSharing(true);
    try {
      const res = await api.post<BillWhatsAppMessage & { status?: string; messageId?: string; providerMessageId?: string | null }>(
        `/bills/${bill.id}/whatsapp/`,
        {
          phoneNumber: cleaned,
          ...(templateName.trim() ? { template: templateName.trim() } : {}),
        }
      );
      toast.success(`Bill sent to ${cleaned} on WhatsApp`);
      setShowWhatsappModal(false);
      if (res.data?.messageId || res.data?.status) {
        setDeliveryHistory((prev) => [
          {
            id: res.data.messageId || `wa-${Date.now()}`,
            to_phone: cleaned,
            provider_status: res.data.status || "sent",
            provider_message_id: res.data.providerMessageId ?? null,
            conversation_id: res.data.conversation_id ?? null,
            created_at: new Date().toISOString(),
          },
          ...prev,
        ]);
      }
    } catch (err: unknown) {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      toast.error(detail ?? "Failed to send via WhatsApp");
    } finally {
      setSharing(false);
    }
  }

  const latestDelivery = deliveryHistory[0] ?? null;

  return (
    <Card className="p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl font-bold tracking-tight text-slate-900">{bill.invoice_number}</h1>
            <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-semibold uppercase tracking-wider text-slate-600">
              {bill.bill_type}
            </span>
            <OrderStatusBadge status={bill.order_status} />
            {latestDelivery && (
              <span
                className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                  latestDelivery.provider_status === "failed"
                    ? "bg-rose-50 text-rose-700"
                    : "bg-emerald-50 text-emerald-700"
                }`}
              >
                WhatsApp: {latestDelivery.provider_status}
              </span>
            )}
          </div>
          <p className="mt-1 text-sm font-medium text-slate-500">
            {bill.buyer?.name || "—"} {bill.buyer?.phone && `· ${bill.buyer.phone}`}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={downloadPdf}
            disabled={downloading}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 shadow-2xs transition hover:bg-slate-50 disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5" />
            PDF
          </button>
          <button
            type="button"
            onClick={() => setShowWhatsappModal(true)}
            disabled={sharing}
            title={
              isWhatsAppInDevelopment
                ? "WhatsApp delivery is currently in development"
                : "Send invoice via WhatsApp"
            }
            className={`inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-semibold shadow-2xs transition disabled:opacity-50 ${
              isWhatsAppInDevelopment
                ? "border-amber-200 bg-amber-50/70 text-amber-800 hover:bg-amber-100/70"
                : "border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100/60"
            }`}
          >
            <MessageCircle className="h-3.5 w-3.5" />
            WhatsApp
            {isWhatsAppInDevelopment && (
              <span className="rounded bg-amber-200/80 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-amber-900">
                In Dev
              </span>
            )}
          </button>
        </div>
      </div>

      {showWhatsappModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Send bill via WhatsApp"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-xl">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h2 className="text-base font-bold text-slate-900">Send Invoice via WhatsApp</h2>
                {isWhatsAppInDevelopment && <WhatsAppInDevBadge />}
              </div>
              <button
                type="button"
                aria-label="Close modal"
                onClick={() => setShowWhatsappModal(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {isWhatsAppInDevelopment && (
              <div className="mt-3">
                <WhatsAppInDevBanner
                  compact
                  title="WhatsApp Sharing — In Development"
                  description="Automated WhatsApp delivery is currently in development. Please use the PDF button to download and share this invoice directly."
                />
              </div>
            )}
            <p className="mt-1 text-xs text-slate-500">
              Confirm recipient and document before dispatching via your connected WhatsApp Business number.
            </p>
            <form onSubmit={confirmSendWhatsapp} className="mt-4 space-y-3">
              <div className="rounded-xl bg-slate-50 p-3 text-xs text-slate-700">
                <div><span className="font-semibold">Bill:</span> {bill.invoice_number}</div>
                <div><span className="font-semibold">Document:</span> {bill.invoice_number}.pdf</div>
                <div><span className="font-semibold">Customer:</span> {bill.buyer?.name || "—"}</div>
              </div>
              <div>
                <label htmlFor="wa-recipient-phone" className="block text-xs font-semibold text-slate-700">Recipient Phone Number</label>
                <input
                  id="wa-recipient-phone"
                  type="text"
                  disabled={isWhatsAppInDevelopment}
                  value={recipientPhone}
                  onChange={(e) => setRecipientPhone(e.target.value)}
                  placeholder="919876543210"
                  className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-[#4F6BF5] focus:outline-none disabled:cursor-not-allowed disabled:bg-slate-50"
                />
              </div>
              <div>
                <label htmlFor="wa-template-mode" className="block text-xs font-semibold text-slate-700">Delivery Mode / Template (optional)</label>
                <input
                  id="wa-template-mode"
                  type="text"
                  disabled={isWhatsAppInDevelopment}
                  value={templateName}
                  onChange={(e) => setTemplateName(e.target.value)}
                  placeholder="Default template (or 'document' inside 24h window)"
                  className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-[#4F6BF5] focus:outline-none disabled:cursor-not-allowed disabled:bg-slate-50"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowWhatsappModal(false)}
                  className="rounded-xl border border-slate-200 px-3.5 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={sharing || isWhatsAppInDevelopment}
                  className="rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {sharing ? "Sending..." : "Confirm & Send"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <MiniStat label="Grand Total" value={`₹${Number(bill.grand_total || 0).toLocaleString("en-IN")}`} />
        <MiniStat label="Received" value={`₹${Number(bill.amount_received || 0).toLocaleString("en-IN")}`} tone="emerald" />
        <MiniStat label="Balance Due" value={`₹${Number(bill.balance_due || 0).toLocaleString("en-IN")}`} tone="amber" />
        <MiniStat
          label="Profit"
          value={bill.profit_confirmed ? `₹${Number(bill.profit_confirmed_amount || 0).toLocaleString("en-IN")}` : "Not confirmed"}
          tone={bill.profit_confirmed ? "emerald" : "slate"}
        />
      </div>
    </Card>
  );
}

function MiniStat({ label, value, tone = "slate" }: { label: string; value: string; tone?: "slate" | "emerald" | "amber" }) {
  const toneClasses = {
    slate: "text-slate-900",
    emerald: "text-emerald-600",
    amber: "text-amber-600",
  };
  return (
    <div className="rounded-2xl border border-slate-100 bg-[#f4f7fb] p-4">
      <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">{label}</p>
      <p className={`mt-1.5 text-lg font-bold tracking-tight ${toneClasses[tone]}`}>{value}</p>
    </div>
  );
}

interface ProductionSectionProps {
  bill: Bill;
  assignments: WorkerAssignment[];
  workers: WorkerRef[];
  rawItems: InventoryItemRef[];
  onChanged: () => void;
}

function ProductionSection({ bill, assignments, workers, rawItems, onChanged }: ProductionSectionProps) {
  const [showAssignModal, setShowAssignModal] = useState(false);

  // Compute or extract line progress
  const lines: BillLineProgress[] =
    bill.lines && bill.lines.length > 0
      ? bill.lines.map((l) => {
          const matchingProd = (bill.products || []).find(
            (p) => (p.name || "").trim().toLowerCase() === (l.product_name || "").trim().toLowerCase()
          );
          return {
            ...l,
            unit: l.unit || matchingProd?.unit || "pcs",
          };
        })
      : (bill.products || []).map((p) => {
          const matchingAss = assignments.filter(
            (a) =>
              (a.material_name || "").trim().toLowerCase() === (p.name || "").trim().toLowerCase() &&
              a.status !== "cancelled"
          );
          const targeted = matchingAss.reduce((s, a) => s + Number(a.quantity || 0), 0);
          const produced = matchingAss.reduce(
            (s, a) => s + Number(a.produced_quantity ?? a.delivered_quantity ?? 0),
            0
          );
          const shipped = (bill.shipments || []).reduce((sum, sh) => {
            const shLine = (sh.items || []).find(
              (it) => it.product_name.trim().toLowerCase() === p.name.trim().toLowerCase()
            );
            return sum + (shLine?.quantity || 0);
          }, 0);
          return {
            product_name: p.name,
            unit: p.unit || "pcs",
            ordered: p.quantity,
            targeted,
            produced,
            shipped,
            ready_to_ship: Math.max(0, produced - shipped),
          };
        });

  return (
    <Card className="p-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-indigo-50 text-[#4F6BF5]">
            <Users className="h-4 w-4" />
          </div>
          <h2 className="text-base font-bold tracking-tight text-slate-900">Production</h2>
        </div>
        <div className="flex items-center gap-3">
          <p className="text-sm font-medium text-slate-500">
            Worker cost: <span className="font-bold text-slate-900">₹{Number(bill.worker_cost_total || 0).toLocaleString("en-IN")}</span>
          </p>
          <button
            type="button"
            onClick={() => setShowAssignModal(true)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#4F6BF5] px-4 py-2 text-xs font-semibold text-white shadow-sm shadow-[#4F6BF5]/20 transition hover:bg-[#435CE6]"
          >
            <Plus className="h-3.5 w-3.5" />
            Assign to Worker
          </button>
        </div>
      </div>

      {/* Production Table */}
      <div className="mt-4 overflow-x-auto">
        <table className="min-w-full text-left text-sm">
          <thead>
            <tr className="border-b border-slate-100 bg-slate-50/70 text-xs font-semibold uppercase tracking-wider text-slate-400">
              <th className="px-4 py-3.5">Product</th>
              <th className="px-4 py-3.5">Ordered</th>
              <th className="px-4 py-3.5">Targeted</th>
              <th className="px-4 py-3.5">Produced</th>
              <th className="px-4 py-3.5">Shipped</th>
              <th className="px-4 py-3.5">Ready to Ship</th>
              <th className="px-4 py-3.5">Progress</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100/70">
            {lines.map((line, idx) => {
              const producedPct = line.ordered > 0 ? Math.min(100, Math.round((line.produced / line.ordered) * 100)) : 0;
              const shippedPct = line.ordered > 0 ? Math.min(100, Math.round((line.shipped / line.ordered) * 100)) : 0;
              return (
                <tr key={idx} className="transition-colors hover:bg-slate-50/70">
                  <td className="px-4 py-3.5 font-semibold text-slate-900">{line.product_name}</td>
                  <td className="px-4 py-3.5 text-slate-700 font-medium">{line.ordered} {line.unit || "pcs"}</td>
                  <td className="px-4 py-3.5 text-slate-700 font-medium">{line.targeted} {line.unit || "pcs"}</td>
                  <td className="px-4 py-3.5 font-bold text-emerald-600">{line.produced} {line.unit || "pcs"}</td>
                  <td className="px-4 py-3.5 text-slate-700 font-medium">{line.shipped} {line.unit || "pcs"}</td>
                  <td className="px-4 py-3.5 font-bold text-[#4F6BF5]">{line.ready_to_ship} {line.unit || "pcs"}</td>
                  <td className="px-4 py-3.5">
                    <div className="w-36">
                      <div className="flex justify-between text-[10px] font-semibold text-slate-400 mb-1">
                        <span>P: {producedPct}%</span>
                        <span>S: {shippedPct}%</span>
                      </div>
                      <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                        <div
                          className="h-full bg-emerald-500 rounded-full transition-all duration-300"
                          style={{ width: `${producedPct}%` }}
                        />
                      </div>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Assignments Subsection */}
      <div className="mt-8">
        <h3 className="text-sm font-bold text-slate-800">Worker Material Assignments</h3>
        <p className="mt-0.5 text-xs font-medium text-slate-400">
          Raw materials issued, returned products chunks, and job status.
        </p>

        <div className="mt-4 space-y-3">
          {assignments.length === 0 && (
            <p className="rounded-2xl border border-dashed border-slate-200 p-8 text-center text-sm font-medium text-slate-400">
              No worker assignments yet for this order. Click "Assign to Worker" above to start production.
            </p>
          )}

          {assignments.map((assignment) => (
            <AssignmentRow
              key={assignment.id}
              assignment={assignment}
              onChanged={onChanged}
            />
          ))}
        </div>
      </div>

      {showAssignModal && (
        <AssignWorkerModal
          bill={bill}
          lines={lines}
          workers={workers}
          rawItems={rawItems}
          onClose={() => setShowAssignModal(false)}
          onAssigned={() => {
            setShowAssignModal(false);
            onChanged();
          }}
        />
      )}
    </Card>
  );
}

function AssignmentRow({
  assignment,
  onChanged,
}: {
  assignment: WorkerAssignment;
  onChanged: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [showIssueRaw, setShowIssueRaw] = useState(false);
  const [confirmingComplete, setConfirmingComplete] = useState(false);
  const [returnedRawInput, setReturnedRawInput] = useState("0");

  const isOpen = assignment.status === "open";
  const isCompleted = assignment.status === "completed";
  const isCancelled = assignment.status === "cancelled";
  const producedQty = Number(assignment.produced_quantity ?? assignment.delivered_quantity ?? 0);
  const canCancel = isOpen && producedQty === 0;
  const batches = assignment.batches || [];

  async function handleCancel() {
    try {
      await api.put(`/workers/materials/${assignment.id}/cancel/`);
      toast.success("Assignment cancelled; raw material returned to inventory");
      onChanged();
    } catch (err: unknown) {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      toast.error(detail ?? "Failed to cancel assignment");
    }
  }

  return (
    <div className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-2xs transition-all hover:border-slate-300">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <span className="font-bold text-slate-900">{assignment.worker_name || "Worker"}</span>
            <span className="text-slate-300">·</span>
            <span className="font-semibold text-slate-700">{assignment.material_name}</span>
            <span
              className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                isCompleted
                  ? "border border-emerald-200 bg-emerald-50 text-emerald-700"
                  : isCancelled
                  ? "border border-slate-200 bg-slate-100 text-slate-500"
                  : "border border-indigo-200 bg-indigo-50 text-[#4F6BF5]"
              }`}
            >
              {isCompleted ? "Completed" : isCancelled ? "Cancelled" : "Open"}
            </span>
          </div>
          <p className="mt-1 text-xs font-medium text-slate-400">
            {assignment.raw_item_name ? `Raw: ${assignment.raw_item_name} · ` : ""}
            Raw Issued: {assignment.raw_issued_quantity ?? assignment.quantity} · Raw Returned: {assignment.raw_returned_quantity ?? 0}
            {assignment.wastage_quantity !== undefined && ` · Wastage: ${assignment.wastage_quantity}`}
            {Number(assignment.price_per_unit || 0) > 0
              ? ` · Unit Cost: ₹${Number(assignment.price_per_unit).toLocaleString("en-IN")}`
              : " · Unit Cost: Unknown"}
          </p>
        </div>

        <div className="flex items-center gap-4 text-right">
          <div>
            <p className="text-sm font-bold text-slate-900">
              Produced {producedQty} / {assignment.quantity} {assignment.unit || "units"}
            </p>
            {assignment.wage_amount !== undefined && (
              <p className="text-xs font-medium text-slate-400">Wage: ₹{Number(assignment.wage_amount || 0).toLocaleString("en-IN")}</p>
            )}
          </div>
          <button
            type="button"
            onClick={() => setExpanded((c) => !c)}
            className="rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-600 shadow-2xs transition hover:bg-slate-50"
          >
            {expanded ? "Hide" : "Details"}
          </button>
        </div>
      </div>

      {expanded && (
        <div className="mt-4 space-y-3 border-t border-slate-100 pt-3">
          {batches.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-xs font-bold text-slate-700">Finished Output Chunks Handed In:</p>
              {batches.map((b, i) => (
                <div key={i} className="flex items-center justify-between rounded-xl bg-[#f4f7fb] px-3.5 py-2 text-xs">
                  <span className="font-semibold text-slate-700">Chunk {i + 1}: {b.quantity} finished items</span>
                  <span className="text-slate-400 font-medium">
                    {b.date ? String(b.date).slice(0, 10) : ""}
                    {b.notes ? ` · ${b.notes}` : ""}
                  </span>
                </div>
              ))}
            </div>
          )}

          {isOpen && (
            <div className="space-y-3">
              <AddBatchChunkForm assignmentId={assignment.id} onAdded={onChanged} />

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowIssueRaw((c) => !c)}
                  className="rounded-xl border border-indigo-200 bg-indigo-50 px-3.5 py-1.5 text-xs font-semibold text-[#4F6BF5] transition hover:bg-indigo-100/60"
                >
                  {showIssueRaw ? "Cancel Issue" : "+ Issue More Raw"}
                </button>

                {canCancel && (
                  <button
                    type="button"
                    onClick={handleCancel}
                    className="rounded-xl border border-rose-200 bg-white px-3.5 py-1.5 text-xs font-semibold text-rose-600 transition hover:bg-rose-50"
                  >
                    Cancel Assignment
                  </button>
                )}
              </div>

              {showIssueRaw && (
                <IssueMoreRawForm
                  assignmentId={assignment.id}
                  onIssued={() => {
                    setShowIssueRaw(false);
                    onChanged();
                  }}
                />
              )}

              <div>
                {!confirmingComplete ? (
                  <button
                    type="button"
                    onClick={() => setConfirmingComplete(true)}
                    className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-1.5 text-xs font-semibold text-emerald-700 transition hover:bg-emerald-100/60"
                  >
                    Mark Job Complete
                  </button>
                ) : (
                  <div className="rounded-2xl border border-emerald-200 bg-emerald-50/70 p-4 text-xs">
                    <p className="font-medium text-emerald-950">
                      Produced {producedQty} of {assignment.quantity} target units. Enter any unused raw material returned to restore to stock:
                    </p>
                    <div className="mt-2.5 flex items-center gap-2">
                      <input
                        type="number"
                        value={returnedRawInput}
                        onChange={(e) => setReturnedRawInput(e.target.value)}
                        placeholder="Raw returned"
                        className="w-32 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs shadow-2xs outline-none focus:border-emerald-500"
                      />
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            await api.put(`/workers/materials/${assignment.id}/complete/`, {
                              raw_returned_quantity: Number(returnedRawInput) || 0,
                            });
                            toast.success("Assignment completed");
                            setConfirmingComplete(false);
                            onChanged();
                          } catch (err: unknown) {
                            const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
                            toast.error(detail ?? "Failed to complete assignment");
                          }
                        }}
                        className="rounded-xl bg-emerald-600 px-4 py-1.5 text-xs font-semibold text-white shadow-xs hover:bg-emerald-500"
                      >
                        Confirm
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmingComplete(false)}
                        className="rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function AddBatchChunkForm({ assignmentId, onAdded }: { assignmentId: string; onAdded: () => void }) {
  const [quantity, setQuantity] = useState("");
  const [date, setDate] = useState("");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    const qty = Number(quantity);
    if (!qty || qty <= 0) {
      toast.error("Enter valid quantity produced");
      return;
    }
    setSaving(true);
    try {
      await api.post(`/workers/materials/${assignmentId}/batches/`, {
        quantity: qty,
        date: date || undefined,
        notes: notes.trim() || undefined,
      });
      toast.success(`Logged ${qty} produced`);
      setQuantity("");
      setNotes("");
      onAdded();
    } catch (err: unknown) {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      toast.error(detail ?? "Failed to record produced chunk");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={handleAdd} className="flex flex-wrap items-end gap-2.5 rounded-2xl border border-emerald-100 bg-emerald-50/50 p-3.5">
      <div className="w-32">
        <label className="text-[11px] font-semibold uppercase tracking-wider text-slate-600">
          <span>Batch Output</span>
          <input
            type="number"
            value={quantity}
            onChange={(e) => setQuantity(e.target.value)}
            placeholder="e.g. 10"
            className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs shadow-2xs outline-none focus:border-emerald-500"
          />
        </label>
      </div>
      <div className="w-36">
        <label className="text-[11px] font-semibold uppercase tracking-wider text-slate-600">
          <span>Date</span>
          <input
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs shadow-2xs outline-none focus:border-emerald-500"
          />
        </label>
      </div>
      <div className="min-w-[140px] flex-1">
        <label className="text-[11px] font-semibold uppercase tracking-wider text-slate-600">
          <span>Notes</span>
          <input
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Optional"
            className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs shadow-2xs outline-none focus:border-emerald-500"
          />
        </label>
      </div>
      <button
        type="submit"
        disabled={saving}
        className="rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-emerald-500 disabled:opacity-50"
      >
        {saving ? "Saving…" : "Hand In Output"}
      </button>
    </form>
  );
}

function IssueMoreRawForm({ assignmentId, onIssued }: { assignmentId: string; onIssued: () => void }) {
  const [quantity, setQuantity] = useState("");
  const [date, setDate] = useState("");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);

  async function handleIssue(e: React.FormEvent) {
    e.preventDefault();
    const qty = Number(quantity);
    if (!qty || qty <= 0) {
      toast.error("Enter raw quantity to issue");
      return;
    }
    setSaving(true);
    try {
      await api.post(`/workers/materials/${assignmentId}/issues/`, {
        quantity: qty,
        date: date || undefined,
        notes: notes.trim() || undefined,
      });
      toast.success(`Issued ${qty} raw material`);
      setQuantity("");
      setNotes("");
      onIssued();
    } catch (err: unknown) {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      toast.error(detail ?? "Failed to issue raw material");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={handleIssue} className="flex flex-wrap items-end gap-2.5 rounded-2xl border border-indigo-100 bg-indigo-50/50 p-3.5">
      <div className="w-32">
        <label className="text-[11px] font-semibold uppercase tracking-wider text-slate-600">
          <span>Raw Qty</span>
          <input
            type="number"
            value={quantity}
            onChange={(e) => setQuantity(e.target.value)}
            placeholder="e.g. 20"
            className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs shadow-2xs outline-none focus:border-[#4F6BF5]"
          />
        </label>
      </div>
      <div className="w-36">
        <label className="text-[11px] font-semibold uppercase tracking-wider text-slate-600">
          <span>Date</span>
          <input
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs shadow-2xs outline-none focus:border-[#4F6BF5]"
          />
        </label>
      </div>
      <div className="min-w-[140px] flex-1">
        <label className="text-[11px] font-semibold uppercase tracking-wider text-slate-600">
          <span>Notes</span>
          <input
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Optional"
            className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs shadow-2xs outline-none focus:border-[#4F6BF5]"
          />
        </label>
      </div>
      <button
        type="submit"
        disabled={saving}
        className="rounded-xl bg-[#4F6BF5] px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-[#435CE6] disabled:opacity-50"
      >
        {saving ? "Issuing…" : "Issue Raw"}
      </button>
    </form>
  );
}

interface AssignWorkerModalProps {
  bill: Bill;
  lines: BillLineProgress[];
  workers: WorkerRef[];
  rawItems: InventoryItemRef[];
  onClose: () => void;
  onAssigned: () => void;
}

function AssignWorkerModal({
  bill,
  lines,
  workers,
  rawItems,
  onClose,
  onAssigned,
}: AssignWorkerModalProps) {
  const activeWorkers = workers.filter((w) => w.is_active !== false);
  const initialRaw = rawItems[0];
  const [productName, setProductName] = useState(lines[0]?.product_name || "");
  const [workerId, setWorkerId] = useState(activeWorkers[0]?.id || "");
  const [rawItemId, setRawItemId] = useState(initialRaw?.id || "");
  const [targetQuantity, setTargetQuantity] = useState("");
  const [rawPerUnit, setRawPerUnit] = useState("1");
  const [issueQuantity, setIssueQuantity] = useState("");
  const [pricePerUnit, setPricePerUnit] = useState(
    initialRaw && Number(initialRaw.cost_price || 0) > 0 ? String(initialRaw.cost_price) : ""
  );
  const [wageAmount, setWageAmount] = useState("");
  const [date, setDate] = useState("");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);

  const selectedRawItem = rawItems.find((r) => r.id === rawItemId);

  function handleRawItemChange(nextId: string) {
    setRawItemId(nextId);
    const nextRaw = rawItems.find((r) => r.id === nextId);
    setPricePerUnit(nextRaw && Number(nextRaw.cost_price || 0) > 0 ? String(nextRaw.cost_price) : "");
  }

  async function handleAssign(e: React.FormEvent) {
    e.preventDefault();
    if (!productName) {
      toast.error("Select a product to produce");
      return;
    }
    if (!workerId) {
      toast.error("Select a worker");
      return;
    }
    if (!rawItemId) {
      toast.error("Select a raw material item");
      return;
    }
    const qty = Number(targetQuantity);
    if (!qty || qty <= 0) {
      toast.error("Enter a valid target quantity");
      return;
    }
    let parsedPricePerUnit: number | undefined;
    if (pricePerUnit.trim() !== "") {
      parsedPricePerUnit = Number(pricePerUnit);
      if (Number.isNaN(parsedPricePerUnit) || parsedPricePerUnit <= 0) {
        toast.error("Raw cost per unit must be greater than 0, or leave blank if unknown");
        return;
      }
    }
    setSaving(true);
    try {
      await api.post(`/workers/${workerId}/materials/`, {
        bill_id: bill.id,
        material_name: productName,
        raw_item_id: rawItemId,
        quantity: qty,
        raw_per_unit: Number(rawPerUnit) || 1,
        issue_quantity: issueQuantity === "" ? undefined : Number(issueQuantity),
        ...(parsedPricePerUnit !== undefined ? { price_per_unit: parsedPricePerUnit } : {}),
        wage_amount: Number(wageAmount) || 0,
        date: date || undefined,
        notes: notes.trim() || undefined,
      });
      toast.success("Worker assigned to production");
      onAssigned();
    } catch (err: unknown) {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      toast.error(detail ?? "Failed to assign work");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-xs">
      <div className="w-full max-w-lg rounded-3xl border border-slate-100 bg-white p-6 shadow-2xl">
        <div className="mb-4 flex items-center justify-between">
          <h3 className="text-base font-bold tracking-tight text-slate-900">Assign Work to Worker</h3>
          <button type="button" onClick={onClose} className="rounded-xl p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-600">
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleAssign} className="space-y-3.5 text-sm">
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-700">
              Product to Make *
              <select
                value={productName}
                onChange={(e) => setProductName(e.target.value)}
                className="mt-1 w-full rounded-xl border border-slate-200/80 bg-white px-3.5 py-2.5 text-sm text-slate-700 shadow-2xs outline-none transition focus:border-[#4F6BF5] focus:ring-4 focus:ring-[#4F6BF5]/10"
              >
                {lines.map((l, i) => (
                  <option key={i} value={l.product_name}>
                    {l.product_name} (Ordered: {l.ordered}, Targeted: {l.targeted})
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-700">
              Worker *
              <select
                value={workerId}
                onChange={(e) => setWorkerId(e.target.value)}
                disabled={activeWorkers.length === 0}
                className="mt-1 w-full rounded-xl border border-slate-200/80 bg-white px-3.5 py-2.5 text-sm text-slate-700 shadow-2xs outline-none transition focus:border-[#4F6BF5] focus:ring-4 focus:ring-[#4F6BF5]/10"
              >
                <option value="">{activeWorkers.length === 0 ? "No active workers" : "Select worker…"}</option>
                {activeWorkers.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
              {activeWorkers.length === 0 && (
                <p className="mt-1 text-xs font-medium text-rose-500">No active workers found. Please add or activate a worker first.</p>
              )}
            </label>
          </div>

          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-700">
              Raw Material Item *
              <select
                value={rawItemId}
                onChange={(e) => handleRawItemChange(e.target.value)}
                className="mt-1 w-full rounded-xl border border-slate-200/80 bg-white px-3.5 py-2.5 text-sm text-slate-700 shadow-2xs outline-none transition focus:border-[#4F6BF5] focus:ring-4 focus:ring-[#4F6BF5]/10"
              >
                <option value="">Select raw item…</option>
                {rawItems.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name} ({r.quantity} {r.unit} in stock · {Number(r.cost_price || 0) > 0 ? `₹${r.cost_price}/${r.unit}` : "Cost unknown"})
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-700">
                Raw Cost / Unit (₹)
                <input
                  type="number"
                  value={pricePerUnit}
                  onChange={(e) => setPricePerUnit(e.target.value)}
                  placeholder="Cost unknown"
                  className="mt-1 w-full rounded-xl border border-slate-200/80 bg-white px-3.5 py-2.5 text-sm text-slate-800 shadow-2xs outline-none transition focus:border-[#4F6BF5] focus:ring-4 focus:ring-[#4F6BF5]/10"
                />
              </label>
            </div>
            <div className="flex items-end pb-1">
              {selectedRawItem && !(Number(pricePerUnit) > 0) && (
                <p className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] font-medium text-amber-800">
                  Raw cost is unknown; profit preview will flag this material until cost is set.
                </p>
              )}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-700">
                Target Output Qty *
                <input
                  type="number"
                  value={targetQuantity}
                  onChange={(e) => setTargetQuantity(e.target.value)}
                  placeholder="e.g. 50"
                  className="mt-1 w-full rounded-xl border border-slate-200/80 bg-white px-3.5 py-2.5 text-sm text-slate-800 shadow-2xs outline-none transition focus:border-[#4F6BF5] focus:ring-4 focus:ring-[#4F6BF5]/10"
                />
              </label>
            </div>
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-700">
                Raw per Unit
                <input
                  type="number"
                  value={rawPerUnit}
                  onChange={(e) => setRawPerUnit(e.target.value)}
                  placeholder="1"
                  className="mt-1 w-full rounded-xl border border-slate-200/80 bg-white px-3.5 py-2.5 text-sm text-slate-800 shadow-2xs outline-none transition focus:border-[#4F6BF5] focus:ring-4 focus:ring-[#4F6BF5]/10"
                />
              </label>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-700">
                Raw to Issue (leave blank for whole)
                <input
                  type="number"
                  value={issueQuantity}
                  onChange={(e) => setIssueQuantity(e.target.value)}
                  placeholder="Optional"
                  className="mt-1 w-full rounded-xl border border-slate-200/80 bg-white px-3.5 py-2.5 text-sm text-slate-800 shadow-2xs outline-none transition focus:border-[#4F6BF5] focus:ring-4 focus:ring-[#4F6BF5]/10"
                />
              </label>
            </div>
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-700">
                Flat Wage (₹)
                <input
                  type="number"
                  value={wageAmount}
                  onChange={(e) => setWageAmount(e.target.value)}
                  placeholder="0"
                  className="mt-1 w-full rounded-xl border border-slate-200/80 bg-white px-3.5 py-2.5 text-sm text-slate-800 shadow-2xs outline-none transition focus:border-[#4F6BF5] focus:ring-4 focus:ring-[#4F6BF5]/10"
                />
              </label>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-700">
                Assignment Date
                <input
                  type="date"
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-slate-200/80 bg-white px-3.5 py-2.5 text-sm text-slate-800 shadow-2xs outline-none transition focus:border-[#4F6BF5] focus:ring-4 focus:ring-[#4F6BF5]/10"
                />
              </label>
            </div>
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-700">
                Notes
                <input
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Optional notes"
                  className="mt-1 w-full rounded-xl border border-slate-200/80 bg-white px-3.5 py-2.5 text-sm text-slate-800 shadow-2xs outline-none transition focus:border-[#4F6BF5] focus:ring-4 focus:ring-[#4F6BF5]/10"
                />
              </label>
            </div>
          </div>

          <div className="mt-6 flex justify-end gap-2.5 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs font-semibold text-slate-600 shadow-2xs transition hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || activeWorkers.length === 0}
              className="rounded-xl bg-[#4F6BF5] px-5 py-2.5 text-xs font-semibold text-white shadow-md shadow-[#4F6BF5]/20 transition hover:bg-[#435CE6] disabled:opacity-50"
            >
              {saving ? "Assigning…" : "Assign & Issue Raw"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function ShipmentSection({ bill, onChanged }: { bill: Bill; onChanged: () => void }) {
  const [showShipModal, setShowShipModal] = useState(false);
  const shipments = bill.shipments || [];

  return (
    <Card className="p-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-teal-50 text-teal-600">
            <Truck className="h-4 w-4" />
          </div>
          <h2 className="text-base font-bold tracking-tight text-slate-900">Shipments & Delivery</h2>
        </div>
        <button
          type="button"
          onClick={() => setShowShipModal(true)}
          className="inline-flex items-center gap-1.5 rounded-xl bg-teal-600 px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-teal-500"
        >
          <Truck className="h-3.5 w-3.5" />
          Record Shipment
        </button>
      </div>

      <div className="mt-4 space-y-2.5">
        {shipments.length === 0 && (
          <p className="rounded-2xl border border-dashed border-slate-200 p-8 text-center text-sm font-medium text-slate-400">
            No shipments logged yet. As products are finished by workers, you can dispatch them here.
          </p>
        )}

        {shipments.map((s: ShipmentRecord, idx: number) => (
          <div key={s.shipment_id || idx} className="rounded-2xl border border-slate-100 bg-[#f4f7fb] p-4">
            <div className="flex items-center justify-between">
              <div>
                <span className="font-bold text-slate-800">
                  Shipment #{idx + 1}
                </span>
                <span className="ml-2 text-xs font-medium text-slate-400">
                  {s.date ? String(s.date).slice(0, 10) : ""}
                </span>
                {s.notes && <p className="text-xs font-medium text-slate-500 mt-0.5">{s.notes}</p>}
              </div>
              <span className="rounded-full border border-emerald-200 bg-emerald-50 px-3 py-0.5 text-xs font-semibold text-emerald-700">
                Shipped
              </span>
            </div>
            <div className="mt-2.5 flex flex-wrap gap-2">
              {(s.items || []).map((it, i) => (
                <span key={i} className="rounded-lg bg-white border border-slate-200/80 px-2.5 py-1 text-xs font-medium text-slate-700 shadow-2xs">
                  {it.product_name}: <strong className="text-slate-900 font-bold">{it.quantity}</strong>
                </span>
              ))}
            </div>
          </div>
        ))}
      </div>

      {showShipModal && (
        <RecordShipmentModal
          bill={bill}
          onClose={() => setShowShipModal(false)}
          onShipped={() => {
            setShowShipModal(false);
            onChanged();
          }}
        />
      )}
    </Card>
  );
}

function RecordShipmentModal({
  bill,
  onClose,
  onShipped,
}: {
  bill: Bill;
  onClose: () => void;
  onShipped: () => void;
}) {
  const [shipAll, setShipAll] = useState(false);
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [date, setDate] = useState("");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);

  const lines = bill.lines || [];

  async function handleShip(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      if (shipAll) {
        await api.post(`/bills/${bill.id}/shipments/`, {
          ship_all: true,
          date: date || undefined,
          notes: notes.trim() || undefined,
        });
      } else {
        const items = Object.entries(quantities)
          .filter(([, qty]) => qty > 0)
          .map(([product_name, quantity]) => ({ product_name, quantity }));

        if (items.length === 0) {
          toast.error("Enter at least one quantity or check Ship All Ready");
          setSaving(false);
          return;
        }

        await api.post(`/bills/${bill.id}/shipments/`, {
          items,
          date: date || undefined,
          notes: notes.trim() || undefined,
        });
      }

      toast.success("Shipment recorded; finished goods stock deducted");
      onShipped();
    } catch (err: unknown) {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      toast.error(detail ?? "Failed to record shipment");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-xs">
      <div className="w-full max-w-md rounded-3xl border border-slate-100 bg-white p-6 shadow-2xl">
        <div className="mb-4 flex items-center justify-between">
          <h3 className="text-base font-bold tracking-tight text-slate-900">Record Dispatch / Shipment</h3>
          <button type="button" onClick={onClose} className="rounded-xl p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-600">
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleShip} className="space-y-4 text-sm">
          <div className="rounded-2xl border border-teal-100 bg-teal-50/60 p-4">
            <label className="flex items-center gap-2 font-semibold text-teal-900 cursor-pointer">
              <input
                type="checkbox"
                checked={shipAll}
                onChange={(e) => setShipAll(e.target.checked)}
                className="h-4 w-4 rounded text-teal-600 accent-teal-600"
              />
              Ship All Ready Quantities
            </label>
            <p className="mt-1 text-xs font-medium text-teal-700">
              Dispatches everything produced and in stock for this order in one action.
            </p>
          </div>

          {!shipAll && (
            <div className="space-y-2">
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">Enter Quantities to Dispatch:</p>
              {lines.map((l, i) => (
                <div key={i} className="flex items-center justify-between rounded-xl border border-slate-100 bg-[#f8fafc] p-3">
                  <div>
                    <p className="font-semibold text-slate-800">{l.product_name}</p>
                    <p className="text-xs font-medium text-slate-400">Ready to ship: {l.ready_to_ship}</p>
                  </div>
                  <input
                    type="number"
                    min="0"
                    max={l.ready_to_ship}
                    value={quantities[l.product_name] || ""}
                    onChange={(e) =>
                      setQuantities({ ...quantities, [l.product_name]: Number(e.target.value) || 0 })
                    }
                    placeholder="0"
                    className="w-24 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-right text-xs font-semibold shadow-2xs outline-none focus:border-teal-500"
                  />
                </div>
              ))}
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-700">
              Shipment Date
              <input
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="mt-1 w-full rounded-xl border border-slate-200/80 bg-white px-3.5 py-2.5 text-xs shadow-2xs outline-none focus:border-teal-500"
              />
            </label>
          </div>

          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-700">
              Notes
              <input
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="e.g. Courier tracking # or driver details"
                className="mt-1 w-full rounded-xl border border-slate-200/80 bg-white px-3.5 py-2.5 text-xs shadow-2xs outline-none focus:border-teal-500"
              />
            </label>
          </div>

          <div className="mt-6 flex justify-end gap-2.5 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs font-semibold text-slate-600 shadow-2xs transition hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-xl bg-teal-600 px-5 py-2.5 text-xs font-semibold text-white shadow-sm hover:bg-teal-500 disabled:opacity-50"
            >
              {saving ? "Recording…" : "Confirm Shipment"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function ProfitSection({
  bill,
  onConfirmProfit,
}: {
  bill: Bill;
  onConfirmProfit: () => void;
}) {
  const isEligible = bill.order_status === "shipped" || bill.order_status === "closed";

  return (
    <Card className="p-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600">
            <BadgeCheck className="h-4 w-4" />
          </div>
          <h2 className="text-base font-bold tracking-tight text-slate-900">Profit Confirmation</h2>
        </div>

        <div>
          {bill.profit_confirmed ? (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3.5 py-1 text-xs font-semibold text-emerald-700">
              <CheckCircle2 className="h-3.5 w-3.5" />
              Profit Confirmed: ₹{Number(bill.profit_confirmed_amount || 0).toLocaleString("en-IN")}
            </span>
          ) : isEligible ? (
            <button
              type="button"
              onClick={onConfirmProfit}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-emerald-500"
            >
              <BadgeCheck className="h-3.5 w-3.5" />
              Confirm Profit
            </button>
          ) : (
            <span className="text-xs font-medium text-slate-400 italic">
              Profit can be confirmed once all items are shipped
            </span>
          )}
        </div>
      </div>

      <div className="mt-4 text-xs font-medium text-slate-500">
        {!bill.profit_confirmed && !isEligible && (
          <p className="rounded-2xl border border-slate-100 bg-[#f4f7fb] p-4 leading-relaxed">
            In the order-first workflow, profit calculation incorporates actual raw material consumed, final worker wages, and logged transit expenses. This order is currently <strong>{bill.order_status}</strong> and can be locked once fully shipped.
          </p>
        )}
      </div>
    </Card>
  );
}

function CostsPanel({ bill, onChanged }: { bill: Bill; onChanged: () => void }) {
  return (
    <Card className="p-6">
      <div className="flex items-center gap-2.5">
        <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-amber-50 text-amber-600">
          <IndianRupee className="h-4 w-4" />
        </div>
        <h2 className="text-base font-bold tracking-tight text-slate-900">Order Costs</h2>
      </div>

      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <CostLog
          title="Transportation"
          total={bill.transportation_cost_total}
          entries={bill.transportation_costs}
          onAdd={async (amount, notes) => {
            await api.post(`/bills/${bill.id}/transportation-cost/`, { amount, notes });
            onChanged();
          }}
        />
        <CostLog
          title="Miscellaneous"
          total={bill.misc_cost_total}
          entries={bill.misc_costs}
          onAdd={async (amount, notes) => {
            await api.post(`/bills/${bill.id}/misc-cost/`, { amount, notes });
            onChanged();
          }}
        />
      </div>
    </Card>
  );
}

interface CostLogProps {
  title: string;
  total?: number;
  entries?: CostItem[];
  onAdd: (amount: number, notes?: string) => Promise<void>;
}

function CostLog({ title, total, entries, onAdd }: CostLogProps) {
  const [amount, setAmount] = useState("");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);

  async function handleAdd(event: React.FormEvent) {
    event.preventDefault();
    const value = Number(amount);
    if (!value || value <= 0) {
      toast.error("Enter a valid amount");
      return;
    }
    setSaving(true);
    try {
      await onAdd(value, notes);
      toast.success(`${title} cost logged`);
      setAmount("");
      setNotes("");
    } catch (err: unknown) {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      toast.error(detail ?? `Failed to log ${title.toLowerCase()} cost`);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="rounded-2xl border border-slate-100 bg-[#f8fafc] p-4.5">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-bold text-slate-800">{title}</h3>
        <span className="text-sm font-bold text-slate-900">₹{Number(total || 0).toLocaleString("en-IN")}</span>
      </div>
      <form onSubmit={handleAdd} className="mt-3.5 flex flex-wrap items-end gap-2">
        <div className="w-28">
          <input
            type="number"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder="₹"
            className="w-full rounded-xl border border-slate-200/80 bg-white px-3 py-2 text-xs shadow-2xs outline-none transition focus:border-[#4F6BF5]"
          />
        </div>
        <div className="min-w-[120px] flex-1">
          <input
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Notes (optional)"
            className="w-full rounded-xl border border-slate-200/80 bg-white px-3 py-2 text-xs shadow-2xs outline-none transition focus:border-[#4F6BF5]"
          />
        </div>
        <button
          type="submit"
          disabled={saving}
          className="rounded-xl bg-[#4F6BF5] px-4 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-[#435CE6] disabled:opacity-50"
        >
          Add
        </button>
      </form>
      <div className="mt-3.5 space-y-1.5">
        {(entries || []).map((entry, index) => (
          <div key={index} className="flex items-center justify-between rounded-lg bg-white border border-slate-100 px-3 py-1.5 text-xs text-slate-600 shadow-2xs">
            <span className="font-semibold text-slate-800">
              ₹{Number(entry.amount || 0).toLocaleString("en-IN")}
              {entry.notes ? ` · ${entry.notes}` : ""}
            </span>
            <span className="text-slate-400 font-medium">{entry.date ? String(entry.date).slice(0, 10) : ""}</span>
          </div>
        ))}
        {(!entries || entries.length === 0) && <p className="text-xs font-medium text-slate-400 py-1">No entries yet.</p>}
      </div>
    </div>
  );
}

function MovementHistorySection({
  movements,
  workers = [],
}: {
  movements: StockMovement[];
  workers?: WorkerRef[];
}) {
  const typeLabels: Record<string, { label: string; tone: string }> = {
    raw_issue: { label: "Raw Issue", tone: "bg-indigo-50 text-[#4F6BF5] border-indigo-200" },
    raw_return: { label: "Raw Return", tone: "bg-amber-50 text-amber-700 border-amber-200" },
    production_in: { label: "Production In", tone: "bg-emerald-50 text-emerald-700 border-emerald-200" },
    shipment_out: { label: "Shipment Out", tone: "bg-purple-50 text-purple-700 border-purple-200" },
  };

  return (
    <Card className="p-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-purple-50 text-purple-600">
            <History className="h-4 w-4" />
          </div>
          <h2 className="text-base font-bold tracking-tight text-slate-900">Movement History</h2>
        </div>
        <span className="text-xs font-semibold text-slate-400">
          {movements.length} {movements.length === 1 ? "movement" : "movements"} recorded
        </span>
      </div>

      {movements.length === 0 ? (
        <p className="mt-4 rounded-2xl border border-dashed border-slate-200 p-8 text-center text-sm font-medium text-slate-400">
          No stock movements recorded for this order yet.
        </p>
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="min-w-full text-left text-sm">
            <thead>
              <tr className="border-b border-slate-100 bg-slate-50/70 text-xs font-semibold uppercase tracking-wider text-slate-400">
                <th className="px-4 py-3.5">Date</th>
                <th className="px-4 py-3.5">Type</th>
                <th className="px-4 py-3.5">Item</th>
                <th className="px-4 py-3.5">Quantity</th>
                <th className="px-4 py-3.5">Worker / Details</th>
                <th className="px-4 py-3.5">Notes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100/70">
              {movements.map((m) => {
                const typeInfo = typeLabels[m.type] || {
                  label: m.type,
                  tone: "bg-slate-50 text-slate-700 border-slate-200",
                };
                const workerName = m.worker_id
                  ? workers.find((w) => w.id === m.worker_id)?.name || m.worker_id
                  : null;
                return (
                  <tr key={m.id} className="transition-colors hover:bg-slate-50/70">
                    <td className="px-4 py-3.5 text-xs font-medium text-slate-500 whitespace-nowrap">
                      {m.date ? new Date(m.date).toLocaleDateString() : "—"}
                    </td>
                    <td className="px-4 py-3.5 whitespace-nowrap">
                      <span
                        className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${typeInfo.tone}`}
                      >
                        {typeInfo.label}
                      </span>
                    </td>
                    <td className="px-4 py-3.5 font-bold text-slate-900">{m.item_name}</td>
                    <td className="px-4 py-3.5 font-bold text-slate-800">{m.quantity}</td>
                    <td className="px-4 py-3.5 text-slate-600 font-medium">
                      {workerName ? `Worker: ${workerName}` : "—"}
                    </td>
                    <td className="px-4 py-3.5 text-xs text-slate-400 font-medium">{m.notes || "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

const WrappedOrderDetailPage = withQueryBoundary(OrderDetailPage);
export default WrappedOrderDetailPage;
