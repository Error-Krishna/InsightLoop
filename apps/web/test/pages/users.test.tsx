import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import UsersPage from "../../src/features/users/UsersPage";
import api from "../../src/lib/api";

describe("UsersPage - Lifecycle States", () => {
  beforeEach(() => vi.clearAllMocks());

  it("loading state renders loading indicator", () => {
    vi.spyOn(api, "get").mockImplementation(() => new Promise(() => {}));
    render(<MemoryRouter><UsersPage /></MemoryRouter>);
    expect(screen.getByText(/Loading staff directory/i)).toBeInTheDocument();
  });

  it("empty state renders empty message when no staff exist", async () => {
    vi.spyOn(api, "get").mockResolvedValue({ data: [] });
    render(<MemoryRouter><UsersPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText(/No staff accounts found/i)).toBeInTheDocument());
  });

  it("error state renders alert banner on failure", async () => {
    vi.spyOn(api, "get").mockRejectedValue(new Error("fail"));
    render(<MemoryRouter><UsersPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText(/Failed to load staff accounts/i)).toBeInTheDocument());
  });

  it("success state renders staff user list", async () => {
    vi.spyOn(api, "get").mockImplementation(async (url) => {
      if (url.includes("/users/")) {
        return {
          data: [
            {
              id: "u1",
              name: "Deepak Goyal",
              email: "deepak@ssj.in",
              username: "deepak",
              phone: null,
              location: null,
              is_active: true,
              must_change_password: false,
              two_factor_enabled: false,
              failed_login_attempts: 0,
              locked_until: null,
              last_login: null,
              primary_role: "owner",
              roles: [{ id: "r1", slug: "owner", name: "Owner", is_system: true }],
              permissions: [],
            },
          ],
        };
      }
      return { data: [] };
    });
    render(<MemoryRouter><UsersPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText("Deepak Goyal")).toBeInTheDocument());
  });
});
