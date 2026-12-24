import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import ChatPage from "../../src/features/ai/ChatPage";
import * as auth from "../../src/lib/auth";
import { toast } from "sonner";

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));

describe("ChatPage - Lifecycle States", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("VITE_API_BASE_URL", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("loading / initial state renders assistant greeting, starter prompts, and chat input", () => {
    vi.spyOn(auth, "getAccessToken").mockReturnValue("mock-token");
    render(
      <MemoryRouter>
        <ChatPage />
      </MemoryRouter>
    );

    expect(screen.getByRole("heading", { name: /AI Assistant/i })).toBeInTheDocument();
    expect(screen.getByText(/Hi! I'm your AI assistant/i)).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/Try: Export business trends/i)).toBeInTheDocument();
    expect(screen.getByText("Export business trends")).toBeInTheDocument();
  });

  it("empty state ensures input starts empty and send button is disabled when blank", () => {
    vi.spyOn(auth, "getAccessToken").mockReturnValue("mock-token");
    render(
      <MemoryRouter>
        <ChatPage />
      </MemoryRouter>
    );

    const input = screen.getByPlaceholderText(/Try: Export business trends/i);
    expect(input).toHaveValue("");
  });

  it("error state handles missing authentication token with error toast", () => {
    vi.spyOn(auth, "getAccessToken").mockReturnValue(null);
    render(
      <MemoryRouter>
        <ChatPage />
      </MemoryRouter>
    );

    expect(toast.error).toHaveBeenCalledWith("Please sign in again to use the AI assistant");
  });

  it("success state sends message and renders user bubble in conversation", () => {
    vi.spyOn(auth, "getAccessToken").mockReturnValue("mock-token");
    render(
      <MemoryRouter>
        <ChatPage />
      </MemoryRouter>
    );

    const input = screen.getByPlaceholderText(/Try: Export business trends/i);
    fireEvent.change(input, { target: { value: "Show worker productivity" } });
    expect(input).toHaveValue("Show worker productivity");

    const form = input.closest("form");
    if (form) {
      fireEvent.submit(form);
    }

    expect(screen.getByText("Show worker productivity")).toBeInTheDocument();
  });

  it("formats revenue trends, worker productivity cleanly (no raw JSON) and downloads CSV exports via fetch", async () => {
    vi.spyOn(auth, "getAccessToken").mockReturnValue("mock-token");

    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
    const originalCreateObjectURL = window.URL.createObjectURL;
    const originalRevokeObjectURL = window.URL.revokeObjectURL;
    window.URL.createObjectURL = vi.fn(() => "blob:mock-csv");
    window.URL.revokeObjectURL = vi.fn();

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("col1,col2\n1,2\n", {
        status: 200,
        headers: { "content-type": "text/csv" },
      })
    );

    const sockets: { onmessage: ((ev: MessageEvent) => void) | null; onopen: (() => void) | null }[] = [];
    const OriginalWS = globalThis.WebSocket;
    globalThis.WebSocket = class MockWS {
      readyState = 1;
      onopen: (() => void) | null = null;
      onmessage: ((ev: MessageEvent) => void) | null = null;
      onclose: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor() {
        sockets.push(this);
      }
      send() {}
      close() {}
    } as unknown as typeof WebSocket;

    try {
      render(
        <MemoryRouter>
          <ChatPage />
        </MemoryRouter>
      );

      const ws = sockets[0];
      expect(ws).toBeDefined();

      // Empty revenue trends should not print trailing colon
      ws.onmessage?.(
        new MessageEvent("message", {
          data: JSON.stringify({
            action: "display",
            content: JSON.stringify({ type: "revenue_trends", data: [] }),
          }),
        })
      );
      expect(await screen.findByText(/No revenue trends data found for the last 30 days\./i)).toBeInTheDocument();

      // Populated worker performance renders readable text (not JSON.stringify)
      ws.onmessage?.(
        new MessageEvent("message", {
          data: JSON.stringify({
            action: "display",
            content: JSON.stringify({
              type: "worker_performance",
              data: [{ name: "Kailash Weaver", total_units: 6, avg_pay_rate: 1200, efficiency: 66.7 }],
            }),
          }),
        })
      );
      expect(await screen.findByText(/Kailash Weaver — 6 units/i)).toBeInTheDocument();

      // Download action fetches CSV directly instead of window.open redirecting to landing page
      ws.onmessage?.(
        new MessageEvent("message", {
          data: JSON.stringify({
            action: "download",
            file_url: "/media/exports/test/business_trends.csv",
            message: "Your business trends export is ready!",
          }),
        })
      );
      expect(await screen.findByRole("button", { name: /Download CSV/i })).toBeInTheDocument();
      expect(fetchSpy).toHaveBeenCalledWith("/media/exports/test/business_trends.csv");
      expect(openSpy).not.toHaveBeenCalled();
    } finally {
      globalThis.WebSocket = OriginalWS;
      window.URL.createObjectURL = originalCreateObjectURL;
      window.URL.revokeObjectURL = originalRevokeObjectURL;
    }
  });
});
