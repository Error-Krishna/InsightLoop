import { useEffect } from "react";
import { Navigate, Outlet, useLocation } from "react-router-dom";
import api from "../lib/api";
import {
  clearSession,
  getCurrentUser,
  isAuthenticated,
  registerSessionChangeListener,
  updateStoredUser,
  type User,
} from "../lib/auth";

const ME_SYNC_TTL_MS = 60_000;
let lastSyncedUserId: string | null = null;
let lastSyncedAt = 0;

registerSessionChangeListener(() => {
  lastSyncedUserId = null;
  lastSyncedAt = 0;
});

export default function ProtectedRoute() {
  const location = useLocation();
  const authed = isAuthenticated();
  const user = getCurrentUser();
  const userId = user?.id ?? null;

  useEffect(() => {
    if (!authed) return;
    const now = Date.now();
    if (lastSyncedUserId === (userId ?? "anon") && now - lastSyncedAt < ME_SYNC_TTL_MS) {
      return;
    }

    let cancelled = false;
    lastSyncedUserId = userId ?? "anon";
    lastSyncedAt = now;

    api
      .get<{ user?: User }>("/auth/me/")
      .then(({ data }) => {
        if (!cancelled && data?.user) {
          lastSyncedAt = Date.now();
          updateStoredUser(data.user);
        }
      })
      .catch((err: unknown) => {
        const status = (err as { response?: { status?: number } })?.response?.status;
        if (!cancelled && status === 401) {
          lastSyncedUserId = null;
          lastSyncedAt = 0;
          clearSession();
        }
      });
    return () => {
      cancelled = true;
    };
  }, [authed, userId]);

  if (!authed) {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  }

  if (user?.must_change_password && location.pathname !== "/change-password") {
    return <Navigate to="/change-password" replace />;
  }

  return <Outlet />;
}
