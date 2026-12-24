import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import WhatsAppInboxPage from "../../src/features/whatsapp/WhatsAppInboxPage";
import api from "../../src/lib/api";
import { toast } from "sonner";

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));

describe("WhatsAppInboxPage - Lifecycle States", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function renderInbox(initialEntry = "/whatsapp") {
    return render(
      <MemoryRouter initialEntries={[initialEntry]}>
        <Routes>
          <Route path="/whatsapp" element={<WhatsAppInboxPage />} />
          <Route path="/whatsapp/:conversationId" element={<WhatsAppInboxPage />} />
        </Routes>
      </MemoryRouter>
    );
  }

  it("loading state renders conversation loading indicator", () => {
    vi.spyOn(api, "get").mockReturnValue(new Promise(() => {}));
    renderInbox();
    expect(screen.getByText(/Loading WhatsApp conversations/i)).toBeInTheDocument();
  });

  it("empty state renders no conversations placeholder cleanly", async () => {
    vi.spyOn(api, "get").mockResolvedValue({ data: [] });
    renderInbox();

    await waitFor(() => {
      expect(screen.getByText("No WhatsApp conversations yet")).toBeInTheDocument();
    });
  });

  it("error state surfaces toast and banner when loading fails", async () => {
    vi.spyOn(api, "get").mockImplementation(async (url: string) => {
      if (url.includes("/whatsapp/connection")) {
        return { data: { connected: false, feature_status: "in_development" } };
      }
      throw new Error("Network error");
    });
    renderInbox();

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith("Failed to load WhatsApp conversations");
      expect(screen.getByText("Failed to load WhatsApp conversations")).toBeInTheDocument();
      expect(screen.getByText(/WhatsApp Inbox — In Development/i)).toBeInTheDocument();
    });
  });

  it("success state shows conversations, messages, AI badge, customer context, and sends reply when enabled", async () => {
    const conv = {
      id: "conv-1",
      contact_id: "contact-1",
      normalized_phone: "919876543210",
      display_name: "Acme Buyer",
      last_message_preview: "Need 200 Jute bags",
      last_message_direction: "inbound",
      last_message_at: "2026-12-02T00:00:00.000Z",
      last_customer_message_at: "2026-12-02T00:00:00.000Z",
      service_window_open: true,
      last_intent: "ORDER_INTENT",
      last_processing_status: "processed",
      unread_count: 1,
      has_customer_match: true,
      status: "open",
    };

    const detail = {
      conversation: { ...conv, unread_count: 0 },
      messages: [
        {
          id: "msg-1",
          conversation_id: "conv-1",
          direction: "inbound",
          from_phone: "919876543210",
          to_phone: "911122334455",
          contact_name: "Acme Buyer",
          type: "text",
          text: "Need 200 Jute bags",
          media_ref: null,
          bill_id: null,
          provider_status: "received",
          processing_status: "processed",
          failure_reason: null,
          ai_classification: { intent: "ORDER_INTENT", confidence: 0.94, reason: "Order quantity request" },
          linked_proposal_id: "prop-1",
          timestamp: "2026-12-02T00:00:00.000Z",
        },
      ],
      customerContext: {
        hasCustomerMatch: true,
        customerName: "Acme Buyer",
        totalInvoiced: 35400,
        totalReceived: 20000,
        outstandingBalance: 15400,
        matchingBills: [
          {
            id: "bill-1",
            invoice_number: "INV-2026-0001",
            bill_type: "pakka",
            order_status: "confirmed",
            grand_total: 35400,
            balance_due: 15400,
          },
        ],
        recentPayments: [],
      },
      linkedProposals: [
        {
          id: "prop-1",
          status: "PENDING_APPROVAL",
          intent: "ORDER_INTENT",
          version: 1,
          confidence: 0.94,
          missing_fields: [],
          clarification_question: null,
          rationale: "Extracted 200 Jute bags",
        },
      ],
    };

    vi.spyOn(api, "get").mockImplementation(async (url: string) => {
      if (url.includes("/whatsapp/connection")) {
        return { data: { connected: true, feature_status: "available" } };
      }
      if (url.includes("/whatsapp/conversations/conv-1/messages")) {
        return { data: detail };
      }
      return { data: [conv] };
    });

    const postSpy = vi.spyOn(api, "post").mockResolvedValue({ data: { id: "msg-2" } });
    const putSpy = vi.spyOn(api, "put").mockResolvedValue({
      data: { id: "conv-1", automation_paused: true, needs_human: false, opt_in_status: "opted_out" },
    });

    renderInbox();

    await waitFor(() => {
      expect(screen.getAllByText("Need 200 Jute bags").length).toBeGreaterThanOrEqual(1);
      expect(screen.getByText(/INV-2026-0001/)).toBeInTheDocument();
      expect(screen.getByText(/24h Window Open/)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Send Reply/i })).toBeEnabled();
    });

    // Take Over & Opt-Out controls
    fireEvent.click(screen.getByRole("button", { name: /Take Over/i }));
    await waitFor(() => {
      expect(putSpy).toHaveBeenCalledWith(
        "/whatsapp/conversations/conv-1/control",
        expect.objectContaining({ automation_paused: true })
      );
    });

    fireEvent.click(screen.getByRole("button", { name: /Opt Out/i }));
    await waitFor(() => {
      expect(putSpy).toHaveBeenCalledWith(
        "/whatsapp/conversations/conv-1/control",
        expect.objectContaining({ opt_in_status: "opted_out" })
      );
    });

    // Quick Send PDF & Remind buttons
    fireEvent.click(screen.getByRole("button", { name: /Send PDF/i }));
    await waitFor(() =>
      expect(postSpy).toHaveBeenCalledWith("/bills/bill-1/whatsapp", { phone: "919876543210" })
    );

    fireEvent.click(screen.getByRole("button", { name: /Remind/i }));
    await waitFor(() =>
      expect(postSpy).toHaveBeenCalledWith("/whatsapp/reminders", { billId: "bill-1", phone: "919876543210" })
    );

    fireEvent.change(screen.getByPlaceholderText(/Type reply within 24h customer window/i), {
      target: { value: "Received, reviewing order now." },
    });
    fireEvent.click(screen.getByRole("button", { name: /Send Reply/i }));

    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith(
        "/whatsapp/messages/",
        expect.objectContaining({
          conversationId: "conv-1",
          type: "text",
          text: "Received, reviewing order now.",
        })
      );
      expect(toast.success).toHaveBeenCalledWith("Message sent");
    });
  });

  it("disables reply composer and displays In Development banner when feature_status is in_development", async () => {
    const conv = {
      id: "conv-dev",
      contact_id: "contact-dev",
      normalized_phone: "919876543210",
      display_name: "Preview Buyer",
      last_message_preview: "Sample message",
      last_message_direction: "inbound",
      last_message_at: "2026-12-02T00:00:00.000Z",
      last_customer_message_at: "2026-12-02T00:00:00.000Z",
      service_window_open: true,
      last_intent: null,
      last_processing_status: "processed",
      unread_count: 0,
      has_customer_match: false,
      status: "open",
    };
    vi.spyOn(api, "get").mockImplementation(async (url: string) => {
      if (url.includes("/whatsapp/connection")) {
        return { data: { connected: false, feature_status: "in_development" } };
      }
      if (url.includes("/whatsapp/conversations/conv-dev/messages")) {
        return {
          data: {
            conversation: conv,
            messages: [],
            customerContext: {
              hasCustomerMatch: false,
              customerName: null,
              totalInvoiced: 0,
              totalReceived: 0,
              outstandingBalance: 0,
              matchingBills: [],
              recentPayments: [],
            },
            linkedProposals: [],
          },
        };
      }
      return { data: [conv] };
    });

    renderInbox();

    await waitFor(() => {
      expect(screen.getByText(/WhatsApp Inbox — In Development/i)).toBeInTheDocument();
      expect(screen.getByPlaceholderText(/WhatsApp messaging is currently in development/i)).toBeDisabled();
      expect(screen.getByRole("button", { name: /Send Reply/i })).toBeDisabled();
    });
  });
});
