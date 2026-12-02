import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import ApprovalsCenterPage from "../../src/features/approvals/ApprovalsCenterPage";
import api from "../../src/lib/api";
import { toast } from "sonner";

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));

describe("ApprovalsCenterPage - Lifecycle States", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function renderPage() {
    return render(
      <MemoryRouter>
        <ApprovalsCenterPage />
      </MemoryRouter>
    );
  }

  it("loading state renders loading indicator", () => {
    vi.spyOn(api, "get").mockReturnValue(new Promise(() => {}));
    renderPage();
    expect(screen.getByText(/Loading approval proposals/i)).toBeInTheDocument();
  });

  it("empty state shows placeholder when no proposals match filter", async () => {
    vi.spyOn(api, "get").mockResolvedValue({ data: { counts: {}, items: [] } });
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("No proposals in this view")).toBeInTheDocument();
    });
  });

  it("error state surfaces toast and banner when loading fails", async () => {
    vi.spyOn(api, "get").mockRejectedValueOnce(new Error("API down"));
    renderPage();
    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith("Failed to load approval proposals");
      expect(screen.getByText("Failed to load approval proposals")).toBeInTheDocument();
    });
  });

  it("success state renders pending proposal, approves with version lock, and shows audit logs", async () => {
    const proposal = {
      id: "prop-1",
      version: 1,
      status: "PENDING_APPROVAL",
      source_type: "business_note",
      source_id: "note-1",
      source_channel: "website",
      actor_label: "owner@example.com",
      original_text: "Received 5000 from Client X",
      intent: "RECEIVE_PAYMENT",
      confidence: 0.95,
      missing_fields: [],
      clarification_question: null,
      rationale: "Allocate to INV-1",
      warnings: [],
      operations: [
        {
          action_id: "act-1",
          action_code: "RECORD_CUSTOMER_RECEIPT",
          classification: "INVOICE_RECEIPT",
          bill_id: "bill-1",
          amount: 5000,
          account_name: "HDFC Bank",
          before_summary: "Balance: ₹5000",
          after_summary: "Remaining: ₹0",
        },
      ],
      executed_record_ids: [],
      journal_group_id: null,
      failure_reason: null,
      rejection_reason: null,
      created_at: "2026-12-02T00:00:00.000Z",
    };

    vi.spyOn(api, "get").mockImplementation(async (url: string) => {
      if (url.includes("/audit")) {
        return {
          data: [
            {
              id: "log-1",
              event_type: "CREATED",
              actor_email: "owner@example.com",
              actor_role: "owner",
              timestamp: "2026-12-02T00:00:00.000Z",
            },
          ],
        };
      }
      return {
        data: {
          counts: { PENDING_APPROVAL: 1 },
          items: [proposal],
        },
      };
    });

    const postSpy = vi.spyOn(api, "post").mockResolvedValue({
      data: { ...proposal, status: "EXECUTED" },
    });

    renderPage();

    await waitFor(() => {
      expect(screen.getByText("RECEIVE_PAYMENT")).toBeInTheDocument();
      expect(screen.getByText(/RECORD_CUSTOMER_RECEIPT/)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: /Audit/i }));
    await waitFor(() => {
      expect(screen.getByText("Proposal Audit Trail")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole("button", { name: /Close/i }));

    fireEvent.click(screen.getByRole("button", { name: /Approve & Execute/i }));
    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith("/business-actions/prop-1/approve/", { version: 1 });
      expect(toast.success).toHaveBeenCalledWith("Proposal approved and executed");
    });
  });

  it("edits NEEDS_CLARIFICATION proposal with null fields and worker selector cleanly", async () => {
    const proposal = {
      id: "prop-edit-1",
      version: 1,
      status: "NEEDS_CLARIFICATION",
      source_type: "business_note",
      source_id: "note-2",
      source_channel: "website",
      actor_label: "owner@example.com",
      original_text: "amount 500 recieved and sent directly to worker x",
      intent: "FINANCIAL_SETTLEMENT",
      confidence: 0.98,
      missing_fields: ["worker_id", "bill_id"],
      clarification_question: null,
      rationale: "Two-step settlement",
      warnings: [],
      operations: [
        {
          action_id: "act-rec",
          action_code: "RECORD_CUSTOMER_RECEIPT",
          classification: "INVOICE_RECEIPT",
          amount: 500,
          account_name: "Cash / Bank Account",
          expense_category: null,
          notes: "Received 500",
        },
        {
          action_id: "act-pay",
          action_code: "RECORD_WORKER_PAYMENT",
          classification: "WORKER_WAGE_EXPENSE",
          amount: 500,
          account_name: "Cash / Bank Account",
          expense_category: null,
          worker_id: null,
          worker_name: "x",
          notes: "Sent 500 to worker x",
        },
      ],
      executed_record_ids: [],
      journal_group_id: null,
      failure_reason: null,
      rejection_reason: null,
      created_at: "2026-12-02T00:00:00.000Z",
    };

    vi.spyOn(api, "get").mockImplementation(async (url: string) => {
      if (url.startsWith("/bills")) return { data: [] };
      if (url.startsWith("/workers")) return { data: [{ id: "w-1", name: "Ramesh", skill: "Weaver" }] };
      return { data: { counts: { NEEDS_CLARIFICATION: 1 }, items: [proposal] } };
    });
    const patchSpy = vi.spyOn(api, "patch").mockResolvedValue({ data: { ...proposal, version: 2, status: "PENDING_APPROVAL" } });

    renderPage();
    await waitFor(() => expect(screen.getByText("FINANCIAL_SETTLEMENT")).toBeInTheDocument());
    expect(screen.getByText(/Missing \/ invalid fields:/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Edit Fields/i }));
    await waitFor(() => expect(screen.getByText(/Edit & Revalidate Proposal/i)).toBeInTheDocument());

    const selects = screen.getAllByLabelText("Classification");
    // Scoped dropdown prevents WORKER_* options on customer receipts and CUSTOMER_* options on worker payments
    expect(selects[0].querySelectorAll("option")).toHaveLength(2);
    expect(selects[1].querySelectorAll("option")).toHaveLength(3);
    fireEvent.change(selects[0], { target: { value: "CUSTOMER_ADVANCE" } });
    fireEvent.change(await screen.findByLabelText(/Worker/i), { target: { value: "w-1" } });
    fireEvent.click(screen.getByRole("button", { name: /Save & Revalidate/i }));

    await waitFor(() => {
      expect(patchSpy).toHaveBeenCalledWith(
        "/business-actions/prop-edit-1/",
        expect.objectContaining({
          version: 1,
          operations: expect.arrayContaining([
            expect.objectContaining({ action_id: "act-rec", classification: "CUSTOMER_ADVANCE", expense_category: undefined }),
            expect.objectContaining({ action_id: "act-pay", worker_id: "w-1", expense_category: undefined }),
          ]),
        })
      );
      expect(toast.success).toHaveBeenCalledWith("Proposal updated and revalidated");
    });
  });
});
