import { type ComponentType, useContext, useState } from "react";
import {
  QueryClient,
  QueryClientContext,
  QueryClientProvider,
} from "@tanstack/react-query";
import { getCurrentUser, registerSessionChangeListener } from "./auth";

export function getTenantCacheKey(): string {
  const user = getCurrentUser();
  return `${user?.id ?? "anon"}:${user?.company_id ?? "none"}`;
}

export const queryKeys = {
  dashboard: {
    all: (tenantKey: string) => [tenantKey, "dashboard"] as const,
    overview: (tenantKey: string) => [tenantKey, "dashboard", "overview"] as const,
  },
  bills: {
    all: (tenantKey: string) => [tenantKey, "bills"] as const,
    list: (tenantKey: string, billType: string) => [tenantKey, "bills", "list", billType] as const,
    detail: (tenantKey: string, id: string) => [tenantKey, "bills", "detail", id] as const,
    assignments: (tenantKey: string, id: string) => [tenantKey, "bills", "assignments", id] as const,
  },
  workers: {
    all: (tenantKey: string) => [tenantKey, "workers"] as const,
    list: (tenantKey: string) => [tenantKey, "workers", "list"] as const,
    materials: (tenantKey: string, workerId: string) => [tenantKey, "workers", "materials", workerId] as const,
    payments: (tenantKey: string, workerId: string) => [tenantKey, "workers", "payments", workerId] as const,
  },
  inventory: {
    all: (tenantKey: string) => [tenantKey, "inventory"] as const,
    items: (tenantKey: string, itemType: string) => [tenantKey, "inventory", "items", itemType] as const,
    semiFinishedLive: (tenantKey: string) => [tenantKey, "inventory", "semi-finished-live"] as const,
    warehouses: (tenantKey: string) => [tenantKey, "inventory", "warehouses"] as const,
    warehouseSummary: (tenantKey: string) => [tenantKey, "inventory", "warehouse-summary"] as const,
  },
  whatsapp: {
    all: (tenantKey: string) => [tenantKey, "whatsapp"] as const,
    status: (tenantKey: string) => [tenantKey, "whatsapp", "status"] as const,
    conversations: (tenantKey: string, params?: { search?: string; unread?: boolean; intent?: string }) =>
      params
        ? ([tenantKey, "whatsapp", "conversations", params] as const)
        : ([tenantKey, "whatsapp", "conversations"] as const),
    conversation: (tenantKey: string, conversationId: string) =>
      [tenantKey, "whatsapp", "conversation", conversationId] as const,
  },
  approvals: {
    all: (tenantKey: string) => [tenantKey, "approvals"] as const,
    list: (tenantKey: string, statusFilter?: string) =>
      statusFilter !== undefined
        ? ([tenantKey, "approvals", "list", statusFilter] as const)
        : ([tenantKey, "approvals", "list"] as const),
  },
  notebook: {
    all: (tenantKey: string) => [tenantKey, "notebook"] as const,
    list: (tenantKey: string, filters?: { search?: string; channel?: string; status?: string }) =>
      filters
        ? ([tenantKey, "notebook", "list", filters] as const)
        : ([tenantKey, "notebook", "list"] as const),
  },
  profile: {
    all: (tenantKey: string) => [tenantKey, "profile"] as const,
    current: (tenantKey: string) => [tenantKey, "profile", "current"] as const,
    settings: (tenantKey: string) => [tenantKey, "profile", "settings"] as const,
  },
  users: {
    all: (tenantKey: string) => [tenantKey, "users"] as const,
    list: (tenantKey: string) => [tenantKey, "users", "list"] as const,
    sessions: (tenantKey: string, userId: string) => [tenantKey, "users", "sessions", userId] as const,
  },
  roles: {
    all: (tenantKey: string) => [tenantKey, "roles"] as const,
    list: (tenantKey: string) => [tenantKey, "roles", "list"] as const,
    permissions: (tenantKey: string) => [tenantKey, "roles", "permissions"] as const,
    security: (tenantKey: string) => [tenantKey, "roles", "security"] as const,
  },
  audit: {
    all: (tenantKey: string) => [tenantKey, "audit"] as const,
    list: (tenantKey: string, filters?: Record<string, unknown>) =>
      filters ? ([tenantKey, "audit", "list", filters] as const) : ([tenantKey, "audit", "list"] as const),
  },
};

export const appQueryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 5 * 60_000,
      refetchOnWindowFocus: false,
      retry: 1,
    },
  },
});

const cacheResetCallbacks = new Set<() => void>();

export function registerTenantCacheReset(cb: () => void): () => void {
  cacheResetCallbacks.add(cb);
  return () => {
    cacheResetCallbacks.delete(cb);
  };
}

export function clearTenantQueryCache(): void {
  appQueryClient.clear();
  for (const cb of cacheResetCallbacks) {
    cb();
  }
}

registerSessionChangeListener(clearTenantQueryCache);

/**
 * Allows page components using TanStack Query hooks to share `appQueryClient` in
 * the main application while staying self-contained inside isolated component
 * unit tests that render pages without mounting the global QueryClientProvider.
 */
export function withQueryBoundary<P extends object>(Component: ComponentType<P>): ComponentType<P> {
  function BoundedComponent(props: P) {
    const existingClient = useContext(QueryClientContext);
    const [isolatedClient] = useState(() =>
      existingClient
        ? null
        : new QueryClient({
            defaultOptions: {
              queries: {
                retry: false,
                staleTime: 0,
                gcTime: 0,
              },
            },
          })
    );

    if (existingClient) {
      return <Component {...props} />;
    }

    return (
      <QueryClientProvider client={isolatedClient!}>
        <Component {...props} />
      </QueryClientProvider>
    );
  }

  BoundedComponent.displayName = `WithQueryBoundary(${Component.displayName || Component.name || "Component"})`;
  return BoundedComponent;
}
