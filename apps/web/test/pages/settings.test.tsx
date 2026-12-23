import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import SettingsPage from "../../src/features/settings/SettingsPage";
import * as auth from "../../src/lib/auth";
import api from "../../src/lib/api";
import { toast } from "sonner";

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));

describe("SettingsPage - Lifecycle States & UX Audit", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(auth, "getCurrentUser").mockReturnValue({
      id: "u-1",
      name: "Alice Owner",
      email: "alice@acme.io",
      company_id: "c-1",
      company_name: "Acme Manufacturing",
      role: "owner",
    });
  });

  it("loading state renders workspace header, feature controls heading, and loading skeleton without dead developer stack info", () => {
    vi.spyOn(api, "get").mockReturnValue(new Promise(() => {}));
    render(
      <MemoryRouter>
        <SettingsPage />
      </MemoryRouter>
    );
    expect(screen.getByRole("heading", { name: /Workspace Settings/i })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /Feature Controls/i })).toBeInTheDocument();
    expect(screen.getByLabelText("Loading workspace settings")).toBeInTheDocument();
    expect(screen.queryByText("Backend Stack")).not.toBeInTheDocument();
    expect(screen.queryByText("Frontend Stack")).not.toBeInTheDocument();
  });

  it("empty state renders functional defaults cleanly and marks WhatsApp as In Development", async () => {
    vi.spyOn(api, "get").mockResolvedValue({ data: { workspace_settings: {} } });
    render(
      <MemoryRouter>
        <SettingsPage />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText("AI Analytics Assistant")).toBeInTheDocument();
      expect(screen.getByText("AI Business Notebook")).toBeInTheDocument();
      expect(screen.getByText("AI Order Draft Extraction")).toBeInTheDocument();
    });

    expect(screen.queryByText("Realtime dashboard refresh")).not.toBeInTheDocument();
    expect(screen.queryByText("JWT session authentication")).not.toBeInTheDocument();
    expect(screen.queryByText("Weekly summary email")).not.toBeInTheDocument();
    expect(screen.getAllByText("In Development").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByLabelText("WhatsApp Inbox & Invoice Share (In Development)")).toBeDisabled();
    expect(screen.getByRole("link", { name: /Open Profile/i })).toHaveAttribute("href", "/profile");
  });

  it("error state renders retry banner and notifies on fetch and save failure", async () => {
    vi.spyOn(api, "get").mockRejectedValue(new Error("Network failed"));
    render(
      <MemoryRouter>
        <SettingsPage />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith("Failed to load workspace settings");
      expect(screen.getByRole("button", { name: /Retry/i })).toBeInTheDocument();
    });

    vi.spyOn(api, "put").mockRejectedValueOnce(new Error("Save failed"));
    const saveBtn = screen.getByRole("button", { name: /^Save$/i });
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith("Failed to save settings");
    });
  });

  it("success state loads persisted settings, tracks dirty toggles, and saves updates", async () => {
    vi.spyOn(api, "get").mockResolvedValue({
      data: {
        workspace_settings: {
          ai_assistant_enabled: true,
          ai_notebook_enabled: true,
          ai_order_intelligence_enabled: true,
        },
      },
    });
    const putSpy = vi.spyOn(api, "put").mockResolvedValueOnce({
      data: {
        workspace_settings: {
          ai_assistant_enabled: false,
          ai_notebook_enabled: true,
          ai_order_intelligence_enabled: true,
        },
      },
    });

    render(
      <MemoryRouter>
        <SettingsPage />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText("AI Analytics Assistant")).toBeInTheDocument();
    });

    const saveBtn = screen.getByRole("button", { name: /^Save$/i });
    expect(saveBtn).toBeDisabled();

    const assistantToggle = screen.getByLabelText(/AI Analytics Assistant/i);
    fireEvent.click(assistantToggle);
    expect(saveBtn).toBeEnabled();

    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(putSpy).toHaveBeenCalledWith("/profile/settings/", {
        ai_assistant_enabled: false,
        ai_notebook_enabled: true,
        ai_order_intelligence_enabled: true,
      });
      expect(toast.success).toHaveBeenCalledWith("Settings updated");
    });
  });

  it("enforces read-only mode for non-admin member role", async () => {
    vi.spyOn(auth, "getCurrentUser").mockReturnValue({
      id: "u-2",
      name: "Staff Member",
      email: "staff@acme.io",
      company_id: "c-1",
      company_name: "Acme Manufacturing",
      role: "member",
    });
    vi.spyOn(api, "get").mockResolvedValue({
      data: {
        workspace_settings: { ai_assistant_enabled: true, ai_notebook_enabled: true },
      },
    });

    render(
      <MemoryRouter>
        <SettingsPage />
      </MemoryRouter>
    );

    expect(screen.getByText(/Only a workspace owner or admin can modify workspace feature controls/i)).toBeInTheDocument();
    expect(await screen.findByLabelText(/AI Analytics Assistant/i)).toBeDisabled();
    expect(screen.getByRole("button", { name: /^Save$/i })).toBeDisabled();
  });
});
