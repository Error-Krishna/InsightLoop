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
