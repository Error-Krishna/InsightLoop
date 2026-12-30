import { hasEffectivePermission, type PermissionKey } from "@insightloop/shared";

export interface User {
  id: string;
  name: string;
  email: string;
  username?: string;
  company_id: string;
  company_name?: string;
  role?: string;
  roles?: string[];
  permissions?: string[];
  is_owner?: boolean;
  must_change_password?: boolean;
  two_factor_enabled?: boolean;
}

export interface SessionData {
  access: string;
  refresh: string;
  user: User | null;
}

const ACCESS_KEY = "insightloop_access_token";
const REFRESH_KEY = "insightloop_refresh_token";
const USER_KEY = "insightloop_user";

type SessionChangeListener = () => void;
const sessionChangeListeners = new Set<SessionChangeListener>();

export function registerSessionChangeListener(listener: SessionChangeListener): () => void {
  sessionChangeListeners.add(listener);
  return () => {
    sessionChangeListeners.delete(listener);
  };
}

function notifySessionChange(): void {
  for (const listener of sessionChangeListeners) {
    listener();
  }
}

export function setSession({ access, refresh, user }: SessionData): void {
  const prev = getCurrentUser();
  const prevIdentity = `${prev?.id ?? ""}:${prev?.company_id ?? ""}`;
  const nextIdentity = `${user?.id ?? ""}:${user?.company_id ?? ""}`;

  localStorage.setItem(ACCESS_KEY, access);
  localStorage.setItem(REFRESH_KEY, refresh);
  localStorage.setItem(USER_KEY, JSON.stringify(user));

  if (prevIdentity !== nextIdentity) {
    notifySessionChange();
  }
}

export function updateStoredUser(user: User): void {
  localStorage.setItem(USER_KEY, JSON.stringify(user));
  notifySessionChange();
}

export function clearSession(): void {
  localStorage.removeItem(ACCESS_KEY);
  localStorage.removeItem(REFRESH_KEY);
  localStorage.removeItem(USER_KEY);
  notifySessionChange();
}

export function getAccessToken(): string | null {
  return localStorage.getItem(ACCESS_KEY);
}

export function getRefreshToken(): string | null {
  return localStorage.getItem(REFRESH_KEY);
}

function decodeTokenRole(token: string | null): string | undefined {
  if (!token) return undefined;
  const parts = token.split(".");
  if (parts.length !== 3) return undefined;
  try {
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const json = typeof atob === "function" ? atob(base64) : Buffer.from(base64, "base64").toString("utf-8");
    const payload = JSON.parse(json) as { role?: unknown };
    return typeof payload.role === "string" ? payload.role : undefined;
  } catch {
    // SILENT-FALLBACK-REASON: Malformed or non-JWT test tokens default gracefully without throwing
    return undefined;
  }
}

export function getCurrentUser(): User | null {
  try {
    const parsed = JSON.parse(localStorage.getItem(USER_KEY) ?? "null") as User | null;
    if (!parsed) return null;
    if (!parsed.role) {
      const tokenRole = decodeTokenRole(getAccessToken());
      if (tokenRole) {
        return { ...parsed, role: tokenRole };
      }
    }
    return parsed;
  } catch {
    return null;
  }
}

export function isAuthenticated(): boolean {
  return Boolean(getAccessToken());
}

export function getCompanyId(): string {
  return getCurrentUser()?.company_id ?? "";
}

export function userHasPermission(
  required: PermissionKey | readonly PermissionKey[],
  matchMode: "all" | "any" = "all",
  user: User | null = getCurrentUser()
): boolean {
  if (!user) return false;
  if (user.is_owner || user.role === "owner" || user.roles?.includes("owner")) {
    return true;
  }
  if (Array.isArray(user.permissions)) {
    return hasEffectivePermission(user.permissions, required, matchMode);
  }
  // Legacy fallback if permissions array wasn't hydrated yet
  if (user.role === "admin") return true;
  return false;
}
