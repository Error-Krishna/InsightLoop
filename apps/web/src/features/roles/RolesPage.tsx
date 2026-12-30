import React, { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ACTION_LABELS,
  makePermissionKey,
  MODULE_LABELS,
  RBAC_ACTIONS,
  RBAC_MODULES,
  type PermissionCombinationMode,
  type PermissionKey,
} from "@insightloop/shared";
import { AlertTriangle, Plus, Save, ShieldCheck, Trash2 } from "lucide-react";
import { toast } from "sonner";
import Card from "../../components/Card";
import api from "../../lib/api";
import { getCurrentUser, userHasPermission } from "../../lib/auth";
import { getTenantCacheKey, queryKeys, withQueryBoundary } from "../../lib/queryClient";

interface RoleRow {
  id: string;
  slug: string;
  name: string;
  description: string;
  permissions: PermissionKey[];
  is_system: boolean;
  is_active: boolean;
  assigned_user_count?: number;
}

interface SecurityPolicyState {
  permission_combination_mode: PermissionCombinationMode;
  require_2fa_for_owners: boolean;
  require_2fa_for_all: boolean;
  max_failed_login_attempts: number;
  lockout_duration_minutes: number;
  session_idle_timeout_minutes: number;
}

function RolesPage() {
  const queryClient = useQueryClient();
  const tenantKey = getTenantCacheKey();
  const currentUser = getCurrentUser();
  const isOwner = Boolean(
    currentUser?.is_owner || currentUser?.role === "owner" || currentUser?.roles?.includes("owner")
  );
  const canCreate = userHasPermission("roles.create");
  const canEdit = userHasPermission("roles.edit");
  const canDelete = userHasPermission("roles.delete");

  const [selectedRoleId, setSelectedRoleId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");
  const [draftDesc, setDraftDesc] = useState("");
  const [draftPerms, setDraftPerms] = useState<Set<PermissionKey>>(new Set());
  const [draftActive, setDraftActive] = useState(true);
  const [isCreating, setIsCreating] = useState(false);
  const [saving, setSaving] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<RoleRow | null>(null);
  const [reassignRoleId, setReassignRoleId] = useState<string>("");

  const rolesQuery = useQuery({
    queryKey: queryKeys.roles.list(tenantKey),
    queryFn: async () => {
      const { data } = await api.get<RoleRow[]>("/roles/");
      return data;
    },
  });

  const securityQuery = useQuery({
    queryKey: queryKeys.roles.security(tenantKey),
    queryFn: async () => {
      const { data } = await api.get<SecurityPolicyState>("/roles/security-settings/");
      return data;
    },
  });

  const roles = rolesQuery.data ?? [];
  const activeRole = roles.find((r) => r.id === selectedRoleId) ?? null;

  function selectRole(r: RoleRow) {
    setIsCreating(false);
    setSelectedRoleId(r.id);
    setDraftName(r.name);
    setDraftDesc(r.description);
    setDraftPerms(new Set(r.permissions));
    setDraftActive(r.is_active);
  }

  function startNewRole() {
    setSelectedRoleId(null);
    setIsCreating(true);
    setDraftName("");
    setDraftDesc("");
    setDraftPerms(new Set(["dashboard.view"]));
    setDraftActive(true);
  }

  function togglePerm(key: PermissionKey) {
    setDraftPerms((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function toggleModuleAll(mod: (typeof RBAC_MODULES)[number]) {
    const keys = RBAC_ACTIONS.map((a) => makePermissionKey(mod, a));
    const allChecked = keys.every((k) => draftPerms.has(k));
    setDraftPerms((prev) => {
      const next = new Set(prev);
      for (const k of keys) {
        if (allChecked) next.delete(k);
        else next.add(k);
      }
      return next;
    });
  }

  async function handleSaveRole(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const permissions = Array.from(draftPerms);
      if (isCreating) {
        const { data } = await api.post<RoleRow>("/roles/", {
          name: draftName,
          description: draftDesc,
          permissions,
          is_active: draftActive,
        });
        toast.success(`Role "${data.name}" created`);
        setIsCreating(false);
        setSelectedRoleId(data.id);
      } else if (activeRole) {
        await api.patch(`/roles/${activeRole.id}/`, {
          name: draftName,
          description: draftDesc,
          permissions,
          is_active: draftActive,
        });
        toast.success(`Role "${draftName}" updated`);
      }
      void queryClient.invalidateQueries({ queryKey: queryKeys.roles.all(tenantKey) });
    } catch (err: unknown) {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      toast.error(detail ?? "Failed to save role");
    } finally {
      setSaving(false);
    }
  }

  async function confirmDeleteRole() {
    if (!deleteTarget) return;
    try {
      if (reassignRoleId) {
        await api.delete(`/roles/${deleteTarget.id}/?reassign_role_id=${encodeURIComponent(reassignRoleId)}`);
      } else {
        await api.delete(`/roles/${deleteTarget.id}/?force=true`);
      }
      toast.success(`Role "${deleteTarget.name}" deleted`);
      if (selectedRoleId === deleteTarget.id) setSelectedRoleId(null);
      setDeleteTarget(null);
      setReassignRoleId("");
      void queryClient.invalidateQueries({ queryKey: queryKeys.roles.all(tenantKey) });
    } catch (err: unknown) {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      toast.error(detail ?? "Failed to delete role");
    }
  }

  async function updateCombinationMode(mode: PermissionCombinationMode) {
    try {
      await api.put("/roles/security-settings/", { permission_combination_mode: mode });
      toast.success(`Multi-role combination mode set to ${mode.toUpperCase()}`);
      void queryClient.invalidateQueries({ queryKey: queryKeys.roles.security(tenantKey) });
    } catch (err: unknown) {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      toast.error(detail ?? "Failed to update security setting");
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Roles & Permissions</h1>
          <p className="text-xs text-slate-500">
            Configure default and custom roles across all 23 business modules. Multiple roles combine via{" "}
            <strong>{(securityQuery.data?.permission_combination_mode ?? "union").toUpperCase()}</strong>.
          </p>
        </div>
        {canCreate && (
          <button
            type="button"
            onClick={startNewRole}
            className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-indigo-700"
          >
            <Plus className="h-4 w-4" />
            Create Custom Role
          </button>
        )}
      </div>

      {isOwner && securityQuery.data && (
        <Card className="p-5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
                <ShieldCheck className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-sm font-bold text-slate-900">
                  Multi-Role Permission Strategy
                </h2>
                <p className="text-xs text-slate-500">
                  Default is <strong>Union</strong> (additive across assigned roles). Intersection grants only permissions present in all assigned roles.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              {(["union", "intersection"] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => void updateCombinationMode(mode)}
                  className={`rounded-xl px-3.5 py-1.5 text-xs font-semibold capitalize ${
                    securityQuery.data.permission_combination_mode === mode
                      ? "bg-indigo-600 text-white"
                      : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                  }`}
                >
                  {mode}
                </button>
              ))}
            </div>
          </div>
        </Card>
      )}

      <div className="grid gap-6 lg:grid-cols-12">
        <Card className="lg:col-span-4 p-4 space-y-2">
          <h2 className="px-2 text-xs font-bold uppercase tracking-wider text-slate-400">
            Configured Roles ({roles.length})
          </h2>
          {rolesQuery.isLoading ? (
            <p className="p-3 text-sm text-slate-500">Loading roles...</p>
          ) : roles.length === 0 ? (
            <p className="p-3 text-sm text-slate-500">No roles configured.</p>
          ) : (
            roles.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => selectRole(r)}
                className={`w-full rounded-2xl border p-3.5 text-left transition ${
                  selectedRoleId === r.id && !isCreating
                    ? "border-indigo-300 bg-indigo-50/70"
                    : "border-slate-200/70 bg-white hover:bg-slate-50"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-sm text-slate-900">{r.name}</span>
                  <div className="flex items-center gap-1.5">
                    {r.is_system && (
                      <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-600">
                        Default
                      </span>
                    )}
                    {!r.is_active && (
                      <span className="rounded-full bg-rose-50 px-2 py-0.5 text-[10px] font-semibold text-rose-700">
                        Inactive
                      </span>
                    )}
                  </div>
                </div>
                <p className="mt-1 text-xs text-slate-500 line-clamp-2">{r.description}</p>
                <p className="mt-2 text-[11px] font-medium text-indigo-600">
                  {r.permissions.length} permissions · {r.assigned_user_count ?? 0} user(s)
                </p>
              </button>
            ))
          )}
        </Card>

        <Card className="lg:col-span-8 p-6">
          {!activeRole && !isCreating ? (
            <div className="py-16 text-center text-sm text-slate-500">
              Select a role on the left to inspect or customize its permission matrix, or create a new custom role.
            </div>
          ) : (
            <form onSubmit={handleSaveRole} className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
                <div>
                  <h2 className="text-lg font-bold text-slate-900">
                    {isCreating ? "New Custom Role" : `Editing Role: ${activeRole?.name}`}
                  </h2>
                  {activeRole && (activeRole.assigned_user_count ?? 0) > 0 && (
                    <p className="mt-0.5 text-xs text-amber-700">
                      Warning: {activeRole.assigned_user_count} active staff assignment(s) will update immediately when saved.
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  {!isCreating && activeRole && !activeRole.is_system && canDelete && (
                    <button
                      type="button"
                      onClick={() => setDeleteTarget(activeRole)}
                      className="inline-flex items-center gap-1 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100"
                    >
                      <Trash2 className="h-3.5 w-3.5" /> Delete
                    </button>
                  )}
                  {(isCreating ? canCreate : canEdit) && (
                    <button
                      type="submit"
                      disabled={saving}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-60"
                    >
                      <Save className="h-3.5 w-3.5" /> {saving ? "Saving..." : "Save Role"}
                    </button>
                  )}
                </div>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <label className="text-xs font-semibold text-slate-600">
                  Role Name *
                  <input
                    type="text"
                    required
                    value={draftName}
                    onChange={(e) => setDraftName(e.target.value)}
                    className="mt-1 block w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                  />
                </label>
                <label className="flex items-center gap-2 pt-5 text-xs font-semibold text-slate-700">
                  <input
                    type="checkbox"
                    checked={draftActive}
                    disabled={activeRole?.slug === "owner"}
                    onChange={(e) => setDraftActive(e.target.checked)}
                  />
                  Role is Active
                </label>
                <label className="text-xs font-semibold text-slate-600 sm:col-span-2">
                  Description
                  <input
                    type="text"
                    value={draftDesc}
                    onChange={(e) => setDraftDesc(e.target.value)}
                    className="mt-1 block w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                  />
                </label>
              </div>

              <div className="overflow-x-auto rounded-2xl border border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-bold uppercase text-slate-500">
                    <tr>
                      <th className="px-4 py-2.5">Module</th>
                      {RBAC_ACTIONS.map((act) => (
                        <th key={act} className="px-2.5 py-2.5 text-center">
                          {ACTION_LABELS[act]}
                        </th>
                      ))}
                      <th className="px-3 py-2.5 text-center">All</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {RBAC_MODULES.map((mod) => {
                      const modKeys = RBAC_ACTIONS.map((a) => makePermissionKey(mod, a));
                      const allOn = modKeys.every((k) => draftPerms.has(k));
                      return (
                        <tr key={mod} className="hover:bg-slate-50/70">
                          <td className="px-4 py-2.5 font-semibold text-slate-800">
                            {MODULE_LABELS[mod]}
                          </td>
                          {RBAC_ACTIONS.map((act) => {
                            const key = makePermissionKey(mod, act);
                            return (
                              <td key={key} className="px-2.5 py-2.5 text-center">
                                <input
                                  type="checkbox"
                                  aria-label={`${MODULE_LABELS[mod]} ${ACTION_LABELS[act]}`}
                                  checked={draftPerms.has(key)}
                                  onChange={() => togglePerm(key)}
                                  className="h-4 w-4 rounded border-slate-300 accent-indigo-600"
                                />
                              </td>
                            );
                          })}
                          <td className="px-3 py-2.5 text-center">
                            <button
                              type="button"
                              onClick={() => toggleModuleAll(mod)}
                              className="rounded px-2 py-0.5 text-[10px] font-semibold text-indigo-600 hover:bg-indigo-50"
                            >
                              {allOn ? "Clear" : "All"}
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </form>
          )}
        </Card>
      </div>

      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div className="w-full max-w-md rounded-3xl bg-white p-6 shadow-xl space-y-4">
            <div className="flex items-center gap-2 text-amber-700">
              <AlertTriangle className="h-5 w-5" />
              <h3 className="text-lg font-bold text-slate-900">Delete Role: {deleteTarget.name}</h3>
            </div>
            <p className="text-sm text-slate-600">
              {(deleteTarget.assigned_user_count ?? 0) > 0
                ? `${deleteTarget.assigned_user_count} user(s) currently hold this role. Reassign them to another role before deletion, or confirm removal of this role from their accounts.`
                : "Are you sure you want to permanently delete this custom role?"}
            </p>
            {(deleteTarget.assigned_user_count ?? 0) > 0 && (
              <label className="block text-xs font-semibold text-slate-600">
                Reassign affected users to (optional)
                <select
                  value={reassignRoleId}
                  onChange={(e) => setReassignRoleId(e.target.value)}
                  className="mt-1 block w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                >
                  <option value="">Remove role without replacement</option>
                  {roles
                    .filter((r) => r.id !== deleteTarget.id && r.is_active)
                    .map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}
                      </option>
                    ))}
                </select>
              </label>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-600"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void confirmDeleteRole()}
                className="rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-700"
              >
                Confirm Delete
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default withQueryBoundary(RolesPage);
