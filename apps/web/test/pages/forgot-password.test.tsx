import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import ForgotPasswordPage from "../../src/features/auth/ForgotPasswordPage";
import api from "../../src/lib/api";
import { toast } from "sonner";

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

describe("ForgotPasswordPage - Lifecycle States", () => {
  beforeEach(() => vi.clearAllMocks());

  it("loading / initial state renders identifier input", () => {
    render(<MemoryRouter><ForgotPasswordPage /></MemoryRouter>);
    expect(screen.getByRole("heading", { name: /Account Recovery/i })).toBeInTheDocument();
  });

  it("empty state starts with empty identifier", () => {
    render(<MemoryRouter><ForgotPasswordPage /></MemoryRouter>);
    expect(screen.getByLabelText(/Email or Username/i)).toHaveValue("");
  });

  it("error state handles recovery request failure", async () => {
    vi.spyOn(api, "post").mockRejectedValueOnce(new Error("fail"));
    render(<MemoryRouter><ForgotPasswordPage /></MemoryRouter>);
    fireEvent.change(screen.getByLabelText(/Email or Username/i), { target: { value: "user@ssj.in" } });
    fireEvent.click(screen.getByRole("button", { name: /Request Password Reset/i }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
  });

  it("success state displays confirmation banner", async () => {
    vi.spyOn(api, "post").mockResolvedValueOnce({ data: { detail: "ok" } });
    render(<MemoryRouter><ForgotPasswordPage /></MemoryRouter>);
    fireEvent.change(screen.getByLabelText(/Email or Username/i), { target: { value: "user@ssj.in" } });
    fireEvent.click(screen.getByRole("button", { name: /Request Password Reset/i }));
    await waitFor(() => expect(screen.getByText(/recovery instructions have been processed/i)).toBeInTheDocument());
  });
});
