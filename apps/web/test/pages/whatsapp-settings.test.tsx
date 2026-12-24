import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import WhatsAppSettingsPage from "../../src/features/whatsapp/WhatsAppSettingsPage";
import api from "../../src/lib/api";
import { toast } from "sonner";

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));

describe("WhatsAppSettingsPage - Lifecycle States", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("loading state renders loading indicator while fetching connection status", () => {
    vi.spyOn(api, "get").mockReturnValue(new Promise(() => {}));
    render(<WhatsAppSettingsPage />);
    expect(screen.getByText(/Loading WhatsApp integration status/i)).toBeInTheDocument();
  });

  it("empty state shows NOT_CONNECTED setup prompt when no WhatsApp account is linked", async () => {
    vi.spyOn(api, "get").mockResolvedValue({
      data: {
        connected: false,
        provider: "meta",
        onboarding_mode: null,
        status: "NOT_CONNECTED",
        waba_id: null,
        phone_number_id: null,
        display_number: null,
        permissions: [],
        token_configured: false,
        connected_by: null,
        last_webhook_at: null,
        last_send_at: null,
        last_receive_at: null,
        last_error: null,
        updated_at: null,
      },
    });
    render(<WhatsAppSettingsPage />);

    await waitFor(() => {
      expect(screen.getByText("No WhatsApp Business number connected yet")).toBeInTheDocument();
      expect(screen.getByText("NOT_CONNECTED")).toBeInTheDocument();
    });
  });

  it("error state displays error banner and notifies on connection or save failure", async () => {
    vi.spyOn(api, "get").mockRejectedValueOnce(new Error("Network error"));
    render(<WhatsAppSettingsPage />);

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith("Failed to load WhatsApp connection status");
      expect(screen.getByText("Failed to load WhatsApp connection status")).toBeInTheDocument();
    });
  });

  it("success state connects credentials, sends test message, and disconnects cleanly when feature is available", async () => {
    let currentState: "NOT_CONNECTED" | "CONNECTED" | "DISCONNECTED" = "NOT_CONNECTED";

    vi.spyOn(api, "get").mockImplementation(async () => ({
      data: {
        connected: currentState === "CONNECTED",
        feature_status: "available",
        provider: "meta",
        onboarding_mode: currentState === "NOT_CONNECTED" ? null : "manual_pilot",
        status: currentState,
        waba_id: currentState === "NOT_CONNECTED" ? null : "waba-123",
        phone_number_id: currentState === "NOT_CONNECTED" ? null : "pn-456",
        display_number: currentState === "NOT_CONNECTED" ? null : "919876543210",
        permissions: [],
        token_configured: currentState === "CONNECTED",
        connected_by: currentState === "NOT_CONNECTED" ? null : "owner@example.com",
        last_webhook_at: null,
        last_send_at: null,
        last_receive_at: null,
        last_error: null,
        updated_at: currentState === "NOT_CONNECTED" ? null : "2026-12-02T00:00:00.000Z",
      },
    }));

    vi.spyOn(api, "post").mockImplementation(async (url: string) => {
      if (url === "/whatsapp/connect") {
        currentState = "CONNECTED";
        return {
          data: {
            connected: true,
            feature_status: "available",
            provider: "meta",
            onboarding_mode: "manual_pilot",
            status: "CONNECTED",
            waba_id: "waba-123",
            phone_number_id: "pn-456",
            display_number: "919876543210",
            permissions: [],
            token_configured: true,
            connected_by: "owner@example.com",
            last_webhook_at: null,
            last_send_at: null,
            last_receive_at: null,
            last_error: null,
            updated_at: "2026-12-02T00:00:00.000Z",
          },
        };
      }
      if (url === "/whatsapp/test-send") {
        return { data: { messageId: "m1", providerMessageId: "wamid.123", status: "sent", correlationId: "c1" } };
      }
      if (url === "/whatsapp/disconnect") {
        currentState = "DISCONNECTED";
        return {
          data: {
            connected: false,
            feature_status: "available",
            provider: "meta",
            onboarding_mode: "manual_pilot",
            status: "DISCONNECTED",
            waba_id: "waba-123",
            phone_number_id: "pn-456",
            display_number: "919876543210",
            permissions: [],
            token_configured: false,
            connected_by: "owner@example.com",
            last_webhook_at: null,
            last_send_at: null,
            last_receive_at: null,
            last_error: null,
            updated_at: "2026-12-02T00:01:00.000Z",
          },
        };
      }
      return { data: {} };
    });

    render(<WhatsAppSettingsPage />);

    await waitFor(() => {
      expect(screen.getByLabelText("WABA ID")).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText("WABA ID"), { target: { value: "waba-123" } });
    fireEvent.change(screen.getByLabelText("Phone Number ID"), { target: { value: "pn-456" } });
    fireEvent.change(screen.getByLabelText("Display Phone Number"), { target: { value: "9876543210" } });
    fireEvent.change(screen.getByLabelText("Meta System User / Test Access Token"), {
      target: { value: "EAAB_valid_test_token_999" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Save Connection/i }));

    await waitFor(() => {
      expect(screen.getByText("CONNECTED")).toBeInTheDocument();
      expect(toast.success).toHaveBeenCalledWith("WhatsApp Business connection saved");
    });

    fireEvent.change(screen.getByLabelText("Recipient Phone"), { target: { value: "9811112222" } });
    fireEvent.click(screen.getByRole("button", { name: /Send Test Message/i }));

    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith("Test message sent (wamid.123)");
    });

    fireEvent.click(screen.getByRole("button", { name: /Disconnect WhatsApp/i }));
    fireEvent.click(screen.getByRole("button", { name: /Confirm Disconnect/i }));

    await waitFor(() => {
      expect(screen.getByText("DISCONNECTED")).toBeInTheDocument();
      expect(toast.success).toHaveBeenCalledWith("WhatsApp account disconnected cleanly (history preserved)");
    });
  });

  it("supports management tabs (Automations, Templates, Admin Assistant & Team, Analytics & Retry)", async () => {
    vi.spyOn(api, "get").mockImplementation(async (url: string) => {
      if (url.includes("/whatsapp/onboarding/config")) {
        return {
          data: {
            embedded_signup_enabled: true,
            meta_app_id: "app-1",
            embedded_signup_config_id: "cfg-1",
            graph_api_version: "v21.0",
            coexistence_supported: true,
          },
        };
      }
      if (url.includes("/whatsapp/automations")) {
        return {
          data: [
            {
              event_key: "invoice_created",
              enabled: true,
              mode: "auto_send",
              template_name: "bill_share",
              language_code: "en_US",
              attach_pdf: true,
              custom_note: null,
            },
          ],
        };
      }
      if (url.includes("/whatsapp/templates")) {
        return {
          data: [
            {
              id: "tpl-1",
              name: "bill_share",
              category: "UTILITY",
              language: "en_US",
              status: "APPROVED",
              rejected_reason: null,
              usage_count: 14,
              last_synced_at: "2026-12-02T00:00:00.000Z",
            },
          ],
        };
      }
      if (url.includes("/whatsapp/admin-users")) {
        return {
          data: [
            {
              id: "adm-1",
              normalized_phone: "919800000000",
              display_name: "SSJ Owner",
              email: "owner@ssj.in",
              role: "owner",
              is_active: true,
              last_active_at: null,
            },
          ],
        };
      }
      if (url.includes("/whatsapp/assistant-logs")) {
        return {
          data: [
            {
              id: "log-1",
              actor_phone: "919800000000",
              actor_name: "SSJ Owner",
              actor_role: "owner",
              message_type: "text",
              input_text: "Show today sales",
              intent: "SALES_SUMMARY",
              action_taken: "sales_summary",
              status: "completed",
              created_at: "2026-12-02T00:00:00.000Z",
            },
          ],
        };
      }
      if (url.includes("/whatsapp/analytics")) {
        return {
          data: {
            summary: {
              messages_submitted: 20,
              messages_accepted: 19,
              messages_delivered: 17,
              delivery_rate_pct: 85,
              messages_read: 12,
              messages_failed: 1,
              messages_inbound: 10,
              total_conversations: 8,
              active_customers_replied: 6,
              customer_response_rate_pct: 75,
              human_takeover_conversations: 1,
              failed_outbox_jobs: 1,
            },
            outbox_jobs: [
              {
                id: "job-1",
                event_key: "invoice_created",
                recipient_phone: "919811111111",
                recipient_name: "ABC Traders",
                status: "failed",
                attempts: 1,
                max_attempts: 3,
                last_error: "Meta 500",
                created_at: "2026-12-02T00:00:00.000Z",
              },
            ],
          },
        };
      }
      return {
        data: {
          connected: true,
          feature_status: "available",
          provider: "meta",
          onboarding_mode: "coexistence",
          status: "CONNECTED",
          waba_id: "waba-1",
          phone_number_id: "pn-1",
          display_number: "919800000001",
          permissions: [],
          token_configured: true,
          connected_by: "owner@ssj.in",
          verified_name: "Shiv Shambhu Jute",
          quality_rating: "GREEN",
          messaging_limit_tier: "TIER_1K",
          coexistence_status: "COEXISTENCE_ACTIVE",
          last_webhook_at: null,
          last_send_at: null,
          last_receive_at: null,
          last_error: null,
          updated_at: "2026-12-02T00:00:00.000Z",
        },
      };
    });

    const putSpy = vi.spyOn(api, "put").mockResolvedValue({ data: {} });
    const postSpy = vi.spyOn(api, "post").mockResolvedValue({ data: { status: "sent" } });

    render(<WhatsAppSettingsPage />);
    await waitFor(() => expect(screen.getByText("Shiv Shambhu Jute")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: /Automations/i }));
    await waitFor(() => expect(screen.getByText("Business Event Automations")).toBeInTheDocument());
    fireEvent.click(screen.getByLabelText(/Attach PDF/i));
    await waitFor(() => expect(putSpy).toHaveBeenCalledWith("/whatsapp/automations", expect.any(Object)));

    fireEvent.click(screen.getByRole("button", { name: /Templates/i }));
    await waitFor(() => expect(screen.getByText("bill_share")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: /Sync from Meta/i }));
    await waitFor(() => expect(postSpy).toHaveBeenCalledWith("/whatsapp/templates/sync"));

    fireEvent.click(screen.getByRole("button", { name: /Admin Assistant & Team/i }));
    await waitFor(() => expect(screen.getByText("Show today sales")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: /Analytics & Health/i }));
    await waitFor(() => expect(screen.getByText("75%")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: /^Retry$/i }));
    await waitFor(() => expect(postSpy).toHaveBeenCalledWith("/whatsapp/outbox/job-1/retry"));
  });

  it("marks page as In Development and disables connect/send controls when feature_status is in_development", async () => {
    vi.spyOn(api, "get").mockResolvedValue({
      data: {
        connected: false,
        feature_status: "in_development",
        provider: "meta",
        onboarding_mode: null,
        status: "NOT_CONNECTED",
        waba_id: null,
        phone_number_id: null,
        display_number: null,
        permissions: [],
        token_configured: false,
        connected_by: null,
        last_webhook_at: null,
        last_send_at: null,
        last_receive_at: null,
        last_error: null,
        updated_at: null,
      },
    });

    render(<WhatsAppSettingsPage />);

    await waitFor(() => {
      expect(screen.getByText(/WhatsApp Business Integration — In Development/i)).toBeInTheDocument();
      expect(screen.getByText("In Development")).toBeInTheDocument();
    });

    expect(screen.getByRole("button", { name: /Save Connection/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Send Test Message/i })).toBeDisabled();
    expect(screen.getByLabelText("WABA ID")).toBeDisabled();
  });
});
