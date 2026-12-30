import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import AuditLogsPage from "../../src/features/audit/AuditLogsPage";
import api from "../../src/lib/api";

describe("AuditLogsPage - Lifecycle States", () => {
  beforeEach(() => vi.clearAllMocks());

  it("loading state renders loading indicator", () => {
    vi.spyOn(api, "get").mockImplementation(() => new Promise(() => {}));
    render(<MemoryRouter><AuditLogsPage /></MemoryRouter>);
    expect(screen.getByText(/Loading audit events/i)).toBeInTheDocument();
  });

  it("empty state renders empty audit message", async () => {
    vi.spyOn(api, "get").mockResolvedValue({ data: { total: 0, items: [] } });
    render(<MemoryRouter><AuditLogsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText(/No audit events matched/i)).toBeInTheDocument());
  });

  it("error state renders alert banner", async () => {
    vi.spyOn(api, "get").mockRejectedValue(new Error("forbidden"));
    render(<MemoryRouter><AuditLogsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText(/Unable to load audit logs/i)).toBeInTheDocument());
  });

  it("success state renders audit event row", async () => {
    vi.spyOn(api, "get").mockResolvedValue({
      data: {
        total: 1,
        items: [
          {
            id: "a1",
            actor_user_id: "u1",
            actor_email: "owner@ssj.in",
            actor_name: "Deepak",
            action: "CREATE",
            module: "bills",
            entity_type: "bill",
            entity_id: "b1",
            previous_values: null,
            new_values: { grand_total: 1500 },
            request_id: "req-1",
            ip_address: "127.0.0.1",
            created_at: new Date().toISOString(),
          },
        ],
      },
    });
    render(<MemoryRouter><AuditLogsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText("CREATE")).toBeInTheDocument());
  });
});
