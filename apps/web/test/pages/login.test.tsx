import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import LoginPage from "../../src/features/auth/LoginPage";
import api from "../../src/lib/api";
import { toast } from "sonner";

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));

describe("LoginPage - Private Auth Lifecycle States", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(api, "get").mockResolvedValue({
      data: { initialized: true, company_name: "Shiv Shambhu Jute", google_login_enabled: false },
    });
  });

  it("loading / initial state renders identifier and password fields without signup link", () => {
    render(
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>
    );
    expect(screen.getByRole("heading", { name: /Staff Sign In/i })).toBeInTheDocument();
    expect(screen.getByLabelText(/Email or Username/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Password/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Sign In/i })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Create one/i })).not.toBeInTheDocument();
  });

  it("empty state initializes fields empty", () => {
    render(
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>
    );
    expect(screen.getByLabelText(/Email or Username/i)).toHaveValue("");
    expect(screen.getByLabelText(/Password/i)).toHaveValue("");
  });

  it("error state handles 401 invalid credentials with toast error", async () => {
    const error: any = new Error("Request failed with status code 401");
    error.response = { status: 401, data: { detail: "Invalid email or password" } };
    vi.spyOn(api, "post").mockRejectedValueOnce(error);

    render(
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>
    );

    fireEvent.change(screen.getByLabelText(/Email or Username/i), {
      target: { value: "alice.staff" },
    });
    fireEvent.change(screen.getByLabelText(/Password/i), { target: { value: "wrongpass" } });
    fireEvent.click(screen.getByRole("button", { name: /Sign In/i }));

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith("Invalid email or password");
    });
  });

  it("success state authenticates with username or email", async () => {
    vi.spyOn(api, "post").mockResolvedValueOnce({
      data: {
        tokens: { access: "access-token-123", refresh: "refresh-token-123" },
        user: {
          id: "user-1",
          email: "alice@shivshambhujute.com",
          name: "Alice",
          company_id: "comp-1",
        },
      },
    });

    render(
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>
    );

    fireEvent.change(screen.getByLabelText(/Email or Username/i), {
      target: { value: "alice.staff" },
    });
    fireEvent.change(screen.getByLabelText(/Password/i), { target: { value: "Password123" } });
    fireEvent.click(screen.getByRole("button", { name: /Sign In/i }));

    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith(
        expect.stringContaining("/auth/login/"),
        expect.objectContaining({ identifier: "alice.staff" })
      );
    });
  });
});
