import axios, { AxiosError, InternalAxiosRequestConfig } from "axios";
import { clearSession, getAccessToken, getRefreshToken, setSession, getCurrentUser } from "./auth";

const rawBase = import.meta.env.VITE_API_BASE_URL || "/api/v1";
const defaultBaseUrl =
  rawBase.startsWith("http://") || rawBase.startsWith("https://")
    ? rawBase
    : typeof window !== "undefined" && window.location?.origin && window.location.origin !== "null"
    ? rawBase
    : `http://localhost:5173${rawBase}`;

const api = axios.create({
  baseURL: defaultBaseUrl,
  timeout: 65_000,
});

// Dedicated axios instance for refresh calls (bypasses interceptors to avoid infinite loops)
const refreshAxios = axios.create({
  baseURL: defaultBaseUrl,
  timeout: 65_000,
});

// Single-flight refresh token mutex
let isRefreshing = false;
let refreshPromise: Promise<string> | null = null;

function isTokenExpired(token: string, skewSeconds = 5): boolean {
  const parts = token.split(".");
  if (parts.length !== 3) {
    // Non-JWT / mock token in tests: defer validation to server
    return false;
  }
  try {
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const jsonStr =
      typeof atob === "function"
        ? atob(base64)
        : Buffer.from(base64, "base64").toString("utf-8");
    const payload = JSON.parse(jsonStr) as { exp?: unknown };
    if (typeof payload.exp !== "number") return false;
    return payload.exp * 1000 <= Date.now() + skewSeconds * 1000;
  } catch {
    return false;
  }
}

async function doRefreshToken(): Promise<string> {
  const refresh = getRefreshToken();
  if (!refresh) {
    clearSession();
    throw new Error("No refresh token available");
  }

  const response = await refreshAxios.post<{ access: string; refresh?: string }>("/auth/refresh/", { refresh });
  const newAccessToken: string = response.data.access;
  const newRefreshToken: string = response.data.refresh ?? refresh;

  setSession({
    access: newAccessToken,
    refresh: newRefreshToken,
    user: getCurrentUser(),
  });

  return newAccessToken;
}

async function getOrStartRefresh(): Promise<string> {
  if (!isRefreshing || !refreshPromise) {
    isRefreshing = true;
    refreshPromise = doRefreshToken().finally(() => {
      isRefreshing = false;
      refreshPromise = null;
    });
  }
  return refreshPromise;
}

function redirectToLogin() {
  if (typeof window !== "undefined" && window.location) {
    const currentPath = window.location.pathname + window.location.search;
    if (!currentPath.startsWith("/login")) {
      const next = encodeURIComponent(currentPath);
      window.location.replace(`/login?next=${next}`);
    }
  }
}

function isPublicAuthUrl(url?: string): boolean {
  if (!url) return false;
  return (
    url.includes("/auth/login") ||
    url.includes("/auth/signup") ||
    url.includes("/auth/setup/") ||
    url.includes("/auth/forgot-password") ||
    url.includes("/auth/reset-password") ||
    url.includes("/auth/google") ||
    url.includes("/auth/refresh")
  );
}

api.interceptors.request.use(async (config: InternalAxiosRequestConfig) => {
  let token = getAccessToken();
  if (token && !isPublicAuthUrl(config.url) && isTokenExpired(token)) {
    const refresh = getRefreshToken();
    if (refresh) {
      try {
        token = await getOrStartRefresh();
      } catch (err) {
        clearSession();
        redirectToLogin();
        return Promise.reject(err instanceof Error ? err : new Error(String(err)));
      }
    }
  }

  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

api.interceptors.response.use(
  (response) => response,
  async (error: AxiosError) => {
    const originalRequest = error.config as (InternalAxiosRequestConfig & { _retry?: boolean }) | undefined;

    if (error.response?.status === 401 && !isPublicAuthUrl(originalRequest?.url)) {
      if (originalRequest && !originalRequest._retry && getRefreshToken()) {
        originalRequest._retry = true;

        try {
          const newAccessToken = await getOrStartRefresh();
          if (newAccessToken) {
            originalRequest.headers.Authorization = `Bearer ${newAccessToken}`;
            return await api(originalRequest);
          }
        } catch (refreshErr) {
          clearSession();
          redirectToLogin();
          return Promise.reject(refreshErr instanceof Error ? refreshErr : new Error(String(refreshErr)));
        }
      } else {
        clearSession();
        redirectToLogin();
      }
    }

    const errCode = (error.response?.data as { code?: string } | undefined)?.code;
    if (
      error.response?.status === 403 &&
      errCode === "PASSWORD_CHANGE_REQUIRED" &&
      typeof window !== "undefined" &&
      window.location &&
      !window.location.pathname.startsWith("/change-password")
    ) {
      window.location.replace("/change-password");
    }

    return Promise.reject(error);
  }
);

export default api;
