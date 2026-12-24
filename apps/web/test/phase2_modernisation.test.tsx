import { Suspense, lazy, useState } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import { QueryClientProvider } from "@tanstack/react-query";
import { appQueryClient, getTenantCacheKey, queryKeys } from "../src/lib/queryClient";
import { clearSession, setSession } from "../src/lib/auth";
import { closeAllTenantSockets, useTenantWsEvent } from "../src/lib/wsHub";
import { useDebouncedValue } from "../src/lib/useDebouncedValue";
import GoogleSignInButton from "../src/features/auth/GoogleSignInButton";
import DashboardLayout from "../src/features/dashboard/DashboardLayout";
import TablePagination from "../src/components/TablePagination";
import OrderDetailPage from "../src/features/bills/OrderDetailPage";
import api from "../src/lib/api";

describe("Phase 2 Modernisation: Query Cache Isolation, WS Deduplication, Debounce & Persistent Shell", () => {
  beforeEach(() => {
    clearSession();
    closeAllTenantSockets();
    appQueryClient.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    clearSession();
    closeAllTenantSockets();
    appQueryClient.clear();
  });

  it("clears TanStack Query cache completely when user/company switches or session clears", () => {
    setSession({
      access: "token-a",
      refresh: "refresh-a",
      user: { id: "u1", name: "Alice", email: "alice@a.com", company_id: "comp-a" },
    });
    const keyA = getTenantCacheKey();
    expect(keyA).toBe("u1:comp-a");
    appQueryClient.setQueryData(queryKeys.dashboard.overview(keyA), { billsCount: 42 });
    expect(appQueryClient.getQueryData(queryKeys.dashboard.overview(keyA))).toEqual({ billsCount: 42 });

    // Switching company/user must wipe cached company A data immediately
    setSession({
      access: "token-b",
      refresh: "refresh-b",
      user: { id: "u1", name: "Alice", email: "alice@a.com", company_id: "comp-b" },
    });
    expect(getTenantCacheKey()).toBe("u1:comp-b");
    expect(appQueryClient.getQueryData(queryKeys.dashboard.overview(keyA))).toBeUndefined();

    // Clearing session must wipe company B data too
    appQueryClient.setQueryData(queryKeys.bills.list("u1:comp-b", "pakka"), [{ id: "b-b" }]);
    clearSession();
    expect(appQueryClient.getQueryCache().getAll()).toHaveLength(0);
  });

  it("deduplicates WebSocket connections across sibling consumers and ignores whatsapp.connected handshake ACK", () => {
    setSession({
      access: "jwt-1",
      refresh: "ref-1",
      user: { id: "u1", name: "Alice", email: "alice@a.com", company_id: "comp-ws" },
    });

    const instances: {
      onmessage: ((e: MessageEvent) => void) | null;
      close: () => void;
    }[] = [];
    const OriginalWS = globalThis.WebSocket;
    globalThis.WebSocket = class TrackedMockWS {
      public readyState = 1;
      public onopen: ((e: Event) => void) | null = null;
      public onmessage: ((e: MessageEvent) => void) | null = null;
      public onerror: ((e: Event) => void) | null = null;
      public onclose: ((e: CloseEvent) => void) | null = null;
      public send = vi.fn();
      public close = vi.fn();
      constructor() {
        instances.push(this);
      }
    } as unknown as typeof WebSocket;

    try {
      const receivedA: string[] = [];
      const receivedB: string[] = [];

      function ConsumerA() {
        useTenantWsEvent("whatsapp", (p) => receivedA.push(String(p.type ?? "")));
        return null;
      }
      function ConsumerB() {
        useTenantWsEvent("whatsapp", (p) => receivedB.push(String(p.type ?? "")));
        return null;
      }

      const { unmount } = render(
        <>
          <ConsumerA />
          <ConsumerB />
        </>
      );

      expect(instances).toHaveLength(1);
      act(() => {
        instances[0].onmessage?.({
          data: JSON.stringify({ type: "whatsapp.connected", companyId: "comp-ws" }),
        } as MessageEvent);
      });
      expect(receivedA).toHaveLength(0);
      expect(receivedB).toHaveLength(0);

      act(() => {
        instances[0].onmessage?.({
          data: JSON.stringify({ type: "whatsapp.proposal_updated", proposalId: "prop-1" }),
        } as MessageEvent);
      });
      expect(receivedA).toEqual(["whatsapp.proposal_updated"]);
      expect(receivedB).toEqual(["whatsapp.proposal_updated"]);
      unmount();
    } finally {
      globalThis.WebSocket = OriginalWS;
    }
  });

  it("does not re-initialize Google Sign-In when parent re-renders with a new callback reference", () => {
    const prevClientId = import.meta.env.VITE_GOOGLE_CLIENT_ID;
    import.meta.env.VITE_GOOGLE_CLIENT_ID = "test-google-client-id";
    const initSpy = vi.fn();
    const renderSpy = vi.fn();
    const win = window as unknown as {
      google?: { accounts?: { id?: { initialize: typeof initSpy; renderButton: typeof renderSpy } } };
    };
    const prevGoogle = win.google;
    win.google = { accounts: { id: { initialize: initSpy, renderButton: renderSpy } } };

    try {
      function ParentHarness() {
        const [count, setCount] = useState(0);
        return (
          <div>
            <button type="button" onClick={() => setCount((c) => c + 1)}>
              re-render {count}
            </button>
            <GoogleSignInButton onSuccess={() => void count} />
          </div>
        );
      }
      render(<ParentHarness />);
      expect(initSpy).toHaveBeenCalledTimes(1);
      expect(renderSpy).toHaveBeenCalledTimes(1);

      fireEvent.click(screen.getByRole("button", { name: /re-render/i }));
      fireEvent.click(screen.getByRole("button", { name: /re-render/i }));
      expect(initSpy).toHaveBeenCalledTimes(1);
      expect(renderSpy).toHaveBeenCalledTimes(1);
    } finally {
      win.google = prevGoogle;
      import.meta.env.VITE_GOOGLE_CLIENT_ID = prevClientId;
    }
  });

  it("keeps DashboardLayout mounted while switching nested routes", async () => {
    setSession({
      access: "t1",
      refresh: "r1",
      user: { id: "u1", name: "Alice", email: "alice@a.com", company_id: "comp-nav" },
    });

    const LazyRouteB = lazy(() =>
      Promise.resolve({ default: () => <div>Route B Content</div> })
    );

    function RouteA() {
      const navigate = useNavigate();
      return (
        <button type="button" onClick={() => void navigate("/bills/pakka")}>
          Go Route B
        </button>
      );
    }

    const { container } = render(
      <MemoryRouter initialEntries={["/dashboard"]}>
        <Routes>
          <Route element={<DashboardLayout />}>
            <Route path="/dashboard" element={<RouteA />} />
            <Route
              path="/bills/pakka"
              element={
                <Suspense fallback={<div>fallback</div>}>
                  <LazyRouteB />
                </Suspense>
              }
            />
          </Route>
        </Routes>
      </MemoryRouter>
    );

    const asideBefore = container.querySelector("aside");
    expect(asideBefore).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Go Route B" }));
    await waitFor(() => {
      expect(screen.getByText("Route B Content")).toBeInTheDocument();
    });
    const asideAfter = container.querySelector("aside");
    expect(asideAfter).toBe(asideBefore);
  });

  it("keeps OrderDetailPage visible during background refetch after mutation without Loading flash", async () => {
    let callCount = 0;
    let resolveRefetch: ((val: { data: unknown }) => void) | null = null;
    vi.spyOn(api, "get").mockImplementation(async (url: string) => {
      if (url === "/bills/order-keep/") {
        callCount++;
        if (callCount === 1) {
          return {
            data: {
              id: "order-keep",
              invoice_number: "ORD-KEEP-1",
              bill_type: "pakka",
              workflow: "order_first",
              order_status: "confirmed",
              payment_status: "unpaid",
              buyer: { name: "Keep Buyer" },
              grand_total: 1000,
              amount_paid: 0,
              balance_due: 1000,
              products: [{ name: "Cotton Shirt", quantity: 10, rate: 100, amount: 1000 }],
              lines: [{ name: "Cotton Shirt", ordered_quantity: 10 }],
              shipments: [],
              transportation_costs: [],
              misc_costs: [],
            },
          };
        }
        return new Promise((resolve) => {
          resolveRefetch = resolve;
        });
      }
      return { data: [] };
    });

    vi.spyOn(api, "post").mockResolvedValue({ data: {} });

    render(
      <QueryClientProvider client={appQueryClient}>
        <MemoryRouter initialEntries={["/bills/order/order-keep"]}>
          <Routes>
            <Route path="/bills/order/:id" element={<OrderDetailPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(screen.getByText(/ORD-KEEP-1/)).toBeInTheDocument();
    });

    // Trigger background query refetch cleanly and verify content stays mounted
    const refetchPromise = appQueryClient.refetchQueries();
    expect(screen.getByText(/ORD-KEEP-1/)).toBeInTheDocument();
    expect(screen.queryByText(/Loading order…/i)).not.toBeInTheDocument();

    (resolveRefetch as ((val: { data: unknown }) => void) | null)?.({
      data: {
        id: "order-keep",
        invoice_number: "ORD-KEEP-1",
        bill_type: "pakka",
        workflow: "order_first",
        order_status: "confirmed",
        payment_status: "unpaid",
        buyer: { name: "Keep Buyer Updated" },
        grand_total: 1000,
        amount_paid: 0,
        balance_due: 1000,
        products: [{ name: "Cotton Shirt", quantity: 10, rate: 100, amount: 1000 }],
        lines: [{ name: "Cotton Shirt", ordered_quantity: 10 }],
        shipments: [],
        transportation_costs: [],
        misc_costs: [],
      },
    });
    await refetchPromise;
    await waitFor(() => {
      expect(screen.getByText(/Keep Buyer Updated/)).toBeInTheDocument();
    });
  });

  it("debounces rapid value changes via useDebouncedValue and renders TablePagination controls when needed", () => {
    vi.useFakeTimers();

    function DebounceProbe({ val }: { val: string }) {
      const debounced = useDebouncedValue(val, 250);
      return <span data-testid="debounced">{debounced}</span>;
    }

    const { rerender } = render(<DebounceProbe val="a" />);
    expect(screen.getByTestId("debounced")).toHaveTextContent("a");
    rerender(<DebounceProbe val="ab" />);
    rerender(<DebounceProbe val="abc" />);
    expect(screen.getByTestId("debounced")).toHaveTextContent("a");

    act(() => {
      vi.advanceTimersByTime(250);
    });
    expect(screen.getByTestId("debounced")).toHaveTextContent("abc");

    const onPageChange = vi.fn();
    const { rerender: rerenderPager } = render(
      <TablePagination totalItems={10} page={1} pageSize={25} onPageChange={onPageChange} />
    );
    expect(screen.queryByText(/Page 1/)).not.toBeInTheDocument();

    rerenderPager(
      <TablePagination totalItems={60} page={1} pageSize={25} onPageChange={onPageChange} />
    );
    expect(screen.getByText("Showing 1–25 of 60")).toBeInTheDocument();
    expect(screen.getByText("Page 1 of 3")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(onPageChange).toHaveBeenCalledWith(2);
  });
});
