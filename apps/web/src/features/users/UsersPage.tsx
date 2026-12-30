import React, { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  CheckCircle2,
  History,
  KeyRound,
  LogOut,
  Plus,
  RefreshCw,
  Shield,
  UserCheck,
  UserPlus,
  UserX,
} from "lucide-react";
import { toast } from "sonner";
import Card from "../../components/Card";
import api from "../../lib/api";
import { getCurrentUser, userHasPermission } from "../../lib/auth";
import { getTenantCacheKey, queryKeys, withQueryBoundary } from "../../lib/queryClient";

interface StaffRoleRef {
  id: string;
  slug: string;
  name: string;
  is_system: boolean;
}

interface StaffUserRow {
  id: string;
  name: string;
  email: string;
  username: string;
  phone: string | null;
  location: string | null;
  is_active: boolean;
  must_change_password: boolean;
  two_factor_enabled: boolean;
  failed_login_attempts: number;
  locked_until: string | null;
  last_login: string | null;
  primary_role: string;
  roles: StaffRoleRef[];
  permissions: string[];
}

interface RoleItem {
  id: string;
  slug: string;
  name: string;
  is_system: boolean;
  is_active: boolean;
}

interface SessionsHistoryPayload {
  sessions: {
    id: string;
    ip_address: string | null;
    user_agent: string | null;
    created_at: string;
    last_used_at: string;
    expires_at: string;
    revoked_at: string | null;
    revoked_reason: string | null;
  }[];
  login_history: {
    id: string;
    identifier: string;
    event_type: string;
    success: boolean;
    failure_reason: string | null;
    ip_address: string | null;
    created_at: string;
  }[];
}

