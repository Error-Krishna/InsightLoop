import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import RolesPage from "../../src/features/roles/RolesPage";
import api from "../../src/lib/api";

describe("RolesPage - Lifecycle States", () => {
  beforeEach(() => vi.clearAllMocks());

  it("loading state renders loading roles indicator", () => {
    vi.spyOn(api, "get").mockImplementation(() => new Promise(() => {}));
    render(<MemoryRouter><RolesPage /></MemoryRouter>);
    expect(screen.getByText(/Loading roles/i)).toBeInTheDocument();
  });

  it("empty state renders empty roles message", async () => {
    vi.spyOn(api, "get").mockResolvedValue({ data: [] });
    render(<MemoryRouter><RolesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText(/No roles configured/i)).toBeInTheDocument());
  });

  it("error state handles fetch error gracefully", async () => {
    vi.spyOn(api, "get").mockRejectedValue(new Error("forbidden"));
    render(<MemoryRouter><RolesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText(/Configured Roles \(0\)/i)).toBeInTheDocument());
  });

  it("success state renders role cards", async () => {
    vi.spyOn(api, "get").mockImplementation(async (url) => {
      if (url.includes("security-settings")) {
        return { data: { permission_combination_mode: "union" } };
      }
      return {
        data: [
          {
            id: "r1",
            slug: "owner",
            name: "Owner",
            description: "Full access",
            permissions: ["dashboard.view"],
            is_system: true,
            is_active: true,
            assigned_user_count: 1,
          },
        ],
      };
    });
    render(<MemoryRouter><RolesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText("Owner")).toBeInTheDocument());
  });
});
