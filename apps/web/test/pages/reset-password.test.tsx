import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import ResetPasswordPage from "../../src/features/auth/ResetPasswordPage";
import api from "../../src/lib/api";
import { toast } from "sonner";

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

describe("ResetPasswordPage - Lifecycle States", () => {
  beforeEach(() => vi.clearAllMocks());

  it("loading / initial state renders reset password form", () => {
    render(<MemoryRouter><ResetPasswordPage /></MemoryRouter>);
    expect(screen.getByRole("heading", { name: /Reset Password/i })).toBeInTheDocument();
  });

  it("empty state initializes empty token and password", () => {
    render(<MemoryRouter><ResetPasswordPage /></MemoryRouter>);
    expect(screen.getByLabelText(/Reset Token/i)).toHaveValue("");
  });

  it("error state shows toast on invalid token", async () => {
    vi.spyOn(api, "post").mockRejectedValueOnce({ response: { data: { detail: "Invalid token" } } });
    render(<MemoryRouter><ResetPasswordPage /></MemoryRouter>);
    fireEvent.change(screen.getByLabelText(/Reset Token/i), { target: { value: "bad" } });
    fireEvent.change(screen.getByLabelText(/New Password/i), { target: { value: "StrongPass1" } });
    fireEvent.change(screen.getByLabelText(/Confirm Password/i), { target: { value: "StrongPass1" } });
    fireEvent.click(screen.getByRole("button", { name: /Reset Password/i }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Invalid token"));
  });

  it("success state submits reset token and password", async () => {
    vi.spyOn(api, "post").mockResolvedValueOnce({ data: { detail: "ok" } });
    render(<MemoryRouter><ResetPasswordPage /></MemoryRouter>);
    fireEvent.change(screen.getByLabelText(/Reset Token/i), { target: { value: "tok123" } });
    fireEvent.change(screen.getByLabelText(/New Password/i), { target: { value: "StrongPass1" } });
    fireEvent.change(screen.getByLabelText(/Confirm Password/i), { target: { value: "StrongPass1" } });
    fireEvent.click(screen.getByRole("button", { name: /Reset Password/i }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/auth/reset-password/", { token: "tok123", new_password: "StrongPass1" }));
  });
});