function UsersPage() {
  const queryClient = useQueryClient();
  const tenantKey = getTenantCacheKey();
  const currentUser = getCurrentUser();
  const canCreate = userHasPermission("users.create");
  const canEdit = userHasPermission("users.edit");

  const [showCreate, setShowCreate] = useState(false);
  const [editingUser, setEditingUser] = useState<StaffUserRow | null>(null);
  const [historyUser, setHistoryUser] = useState<StaffUserRow | null>(null);
  const [createdCredential, setCreatedCredential] = useState<{
    email: string;
    tempPassword?: string;
    resetToken?: string;
  } | null>(null);

  const [createForm, setCreateForm] = useState({
    name: "",
    email: "",
    username: "",
    phone: "",
    role_ids: [] as string[],
    initial_password: "",
    generate_invite: true,
    must_change_password: true,
  });

  const [editForm, setEditForm] = useState({
    name: "",
    email: "",
    username: "",
    phone: "",
    role_ids: [] as string[],
    must_change_password: false,
  });

  const usersQuery = useQuery({
    queryKey: queryKeys.users.list(tenantKey),
    queryFn: async () => {
      const { data } = await api.get<StaffUserRow[]>("/users/");
      return data;
    },
  });

  const rolesQuery = useQuery({
    queryKey: queryKeys.roles.list(tenantKey),
    queryFn: async () => {
      const { data } = await api.get<RoleItem[]>("/roles/");
      return data;
    },
  });

  const sessionsQuery = useQuery({
    queryKey: queryKeys.users.sessions(tenantKey, historyUser?.id ?? "none"),
    enabled: Boolean(historyUser),
    queryFn: async () => {
      const { data } = await api.get<SessionsHistoryPayload>(`/users/${historyUser!.id}/sessions/`);
      return data;
    },
  });

  const users = usersQuery.data ?? [];
  const roles = (rolesQuery.data ?? []).filter((r) => r.is_active);
  const isCurrentOwner = Boolean(
    currentUser?.is_owner || currentUser?.role === "owner" || currentUser?.roles?.includes("owner")
  );
  const assignableRoles = roles.filter((r) => isCurrentOwner || r.slug !== "owner");

  function openEditModal(u: StaffUserRow) {
    setEditingUser(u);
    setEditForm({
      name: u.name,
      email: u.email,
      username: u.username,
      phone: u.phone ?? "",
      role_ids: u.roles.map((r) => r.id),
      must_change_password: u.must_change_password,
    });
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    try {
      const payload = {
        name: createForm.name,
        email: createForm.email,
        username: createForm.username || undefined,
        phone: createForm.phone || undefined,
        role_ids: createForm.role_ids,
        ...(createForm.generate_invite
          ? { generate_invite: true }
          : { initial_password: createForm.initial_password }),
        must_change_password: createForm.must_change_password,
      };
      const { data } = await api.post<{ user: StaffUserRow; temporary_password?: string }>(
        "/users/",
        payload
      );
      toast.success(`Staff account created for ${data.user.name}`);
      if (data.temporary_password) {
        setCreatedCredential({
          email: data.user.email,
          tempPassword: data.temporary_password,
        });
      }
      setShowCreate(false);
      setCreateForm({
        name: "",
        email: "",
        username: "",
        phone: "",
        role_ids: [],
        initial_password: "",
        generate_invite: true,
        must_change_password: true,
      });
      void queryClient.invalidateQueries({ queryKey: queryKeys.users.all(tenantKey) });
    } catch (err: unknown) {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      toast.error(detail ?? "Failed to create staff account");
    }
  }

  async function handleEditSave(e: React.FormEvent) {
    e.preventDefault();
    if (!editingUser) return;
    try {
      await api.patch(`/users/${editingUser.id}/`, {
        name: editForm.name,
        email: editForm.email,
        username: editForm.username || undefined,
        phone: editForm.phone || null,
        role_ids: editForm.role_ids,
        must_change_password: editForm.must_change_password,
      });
      toast.success("Staff user updated");
      setEditingUser(null);
      void queryClient.invalidateQueries({ queryKey: queryKeys.users.all(tenantKey) });
    } catch (err: unknown) {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      toast.error(detail ?? "Failed to update staff user");
    }
  }

  async function toggleActive(u: StaffUserRow) {
    try {
      if (u.is_active) {
        await api.post(`/users/${u.id}/deactivate/`);
      } else {
        await api.post(`/users/${u.id}/reactivate/`);
      }
      toast.success(u.is_active ? "Account deactivated & sessions revoked" : "Account reactivated");
      void queryClient.invalidateQueries({ queryKey: queryKeys.users.all(tenantKey) });
    } catch (err: unknown) {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      toast.error(detail ?? "Operation failed");
    }
  }

  async function revokeSessions(u: StaffUserRow) {
    try {
      await api.post(`/users/${u.id}/revoke-sessions/`);
      toast.success(`Revoked all active sessions for ${u.name}`);
      void queryClient.invalidateQueries({ queryKey: queryKeys.users.sessions(tenantKey, u.id) });
    } catch (err: unknown) {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      toast.error(detail ?? "Failed to revoke sessions");
    }
  }

  async function generateResetToken(u: StaffUserRow) {
    try {
      const { data } = await api.post<{ reset_token: string; expires_at: string }>(
        `/users/${u.id}/reset-password/`
      );
      setCreatedCredential({ email: u.email, resetToken: data.reset_token });
      toast.success("One-time password reset token generated.");
    } catch (err: unknown) {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      toast.error(detail ?? "Failed to generate reset token");
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Staff Accounts</h1>
          <p className="text-xs text-slate-500">
            Provision internal Shiv Shambhu Jute staff, assign roles, and manage active sessions.
          </p>
        </div>
        {canCreate && (
          <button
            type="button"
            onClick={() => setShowCreate(true)}
            className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white shadow-sm hover:bg-indigo-700"
          >
            <UserPlus className="h-4 w-4" />
            Add Staff Account
          </button>
        )}
      </div>

      {createdCredential && (
        <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
          <div className="flex items-start justify-between gap-4">
            <div>
              <p className="font-bold">
                One-time credential for {createdCredential.email}
              </p>
              <p className="mt-1 text-xs">
                Share this securely. It will not be displayed again.
              </p>
              {createdCredential.tempPassword && (
                <p className="mt-2 font-mono text-xs bg-white px-3 py-1.5 rounded-lg border border-emerald-200 inline-block">
                  Temporary Password: {createdCredential.tempPassword}
                </p>
              )}
              {createdCredential.resetToken && (
                <p className="mt-2 font-mono text-xs bg-white px-3 py-1.5 rounded-lg border border-emerald-200 inline-block">
                  Reset Token: {createdCredential.resetToken}
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={() => setCreatedCredential(null)}
              className="rounded-lg bg-white px-3 py-1 text-xs font-semibold text-emerald-800 border border-emerald-200"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {usersQuery.isError && (
        <div className="flex items-center justify-between rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          <span className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4" />
            Failed to load staff accounts.
          </span>
          <button
            type="button"
            onClick={() => void usersQuery.refetch()}
            className="inline-flex items-center gap-1 rounded-lg bg-white px-3 py-1 text-xs font-semibold text-rose-700"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Retry
          </button>
        </div>
      )}

      <Card className="overflow-hidden p-0">
        {usersQuery.isLoading ? (
          <div className="p-8 text-center text-sm text-slate-500">Loading staff directory...</div>
        ) : users.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            No staff accounts found yet. Add your first team member above.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-100 bg-slate-50/70 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-5 py-3.5">Staff Member</th>
                  <th className="px-5 py-3.5">Username</th>
                  <th className="px-5 py-3.5">Roles</th>
                  <th className="px-5 py-3.5">Status</th>
                  <th className="px-5 py-3.5">Last Login</th>
                  <th className="px-5 py-3.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {users.map((u) => (
                  <tr key={u.id} className="hover:bg-slate-50/60">
                    <td className="px-5 py-4">
                      <p className="font-semibold text-slate-900">{u.name || u.email}</p>
                      <p className="text-xs text-slate-500">{u.email}</p>
                    </td>
                    <td className="px-5 py-4 font-mono text-xs text-slate-600">
                      {u.username || "—"}
                    </td>
                    <td className="px-5 py-4">
                      <div className="flex flex-wrap gap-1.5">
                        {u.roles.map((r) => (
                          <span
                            key={r.id}
                            className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-700"
                          >
                            <Shield className="h-3 w-3" />
                            {r.name}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="px-5 py-4">
                      {u.is_active ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700">
                          <CheckCircle2 className="h-3 w-3" /> Active
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2.5 py-0.5 text-[11px] font-semibold text-rose-700">
                          <UserX className="h-3 w-3" /> Deactivated
                        </span>
                      )}
                      {u.must_change_password && (
                        <span className="ml-1.5 rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-700">
                          Pwd Reset Req
                        </span>
                      )}
                    </td>
                    <td className="px-5 py-4 text-xs text-slate-500">
                      {u.last_login ? new Date(u.last_login).toLocaleString() : "Never"}
                    </td>
                    <td className="px-5 py-4 text-right">
                      <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => setHistoryUser(u)}
                          title="Sessions & Login History"
                          className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100"
                        >
                          <History className="h-3.5 w-3.5 inline mr-1" />
                          Sessions
                        </button>
                        {canEdit && (
                          <>
                            <button
                              type="button"
                              onClick={() => openEditModal(u)}
                              className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={() => void revokeSessions(u)}
                              title="Revoke all sessions"
                              className="rounded-lg border border-slate-200 px-2 py-1 text-xs text-slate-600 hover:bg-slate-100"
                            >
                              <LogOut className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => void generateResetToken(u)}
                              title="Generate password reset token"
                              className="rounded-lg border border-slate-200 px-2 py-1 text-xs text-slate-600 hover:bg-slate-100"
                            >
                              <KeyRound className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => void toggleActive(u)}
                              className={`rounded-lg px-2.5 py-1 text-xs font-semibold ${
                                u.is_active
                                  ? "bg-rose-50 text-rose-700 hover:bg-rose-100"
                                  : "bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
                              }`}
                            >
                              {u.is_active ? "Deactivate" : "Reactivate"}
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* Create Staff Modal */}
      {showCreate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <form
            onSubmit={handleCreate}
            className="w-full max-w-lg rounded-3xl bg-white p-6 shadow-xl space-y-4 max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-slate-900">Create Staff Account</h2>
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="text-xs font-semibold text-slate-500"
              >
                Close
              </button>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="text-xs font-semibold text-slate-600">
                Full Name *
                <input
                  type="text"
                  required
                  value={createForm.name}
                  onChange={(e) => setCreateForm({ ...createForm, name: e.target.value })}
                  className="mt-1 block w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                />
              </label>
              <label className="text-xs font-semibold text-slate-600">
                Email *
                <input
                  type="email"
                  required
                  value={createForm.email}
                  onChange={(e) => setCreateForm({ ...createForm, email: e.target.value })}
                  className="mt-1 block w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                />
              </label>
              <label className="text-xs font-semibold text-slate-600">
                Username
                <input
                  type="text"
                  value={createForm.username}
                  onChange={(e) => setCreateForm({ ...createForm, username: e.target.value })}
                  className="mt-1 block w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                />
              </label>
              <label className="text-xs font-semibold text-slate-600">
                Phone
                <input
                  type="text"
                  value={createForm.phone}
                  onChange={(e) => setCreateForm({ ...createForm, phone: e.target.value })}
                  className="mt-1 block w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                />
              </label>
            </div>

            <div>
              <p className="text-xs font-semibold text-slate-600 mb-2">Assign Roles *</p>
              <div className="grid grid-cols-2 gap-2">
                {assignableRoles.map((r) => {
                  const checked = createForm.role_ids.includes(r.id);
                  return (
                    <label
                      key={r.id}
                      className="flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-xs font-medium cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setCreateForm((prev) => ({
                            ...prev,
                            role_ids: checked
                              ? prev.role_ids.filter((id) => id !== r.id)
                              : [...prev.role_ids, r.id],
                          }))
                        }
                      />
                      {r.name}
                    </label>
                  );
                })}
              </div>
            </div>

            <div className="space-y-2 rounded-2xl bg-slate-50 p-3.5">
              <label className="flex items-center gap-2 text-xs font-semibold text-slate-700">
                <input
                  type="checkbox"
                  checked={createForm.generate_invite}
                  onChange={(e) =>
                    setCreateForm({ ...createForm, generate_invite: e.target.checked })
                  }
                />
                Generate secure temporary invitation password automatically
              </label>
              {!createForm.generate_invite && (
                <label className="block text-xs font-semibold text-slate-600">
                  Initial Password *
                  <input
                    type="password"
                    required
                    value={createForm.initial_password}
                    onChange={(e) =>
                      setCreateForm({ ...createForm, initial_password: e.target.value })
                    }
                    className="mt-1 block w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm"
                  />
                </label>
              )}
              <label className="flex items-center gap-2 text-xs font-medium text-slate-600">
                <input
                  type="checkbox"
                  checked={createForm.must_change_password}
                  onChange={(e) =>
                    setCreateForm({ ...createForm, must_change_password: e.target.checked })
                  }
                />
                Require password change on first login
              </label>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-600"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={createForm.role_ids.length === 0}
                className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" /> Create Account
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Edit Staff Modal */}
      {editingUser && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <form
            onSubmit={handleEditSave}
            className="w-full max-w-lg rounded-3xl bg-white p-6 shadow-xl space-y-4 max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-slate-900">Edit Staff: {editingUser.name}</h2>
              <button
                type="button"
                onClick={() => setEditingUser(null)}
                className="text-xs font-semibold text-slate-500"
              >
                Close
              </button>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="text-xs font-semibold text-slate-600">
                Full Name
                <input
                  type="text"
                  required
                  value={editForm.name}
                  onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
                  className="mt-1 block w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                />
              </label>
              <label className="text-xs font-semibold text-slate-600">
                Email
                <input
                  type="email"
                  required
                  value={editForm.email}
                  onChange={(e) => setEditForm({ ...editForm, email: e.target.value })}
                  className="mt-1 block w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                />
              </label>
              <label className="text-xs font-semibold text-slate-600">
                Username
                <input
                  type="text"
                  value={editForm.username}
                  onChange={(e) => setEditForm({ ...editForm, username: e.target.value })}
                  className="mt-1 block w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                />
              </label>
              <label className="text-xs font-semibold text-slate-600">
                Phone
                <input
                  type="text"
                  value={editForm.phone}
                  onChange={(e) => setEditForm({ ...editForm, phone: e.target.value })}
                  className="mt-1 block w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                />
              </label>
            </div>
            <div>
              <p className="text-xs font-semibold text-slate-600 mb-2">Assigned Roles</p>
              <div className="grid grid-cols-2 gap-2">
                {assignableRoles.map((r) => {
                  const checked = editForm.role_ids.includes(r.id);
                  return (
                    <label
                      key={r.id}
                      className="flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-xs font-medium cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setEditForm((prev) => ({
                            ...prev,
                            role_ids: checked
                              ? prev.role_ids.filter((id) => id !== r.id)
                              : [...prev.role_ids, r.id],
                          }))
                        }
                      />
                      {r.name}
                    </label>
                  );
                })}
              </div>
            </div>
            <label className="flex items-center gap-2 text-xs font-medium text-slate-600">
              <input
                type="checkbox"
                checked={editForm.must_change_password}
                onChange={(e) =>
                  setEditForm({ ...editForm, must_change_password: e.target.checked })
                }
              />
              Force password change on next login
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditingUser(null)}
                className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-600"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white"
              >
                <UserCheck className="h-3.5 w-3.5" /> Save Changes
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Sessions & Login History Modal */}
      {historyUser && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div className="w-full max-w-2xl rounded-3xl bg-white p-6 shadow-xl space-y-4 max-h-[85vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div>
                <h2 className="text-lg font-bold text-slate-900">
                  Sessions & Login History: {historyUser.name}
                </h2>
                <p className="text-xs text-slate-500">{historyUser.email}</p>
              </div>
              <button
                type="button"
                onClick={() => setHistoryUser(null)}
                className="rounded-lg border border-slate-200 px-3 py-1 text-xs font-semibold text-slate-600"
              >
                Close
              </button>
            </div>

            {sessionsQuery.isLoading ? (
              <p className="text-sm text-slate-500">Loading sessions...</p>
            ) : (
              <div className="space-y-5">
                <div>
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2">
                    Active & Recent Sessions
                  </h3>
                  <div className="space-y-2">
                    {(sessionsQuery.data?.sessions ?? []).length === 0 ? (
                      <p className="text-xs text-slate-400">No session records found.</p>
                    ) : (
                      (sessionsQuery.data?.sessions ?? []).map((s) => (
                        <div
                          key={s.id}
                          className="flex items-center justify-between rounded-xl border border-slate-200 px-3 py-2 text-xs"
                        >
                          <div>
                            <p className="font-semibold text-slate-800">
                              IP: {s.ip_address || "unknown"}
                            </p>
                            <p className="text-slate-400 truncate max-w-md">
                              {s.user_agent || "Unknown client"}
                            </p>
                          </div>
                          <div className="text-right">
                            <span
                              className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                                s.revoked_at
                                  ? "bg-rose-50 text-rose-700"
                                  : "bg-emerald-50 text-emerald-700"
                              }`}
                            >
                              {s.revoked_at ? `Revoked (${s.revoked_reason ?? "manual"})` : "Active"}
                            </span>
                            <p className="mt-0.5 text-[10px] text-slate-400">
                              {new Date(s.created_at).toLocaleString()}
                            </p>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                <div>
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2">
                    Login Event History
                  </h3>
                  <div className="space-y-1.5">
                    {(sessionsQuery.data?.login_history ?? []).map((h) => (
                      <div
                        key={h.id}
                        className="flex items-center justify-between rounded-xl bg-slate-50 px-3 py-2 text-xs"
                      >
                        <div>
                          <span className="font-semibold text-slate-800">{h.event_type}</span>
                          {h.failure_reason && (
                            <span className="ml-2 text-rose-600">({h.failure_reason})</span>
                          )}
                          <span className="ml-2 text-slate-400">IP {h.ip_address || "—"}</span>
                        </div>
                        <span className="text-slate-500">
                          {new Date(h.created_at).toLocaleString()}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export default withQueryBoundary(UsersPage);
