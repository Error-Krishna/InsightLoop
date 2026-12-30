import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle, RefreshCw, ScrollText, Search } from "lucide-react";
import Card from "../../components/Card";
import api from "../../lib/api";
import { getTenantCacheKey, queryKeys, withQueryBoundary } from "../../lib/queryClient";

interface AuditLogEntry {
  id: string;
  actor_user_id: string | null;
  actor_email: string;
  actor_name: string | null;
  action: string;
  module: string;
  entity_type: string;
  entity_id: string | null;
  previous_values: Record<string, unknown> | null;
  new_values: Record<string, unknown> | null;
  request_id: string | null;
  ip_address: string | null;
  created_at: string;
}

function AuditLogsPage() {
  const tenantKey = getTenantCacheKey();
  const [search, setSearch] = useState("");
  const [moduleFilter, setModuleFilter] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const logsQuery = useQuery({
    queryKey: queryKeys.audit.list(tenantKey, { search, moduleFilter }),
    queryFn: async () => {
      const params = new URLSearchParams();
      if (search.trim()) params.set("search", search.trim());
      if (moduleFilter) params.set("module", moduleFilter);
      params.set("limit", "100");
      const { data } = await api.get<{ total: number; items: AuditLogEntry[] }>(
        `/audit-logs/?${params.toString()}`
      );
      return data;
    },
  });

  const items = logsQuery.data?.items ?? [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Audit Trail</h1>
          <p className="text-xs text-slate-500">
            Append-only immutable history of authentication, RBAC, financial, approval, and operational events.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void logsQuery.refetch()}
          className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
        >
          <RefreshCw className="h-3.5 w-3.5" /> Refresh
        </button>
      </div>

      <Card className="p-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search actor, action, entity ID..."
              className="w-full rounded-xl border border-slate-200 pl-9 pr-3 py-2 text-sm"
            />
          </div>
          <select
            value={moduleFilter}
            onChange={(e) => setModuleFilter(e.target.value)}
            className="rounded-xl border border-slate-200 px-3 py-2 text-sm text-slate-700"
          >
            <option value="">All Modules</option>
            <option value="users">Users & Auth</option>
            <option value="roles">Roles</option>
            <option value="bills">Bills</option>
            <option value="invoices">Invoices</option>
            <option value="payments">Payments</option>
            <option value="financial_ledger">Financial Ledger</option>
            <option value="inventory">Inventory</option>
            <option value="warehouses">Warehouses</option>
            <option value="workers">Workers</option>
            <option value="production">Production</option>
            <option value="payroll">Payroll</option>
            <option value="approvals">Approvals</option>
            <option value="company_profile">Company Profile</option>
            <option value="settings">Settings</option>
          </select>
        </div>
      </Card>

      {logsQuery.isError && (
        <div className="flex items-center gap-2 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          <AlertCircle className="h-4 w-4" />
          Unable to load audit logs. Ensure your role grants audit log viewing permissions.
        </div>
      )}

      <Card className="overflow-hidden p-0">
        {logsQuery.isLoading ? (
          <div className="p-8 text-center text-sm text-slate-500">Loading audit events...</div>
        ) : items.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">
            <ScrollText className="mx-auto mb-2 h-8 w-8 text-slate-300" />
            No audit events matched the current filter.
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {items.map((item) => {
              const expanded = expandedId === item.id;
              return (
                <div key={item.id} className="p-4 hover:bg-slate-50/70">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-lg bg-indigo-50 px-2.5 py-0.5 text-[11px] font-bold text-indigo-700">
                        {item.action}
                      </span>
                      <span className="rounded-lg bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                        {item.module}
                      </span>
                      <span className="text-xs font-semibold text-slate-900">
                        {item.entity_type}
                        {item.entity_id ? ` #${item.entity_id}` : ""}
                      </span>
                    </div>
                    <div className="flex items-center gap-3 text-xs text-slate-500">
                      <span>{item.actor_name || item.actor_email}</span>
                      <span>{new Date(item.created_at).toLocaleString()}</span>
                      <button
                        type="button"
                        onClick={() => setExpandedId(expanded ? null : item.id)}
                        className="font-semibold text-indigo-600 hover:text-indigo-700"
                      >
                        {expanded ? "Hide Diff" : "Details"}
                      </button>
                    </div>
                  </div>
                  {expanded && (
                    <div className="mt-3 grid gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-3 text-xs sm:grid-cols-2">
                      <div>
                        <p className="font-bold text-slate-600 mb-1">Previous Values</p>
                        <pre className="overflow-x-auto rounded-lg bg-white p-2 text-[11px] text-slate-700">
                          {JSON.stringify(item.previous_values, null, 2)}
                        </pre>
                      </div>
                      <div>
                        <p className="font-bold text-slate-600 mb-1">New Values</p>
                        <pre className="overflow-x-auto rounded-lg bg-white p-2 text-[11px] text-slate-700">
                          {JSON.stringify(item.new_values, null, 2)}
                        </pre>
                      </div>
                      <p className="sm:col-span-2 text-[11px] text-slate-400">
                        Actor Email: {item.actor_email} · Request ID: {item.request_id || "—"} · IP: {item.ip_address || "—"}
                      </p>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </Card>
    </div>
  );
}

export default withQueryBoundary(AuditLogsPage);
