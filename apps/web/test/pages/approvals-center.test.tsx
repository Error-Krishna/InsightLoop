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
});
