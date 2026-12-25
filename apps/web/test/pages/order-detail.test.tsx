import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import OrderDetailPage from "../../src/features/bills/OrderDetailPage";
import api from "../../src/lib/api";
import { toast } from "sonner";

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));

describe("OrderDetailPage - Lifecycle States", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("loading state displays Loading order indicator", () => {
    vi.spyOn(api, "get").mockReturnValue(new Promise(() => {}));
    render(
      <MemoryRouter initialEntries={["/bills/order/order-1"]}>
        <Routes>
          <Route path="/bills/order/:id" element={<OrderDetailPage />} />
        </Routes>
      </MemoryRouter>
    );
    expect(screen.getByText("Loading order…")).toBeInTheDocument();
  });

  it("empty state displays Order not found when bill is null", async () => {
    vi.spyOn(api, "get").mockImplementation(async (url: string) => {
      if (url.includes("/bills/order-1/")) return { data: null };
      return { data: [] };
    });

    render(
      <MemoryRouter initialEntries={["/bills/order/order-1"]}>
        <Routes>
          <Route path="/bills/order/:id" element={<OrderDetailPage />} />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText("Order not found.")).toBeInTheDocument();
    });
  });

  it("error state handles API failure and triggers error toast", async () => {
    vi.spyOn(api, "get").mockRejectedValue(new Error("Network failed"));

    render(
      <MemoryRouter initialEntries={["/bills/order/order-1"]}>
        <Routes>
          <Route path="/bills/order/:id" element={<OrderDetailPage />} />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith("Failed to load order");
    });
  });

  it("success state renders bill summary, items, and workflow sections", async () => {
    vi.spyOn(api, "get").mockImplementation(async (url: string) => {
      if (url.includes("/assignments/")) return { data: [] };
      if (url.includes("/workers/")) return { data: [{ id: "w1", name: "Ramesh" }] };
      if (url.includes("/inventory/")) return { data: [] };
      return {
        data: {
          id: "order-1",
          invoice_number: "INV-2026-0001",
          bill_type: "pakka",
          buyer: { name: "Acme Buyer Pvt Ltd", phone: "9876543210" },
          products: [{ name: "Handloom Saree", quantity: 5, rate: 2000 }],
          grand_total: 10000,
          created_at: new Date().toISOString(),
        },
      };
    });

    render(
      <MemoryRouter initialEntries={["/bills/order/order-1"]}>
        <Routes>
          <Route path="/bills/order/:id" element={<OrderDetailPage />} />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText("INV-2026-0001")).toBeInTheDocument();
      expect(screen.getByText(/Acme Buyer Pvt Ltd/)).toBeInTheDocument();
      expect(screen.getByText("Production")).toBeInTheDocument();
    });
  });

  it("renders movement history and line unit in progress table", async () => {
    vi.spyOn(api, "get").mockImplementation(async (url: string) => {
      if (url.includes("/assignments/")) return { data: [] };
      if (url.includes("/workers/"))
        return {
          data: [
            { id: "w1", name: "Active Ramesh", is_active: true },
            { id: "w2", name: "Inactive Suresh", is_active: false },
          ],
        };
      if (url.includes("/inventory/movements"))
        return {
          data: [
            {
              id: "m1",
              company_id: "c1",
              date: "2026-03-01T10:00:00Z",
              type: "raw_issue",
              item_name: "Raw Silk",
              quantity: 20,
              worker_id: "w1",
              notes: "Initial distribution",
              created_at: "2026-03-01T10:00:00Z",
            },
          ],
        };
      if (url.includes("/inventory/raw/"))
        return { data: [{ id: "r1", name: "Raw Silk", unit: "kg", quantity: 50 }] };
      return {
        data: {
          id: "order-1",
          invoice_number: "INV-2026-0002",
          bill_type: "pakka",
          buyer: { name: "Test Buyer" },
          products: [{ name: "Handloom Saree", quantity: 5, rate: 2000, unit: "pieces" }],
          grand_total: 10000,
          created_at: new Date().toISOString(),
        },
      };
    });

    render(
      <MemoryRouter initialEntries={["/bills/order/order-1"]}>
        <Routes>
          <Route path="/bills/order/:id" element={<OrderDetailPage />} />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText("Movement History")).toBeInTheDocument();
      expect(screen.getByText("Raw Issue")).toBeInTheDocument();
      expect(screen.getByText("Raw Silk")).toBeInTheDocument();
      expect(screen.getByText("Worker: Active Ramesh")).toBeInTheDocument();
      expect(screen.getByText("5 pieces")).toBeInTheDocument();
    });
  });

  it("submits confirmed_amount override when custom profit is entered in ProfitConfirmationModal", async () => {
    vi.spyOn(api, "get").mockImplementation(async (url: string) => {
      if (url.includes("/profit-preview/")) {
        return {
          data: {
            revenue_collected: 10000,
            cost_breakdown: {
              material_cost: 0,
              worker_cost: 0,
              transportation_cost: 0,
              misc_cost: 0,
            },
            payment_fraction: 1,
            suggested_profit: 10000,
            lines: [],
          },
        };
      }
      if (url.includes("/assignments/") || url.includes("/workers/") || url.includes("/inventory/")) {
        return { data: [] };
      }
      return {
        data: {
          id: "order-1",
          invoice_number: "INV-2026-0003",
          bill_type: "pakka",
          workflow: "order_first",
          order_status: "shipped",
          buyer: { name: "Profit Buyer" },
          products: [{ name: "Handloom Saree", quantity: 5, rate: 2000 }],
          grand_total: 10000,
          amount_received: 10000,
          balance_due: 0,
          profit_confirmed: false,
          created_at: new Date().toISOString(),
        },
      };
    });

    const postSpy = vi.spyOn(api, "post").mockResolvedValue({
      data: {
        id: "order-1",
        invoice_number: "INV-2026-0003",
        bill_type: "pakka",
        workflow: "order_first",
        order_status: "closed",
        profit_confirmed: true,
        profit_confirmed_amount: 8000,
      },
    });

    render(
      <MemoryRouter initialEntries={["/bills/order/order-1"]}>
        <Routes>
          <Route path="/bills/order/:id" element={<OrderDetailPage />} />
        </Routes>
      </MemoryRouter>
    );

    const openModalBtn = await screen.findByRole("button", { name: /Confirm Profit/i });
    fireEvent.click(openModalBtn);

    await screen.findByText(/Suggested profit/i);

    fireEvent.click(screen.getByLabelText(/Enter a different profit amount instead/i));
    fireEvent.change(screen.getByPlaceholderText(/e\.g\. 10000/i), { target: { value: "8000" } });

    const confirmButtons = screen.getAllByRole("button", { name: /^Confirm Profit$/i });
    fireEvent.click(confirmButtons[confirmButtons.length - 1]);

    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith("/bills/order-1/confirm-profit/", {
        confirmed_amount: 8000,
      });
    });
    expect(toast.success).toHaveBeenCalledWith("Profit confirmed");
  });

  it("exposes raw cost_price and price_per_unit in AssignWorkerModal and distinguishes unknown cost in ProfitConfirmationModal", async () => {
    vi.spyOn(api, "get").mockImplementation(async (url: string) => {
      if (url.includes("/assignments/")) return { data: [] };
      if (url.includes("/workers/")) return { data: [{ id: "w1", name: "Active Ramesh", is_active: true }] };
      if (url.includes("/inventory/raw/")) {
        return {
          data: [
            { id: "r1", name: "Unpriced Yarn", unit: "kg", quantity: 50, cost_price: 0 },
            { id: "r2", name: "Priced Silk", unit: "kg", quantity: 30, cost_price: 250 },
          ],
        };
      }
      if (url.includes("/inventory/movements")) return { data: [] };
      if (url.includes("/profit-preview/")) {
        return {
          data: {
            revenue_collected: 5000,
            cost_breakdown: { material_cost: 0, worker_cost: 0, transportation_cost: 0, misc_cost: 0 },
            payment_fraction: 1,
            suggested_profit: 5000,
            lines: [
              { name: "Unpriced Yarn (Saree)", quantity: 5, unit_cost: 0, line_cost: 0, cost_known: false },
              { name: "Priced Silk (Dupatta)", quantity: 0, unit_cost: 250, line_cost: 0, cost_known: true },
            ],
          },
        };
      }
      return {
        data: {
          id: "order-1",
          invoice_number: "INV-2026-0004",
          bill_type: "pakka",
          workflow: "order_first",
          order_status: "shipped",
          buyer: { name: "Cost Test Buyer" },
          products: [{ name: "Saree", quantity: 10, rate: 500 }],
          grand_total: 5000,
          created_at: new Date().toISOString(),
        },
      };
    });
    const postSpy = vi.spyOn(api, "post").mockResolvedValue({ data: { id: "assign-1" } });

    render(
      <MemoryRouter initialEntries={["/bills/order/order-1"]}>
        <Routes>
          <Route path="/bills/order/:id" element={<OrderDetailPage />} />
        </Routes>
      </MemoryRouter>
    );

    const assignBtn = await screen.findByRole("button", { name: /Assign to Worker/i });
    fireEvent.click(assignBtn);

    expect(screen.getByText(/Unpriced Yarn \(50 kg in stock · Cost unknown\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Raw cost is unknown; profit preview will flag this material/i)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Raw Material Item \*/i), { target: { value: "r2" } });
    const costInput = screen.getByLabelText(/Raw Cost \/ Unit/i) as HTMLInputElement;
    expect(costInput.value).toBe("250");

    fireEvent.change(screen.getByLabelText(/Target Output Qty \*/i), { target: { value: "5" } });
    fireEvent.click(screen.getByRole("button", { name: /Assign & Issue Raw/i }));

    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith(
        "/workers/w1/materials/",
        expect.objectContaining({
          raw_item_id: "r2",
          price_per_unit: 250,
          quantity: 5,
        })
      );
    });

    const profitBtn = screen.getByRole("button", { name: /^Confirm Profit$/i });
    fireEvent.click(profitBtn);

    await screen.findByText(/Includes unknown cost/i);
    expect(screen.getByText("Cost unknown")).toBeInTheDocument();
    const pricedLineRow = screen.getByText("Priced Silk (Dupatta)").closest("div");
    expect(pricedLineRow).toHaveTextContent("₹0");
  });

  it("FIX 8: renders human-readable Partially Shipped status label", async () => {
    vi.spyOn(api, "get").mockImplementation(async (url: string) => {
      if (url.includes("/assignments/")) return { data: [] };
      if (url.includes("/workers/")) return { data: [] };
      if (url.includes("/inventory/raw/")) return { data: [] };
      if (url.includes("/inventory/movements")) return { data: [] };
      return {
        data: {
          id: "order-partial",
          invoice_number: "INV-2026-0099",
          bill_type: "pakka",
          workflow: "order_first",
          order_status: "partially_shipped",
          buyer: { name: "Partial Ship Buyer" },
          products: [{ name: "Linen Shirt", quantity: 10, rate: 500 }],
          grand_total: 5000,
          created_at: new Date().toISOString(),
        },
      };
    });

    render(
      <MemoryRouter initialEntries={["/bills/order/order-partial"]}>
        <Routes>
          <Route path="/bills/order/:id" element={<OrderDetailPage />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByText("Partially Shipped")).toBeInTheDocument();
  });

  it("opens WhatsApp recipient confirmation modal and dispatches via /bills/:id/whatsapp/ when WhatsApp is enabled", async () => {
    vi.spyOn(api, "get").mockImplementation(async (url: string) => {
      if (url.includes("/whatsapp/connection")) return { data: { connected: true, feature_status: "available" } };
      if (url.includes("/whatsapp/")) return { data: [] };
      if (url.includes("/assignments/")) return { data: [] };
      if (url.includes("/workers/")) return { data: [] };
      if (url.includes("/inventory/raw/")) return { data: [] };
      if (url.includes("/inventory/movements")) return { data: [] };
      return {
        data: {
          id: "order-wa",
          invoice_number: "INV-2026-0777",
          bill_type: "pakka",
          workflow: "order_first",
          order_status: "confirmed",
          buyer: { name: "WA Buyer", phone: "9876543210" },
          products: [{ name: "Desk", quantity: 1, rate: 5000 }],
          grand_total: 5000,
          created_at: new Date().toISOString(),
        },
      };
    });
    const postSpy = vi.spyOn(api, "post").mockResolvedValue({
      data: {
        messageId: "m-wa-1",
        providerMessageId: "wamid.out.777",
        status: "sent",
        billId: "order-wa",
      },
    });

    render(
      <MemoryRouter initialEntries={["/bills/order/order-wa"]}>
        <Routes>
          <Route path="/bills/order/:id" element={<OrderDetailPage />} />
        </Routes>
      </MemoryRouter>
    );

    const waBtn = await screen.findByRole("button", { name: /^WhatsApp$/i });
    fireEvent.click(waBtn);

    expect(await screen.findByText("Send Invoice via WhatsApp")).toBeInTheDocument();
    const templateInput = screen.getByLabelText(/Delivery Mode \/ Template Name/i) as HTMLInputElement;
    expect(templateInput.value).toBe("document");
    expect(templateInput).toBeRequired();
    fireEvent.click(screen.getByRole("button", { name: /Confirm & Send/i }));

    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith("/bills/order-wa/whatsapp/", {
        phoneNumber: "9876543210",
        template: "document",
      });
      expect(toast.success).toHaveBeenCalledWith("Bill sent to 9876543210 on WhatsApp");
      expect(screen.getByText("WhatsApp: sent")).toBeInTheDocument();
    });
  });

  it("allows custom required template name in Send Invoice via WhatsApp modal", async () => {
    vi.spyOn(api, "get").mockImplementation(async (url: string) => {
      if (url.includes("/whatsapp/connection")) return { data: { connected: true, feature_status: "available" } };
      if (url.includes("/whatsapp/templates")) {
        return { data: [{ name: "bill_share", status: "APPROVED", language: "en_US" }] };
      }
      if (url.includes("/whatsapp/")) return { data: [] };
      if (url.includes("/assignments/")) return { data: [] };
      if (url.includes("/workers/")) return { data: [] };
      if (url.includes("/inventory/raw/")) return { data: [] };
      if (url.includes("/inventory/movements")) return { data: [] };
      return {
        data: {
          id: "order-wa-tpl",
          invoice_number: "INV-2026-0779",
          bill_type: "pakka",
          workflow: "order_first",
          order_status: "confirmed",
          buyer: { name: "Template Buyer", phone: "9876543210" },
          products: [{ name: "Desk", quantity: 1, rate: 5000 }],
          grand_total: 5000,
          created_at: new Date().toISOString(),
        },
      };
    });
    const postSpy = vi.spyOn(api, "post").mockResolvedValue({
      data: {
        messageId: "msg-wa-tpl",
        providerMessageId: "wamid.out.888",
        status: "sent",
        billId: "order-wa-tpl",
      },
    });

    render(
      <MemoryRouter initialEntries={["/bills/order/order-wa-tpl"]}>
        <Routes>
          <Route path="/bills/order/:id" element={<OrderDetailPage />} />
        </Routes>
      </MemoryRouter>
    );

    const waBtn = await screen.findByRole("button", { name: /^WhatsApp$/i });
    fireEvent.click(waBtn);

    const templateInput = await screen.findByLabelText(/Delivery Mode \/ Template Name/i);
    fireEvent.change(templateInput, { target: { value: "bill_share" } });
    fireEvent.click(screen.getByRole("button", { name: /Confirm & Send/i }));

    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith("/bills/order-wa-tpl/whatsapp/", {
        phoneNumber: "9876543210",
        template: "bill_share",
      });
    });
  });

  it("shows In Development badge and disables WhatsApp send modal when feature_status is in_development", async () => {
    vi.spyOn(api, "get").mockImplementation(async (url: string) => {
      if (url.includes("/whatsapp/connection")) return { data: { connected: false, feature_status: "in_development" } };
      if (url.includes("/whatsapp/")) return { data: [] };
      if (url.includes("/assignments/")) return { data: [] };
      if (url.includes("/workers/")) return { data: [] };
      if (url.includes("/inventory/raw/")) return { data: [] };
      if (url.includes("/inventory/movements")) return { data: [] };
      return {
        data: {
          id: "order-wa-dev",
          invoice_number: "INV-2026-0778",
          bill_type: "pakka",
          workflow: "order_first",
          order_status: "confirmed",
          buyer: { name: "Dev Buyer", phone: "9876543210" },
          products: [{ name: "Desk", quantity: 1, rate: 5000 }],
          grand_total: 5000,
          created_at: new Date().toISOString(),
        },
      };
    });

    render(
      <MemoryRouter initialEntries={["/bills/order/order-wa-dev"]}>
        <Routes>
          <Route path="/bills/order/:id" element={<OrderDetailPage />} />
        </Routes>
      </MemoryRouter>
    );

    const waBtn = await screen.findByRole("button", { name: /WhatsApp\s*In Dev/i });
    fireEvent.click(waBtn);

    expect(await screen.findByText(/WhatsApp Sharing — In Development/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Confirm & Send/i })).toBeDisabled();
  });
});
