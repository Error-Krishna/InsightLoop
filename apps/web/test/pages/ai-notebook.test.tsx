import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import AiNotebookPage, { type BusinessNoteItem } from "../../src/features/notebook/AiNotebookPage";
import api from "../../src/lib/api";
import { toast } from "sonner";

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));

describe("AiNotebookPage - Chatbot & History Sidebar Lifecycle States", () => {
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

  it("empty state shows helpful chat welcome screen and empty history sidebar", async () => {
    vi.spyOn(api, "get").mockResolvedValue({ data: [] });
    renderPage();
    await waitFor(() => {
      expect(screen.getByText(/No business notes recorded yet/i)).toBeInTheDocument();
      expect(screen.getByText("No saved conversations")).toBeInTheDocument();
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

  it("selects saved conversation from sidebar, retries failed interpretation, and sends new chat messages", async () => {
    const existingNote: BusinessNoteItem = {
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

    const newNote: BusinessNoteItem = {
      ...existingNote,
      id: "note-2",
      original_text: "Received 2500 from Acme Buyer",
      interpretation_status: "PROPOSAL_CREATED",
      ai_intent: "PAYMENT_RECEIPT",
      ai_confidence: 0.94,
      ai_rationale: "Prepared customer payment receipt",
      error_message: null,
      proposal_ids: ["prop-2"],
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    let notesList: BusinessNoteItem[] = [existingNote];
    vi.spyOn(api, "get").mockImplementation(async (url: string) => {
      if (url.startsWith("/business-notes/")) {
        return { data: notesList };
      }
      if (url.startsWith("/business-actions/")) {
        return { data: { counts: {}, items: [] } };
      }
      return { data: [] };
    });

    const postSpy = vi.spyOn(api, "post").mockImplementation(async (url: string) => {
      if (url === "/business-notes/note-1/retry/") {
        return {
          data: {
            note: { ...existingNote, interpretation_status: "PROPOSAL_CREATED", proposal_ids: ["prop-1"] },
            proposal: { id: "prop-1", status: "PENDING_APPROVAL" },
          },
        };
      }
      if (url === "/business-notes/") {
        notesList = [newNote, existingNote];
        return {
          data: {
            note: newNote,
            proposal: null,
            assistant_reply: { action: "message", content: "Recorded payment note." },
          },
        };
      }
      return { data: {} };
    });

    renderPage();

    // Select conversation from history sidebar
    const historyItem = await screen.findByRole("button", {
      name: /Amount 5000 received from Client X/i,
    });
    fireEvent.click(historyItem);

    // Retry failed bubble inside chat
    const retryBtn = await screen.findByRole("button", { name: /Retry Interpretation/i });
    fireEvent.click(retryBtn);
    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith("/business-notes/note-1/retry/");
      expect(toast.success).toHaveBeenCalledWith("Note re-interpreted");
    });

    // Switch back to New Chat and submit a message in the main composer
    fireEvent.click(screen.getAllByRole("button", { name: /New Chat/i })[0]);

    const composer = screen.getByPlaceholderText(/Message InsightLoop AI/i);
    fireEvent.change(composer, { target: { value: "Received 2500 from Acme Buyer" } });
    fireEvent.click(screen.getByRole("button", { name: /Send message/i }));

    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith("/business-notes/", {
        text: "Received 2500 from Acme Buyer",
      });
    });
  });

  it("handles in-chat follow-up clarification replies and inline approval directly inside message stream", async () => {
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
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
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
      created_at: new Date().toISOString(),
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
                  ai_rationale: "Ready to create worker Suresh",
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
                    operations: [
                      {
                        action_id: "a1",
                        action_code: "CREATE_WORKER",
                        classification: "OPERATIONAL_CRUD",
                        followup_history: [
                          { role: "assistant", text: "What is the worker's name?" },
                          { role: "user", text: "Worker name is Suresh" },
                        ],
                      },
                    ],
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

    // Open conversation needing clarification from the sidebar
    const historyPane = await screen.findByLabelText("Conversation history");
    const threadBtn = await within(historyPane).findByRole("button", { name: /Create a worker/i });
    fireEvent.click(threadBtn);

    await waitFor(() => {
      expect(screen.getByText(/What is the worker's name\?/i)).toBeInTheDocument();
    });

    // Bottom chat composer switches cleanly into clarification reply mode
    const replyInput = screen.getByPlaceholderText(/Reply with the requested details/i);
    fireEvent.change(replyInput, { target: { value: "Worker name is Suresh" } });
    fireEvent.click(screen.getByRole("button", { name: /Send message/i }));

    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith("/business-notes/note-clarify/followup/", {
        answer: "Worker name is Suresh",
      });
    });

    // Chat timeline renders follow-up messages + inline Approve & Execute button
    expect(await screen.findByText("Worker name is Suresh")).toBeInTheDocument();
    const approveBtn = await screen.findByRole("button", { name: /Approve & Execute/i });
    fireEvent.click(approveBtn);

    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith("/business-actions/prop-ready/approve/", { version: 1 });
      expect(toast.success).toHaveBeenCalledWith("Approved and executed successfully");
    });
  });

  it("populates composer when clicking a starter prompt and supports sidebar search", async () => {
    vi.spyOn(api, "get").mockResolvedValue({ data: [] });
    renderPage();

    const starterCard = await screen.findByRole("button", { name: /Create a worker/i });
    fireEvent.click(starterCard);

    expect(screen.getByPlaceholderText(/Message InsightLoop AI/i)).toHaveValue(
      "Create a new worker named "
    );

    const searchInput = screen.getByPlaceholderText("Search conversations...");
    fireEvent.change(searchInput, { target: { value: "worker" } });
    expect(searchInput).toHaveValue("worker");
  });
});
