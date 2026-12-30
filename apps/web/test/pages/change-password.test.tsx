import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import ChangePasswordPage from "../../src/features/auth/ChangePasswordPage";
import api from "../../src/lib/api";
import { toast } from "sonner";

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

describe("ChangePasswordPage - Lifecycle States", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("loading / initial state renders password change inputs", () => {
    render(
      <MemoryRouter>
        <ChangePasswordPage />
      </MemoryRouter>
    );
    expect(screen.getByRole("heading", { name: /Change Password/i })).toBeInTheDocument();
  });

  it("empty state initializes inputs empty", () => {
    render(
      <MemoryRouter>
        <ChangePasswordPage />
      </MemoryRouter>
    );
    expect(screen.getByLabelText(/Current Password/i)).toHaveValue("");
  });

  it("error state shows toast on mismatch", () => {
    render(
      <MemoryRouter>
        <ChangePasswordPage />
      </MemoryRouter>
    );
    fireEvent.change(screen.getByLabelText(/Current Password/i), { target: { value: "OldPass1" } });
    fireEvent.change(screen.getByLabelText(/^New Password/i), { target: { value: "NewPass123" } });
    fireEvent.change(screen.getByLabelText(/Confirm New Password/i), { target: { value: "Other123" } });
    fireEvent.click(screen.getByRole("button", { name: /Update Password/i }));
    expect(toast.error).toHaveBeenCalledWith("New passwords do not match.");
  });

  it("success state posts new password", async () => {
    vi.spyOn(api, "post").mockResolvedValueOnce({
      data: { detail: "ok", tokens: { access: "a2", refresh: "r2" } },
    });
    render(
      <MemoryRouter>
        <ChangePasswordPage />
      </MemoryRouter>
    );
    fireEvent.change(screen.getByLabelText(/Current Password/i), { target: { value: "OldPass1" } });
    fireEvent.change(screen.getByLabelText(/^New Password/i), { target: { value: "NewPass123" } });
    fireEvent.change(screen.getByLabelText(/Confirm New Password/i), { target: { value: "NewPass123" } });
    fireEvent.click(screen.getByRole("button", { name: /Update Password/i }));
    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith("/auth/change-password/", expect.any(Object));
    });
  });
});
