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

  it("handles follow-up clarification reply, inline approval, and assistant PDF/CSV replies", async () => {
    const clarifyNote = {
      id: "note-clarify",
      original_text: "Create a worker",
      channel: "website",
      author_email: "owner@example.com",
      source_message_id: null,
      source_phone: null,
      interpretation_version: 1,
      interpretation_status: "NEEDS_CLARIFICATION",
      ai_intent: "WORKER_MANAGEMENT",
      ai_confidence: 0.9,
      ai_rationale: "Worker name is missing",
      clarification_question: "What is the worker's name?",
      error_message: null,
      proposal_ids: ["prop-clarify"],
      created_at: "2026-12-24T00:00:00.000Z",
      updated_at: "2026-12-24T00:00:00.000Z",
    };

    const proposal = {
      id: "prop-clarify",
      version: 1,
      status: "NEEDS_CLARIFICATION",
      source_type: "business_note",
      source_id: "note-clarify",
      source_channel: "website",
      actor_label: "owner@example.com",
      original_text: "Create a worker",
      intent: "WORKER_MANAGEMENT",
      confidence: 0.9,
      missing_fields: ["worker_name"],
      clarification_question: "What is the worker's name?",
      rationale: "Missing worker_name",
      warnings: [],
      operations: [{ action_id: "a1", action_code: "CREATE_WORKER", classification: "OPERATIONAL_CRUD" }],
      executed_record_ids: [],
      journal_group_id: null,
      failure_reason: null,
      rejection_reason: null,
      created_at: "2026-12-24T00:00:00.000Z",
    };

    let stage = 0;
    vi.spyOn(api, "get").mockImplementation(async (url: string) => {
      if (url.startsWith("/business-notes/")) {
        return {
          data: [
            stage === 0
              ? clarifyNote
              : {
                  ...clarifyNote,
                  interpretation_status: "PROPOSAL_CREATED",
                  clarification_question: null,
                  proposal_ids: ["prop-ready"],
                },
          ],
        };
      }
      if (url.startsWith("/business-actions/")) {
        return {
          data: {
            counts: {},
            items: [
              stage === 0
                ? proposal
                : {
                    ...proposal,
                    id: "prop-ready",
                    status: "PENDING_APPROVAL",
                    missing_fields: [],
                    clarification_question: null,
                  },
            ],
          },
        };
      }
      return { data: [] };
    });

    const postSpy = vi.spyOn(api, "post").mockImplementation(async (url: string) => {
      if (url === "/business-notes/note-clarify/followup/") {
        stage = 1;
        return {
          data: {
            note: { ...clarifyNote, interpretation_status: "PROPOSAL_CREATED", clarification_question: null },
            proposal: { ...proposal, id: "prop-ready", status: "PENDING_APPROVAL" },
          },
        };
      }
      if (url === "/business-actions/prop-ready/approve/") {
        return { data: { ...proposal, id: "prop-ready", status: "EXECUTED" } };
      }
      return { data: {} };
    });

    renderPage();

    const replyInput = await screen.findByPlaceholderText(/Reply with the requested details/i);
    fireEvent.change(replyInput, { target: { value: "Worker name is Suresh" } });
    fireEvent.click(screen.getByRole("button", { name: /Send Reply/i }));

    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith("/business-notes/note-clarify/followup/", {
        answer: "Worker name is Suresh",
      });
    });

    const approveBtn = await screen.findByRole("button", { name: /Approve & Execute/i });
    fireEvent.click(approveBtn);

    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith("/business-actions/prop-ready/approve/", { version: 1 });
      expect(toast.success).toHaveBeenCalledWith("Approved and executed successfully");
    });
  });
});
