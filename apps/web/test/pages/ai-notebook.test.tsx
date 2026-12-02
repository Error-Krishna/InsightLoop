import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import AiNotebookPage from "../../src/features/notebook/AiNotebookPage";
import api from "../../src/lib/api";
import { toast } from "sonner";

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));

describe("AiNotebookPage - Lifecycle States", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function renderPage() {
    return render(
      <MemoryRouter>
        <AiNotebookPage />
      </MemoryRouter>
    );
  }

  it("loading state renders loading indicator", () => {
    vi.spyOn(api, "get").mockReturnValue(new Promise(() => {}));
    renderPage();
    expect(screen.getByText(/Loading AI Business Notebook/i)).toBeInTheDocument();
  });

  it("empty state shows helpful prompt when no notes exist", async () => {
    vi.spyOn(api, "get").mockResolvedValue({ data: [] });
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("No business notes recorded yet")).toBeInTheDocument();
    });
  });

  it("error state surfaces failure toast and banner", async () => {
    vi.spyOn(api, "get").mockRejectedValueOnce(new Error("Down"));
    renderPage();
    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith("Failed to load business notes");
      expect(screen.getByText("Failed to load business notes")).toBeInTheDocument();
    });
  });

  it("success state creates a note, displays side-by-side interpretation, and supports retry", async () => {
    const existingNote = {
      id: "note-1",
      original_text: "Amount 5000 received from Client X transferred to Worker Y",
      channel: "website",
      author_email: "owner@example.com",
      source_message_id: null,
      source_phone: null,
      interpretation_version: 1,
      interpretation_status: "FAILED",
      ai_intent: null,
      ai_confidence: null,
      ai_rationale: null,
      clarification_question: null,
      error_message: "AI provider unavailable",
      proposal_ids: [],
      created_at: "2026-12-02T00:00:00.000Z",
      updated_at: "2026-12-02T00:00:00.000Z",
    };

    vi.spyOn(api, "get").mockResolvedValue({ data: [existingNote] });
    const postSpy = vi.spyOn(api, "post").mockResolvedValue({
      data: {
        note: { ...existingNote, interpretation_status: "PROPOSAL_CREATED", proposal_ids: ["prop-1"] },
        proposal: { id: "prop-1", status: "PENDING_APPROVAL" },
      },
    });

    renderPage();

    await waitFor(() => {
      expect(screen.getByText(/Amount 5000 received from Client X/)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Retry Interpretation/i })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: /Retry Interpretation/i }));
    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith("/business-notes/note-1/retry/");
      expect(toast.success).toHaveBeenCalledWith("Note re-interpreted");
    });

    fireEvent.change(screen.getByPlaceholderText(/Amount 5000 received from Client Acme/i), {
      target: { value: "Received 2500 from Acme Buyer" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Save & Propose/i }));

    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith("/business-notes/", {
        text: "Received 2500 from Acme Buyer",
      });
    });
  });
});
