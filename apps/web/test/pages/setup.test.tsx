import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import SetupPage from "../../src/features/auth/SetupPage";
import api from "../../src/lib/api";
import { toast } from "sonner";

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));

describe("SetupPage - Lifecycle States", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("loading state shows initialization check message", () => {
    vi.spyOn(api, "get").mockImplementation(() => new Promise(() => {}));
    render(
      <MemoryRouter>
        <SetupPage />
      </MemoryRouter>
    );
    expect(screen.getByText(/Checking system initialization status/i)).toBeInTheDocument();
  });

  it("empty / already initialized state locks setup and links to login", async () => {
    vi.spyOn(api, "get").mockResolvedValueOnce({
      data: { initialized: true, company_name: "Shiv Shambhu Jute" },
    });
    render(
      <MemoryRouter>
        <SetupPage />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText(/System Already Initialized/i)).toBeInTheDocument();
    });
  });

  it("error state shows toast on bootstrap failure", async () => {
    vi.spyOn(api, "get").mockResolvedValueOnce({
      data: { initialized: false, company_name: "Shiv Shambhu Jute" },
    });
    vi.spyOn(api, "post").mockRejectedValueOnce({
      response: { data: { detail: "Setup already completed" } },
    });

    render(
      <MemoryRouter>
        <SetupPage />
      </MemoryRouter>
    );

    await waitFor(() => screen.getByLabelText(/Owner Full Name/i));
    fireEvent.change(screen.getByLabelText(/Owner Full Name/i), { target: { value: "Deepak" } });
    fireEvent.change(screen.getByLabelText(/Owner Email/i), { target: { value: "deepak@ssj.in" } });
    fireEvent.change(screen.getByLabelText(/Strong Password/i), { target: { value: "StrongPass1" } });
    fireEvent.change(screen.getByLabelText(/Confirm Password/i), { target: { value: "StrongPass1" } });
    fireEvent.click(screen.getByRole("button", { name: /Complete Setup/i }));

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith("Setup already completed");
    });
  });

  it("success state submits bootstrap payload cleanly", async () => {
    vi.spyOn(api, "get").mockResolvedValueOnce({
      data: { initialized: false, company_name: "Shiv Shambhu Jute" },
    });
    vi.spyOn(api, "post").mockResolvedValueOnce({
      data: {
        tokens: { access: "a1", refresh: "r1" },
        user: { id: "u1", name: "Deepak", email: "deepak@ssj.in", company_id: "c1" },
      },
    });

    render(
      <MemoryRouter>
        <SetupPage />
      </MemoryRouter>
    );

    await waitFor(() => screen.getByLabelText(/Owner Full Name/i));
    fireEvent.change(screen.getByLabelText(/Owner Full Name/i), { target: { value: "Deepak" } });
    fireEvent.change(screen.getByLabelText(/Owner Email/i), { target: { value: "deepak@ssj.in" } });
    fireEvent.change(screen.getByLabelText(/Strong Password/i), { target: { value: "StrongPass1" } });
    fireEvent.change(screen.getByLabelText(/Confirm Password/i), { target: { value: "StrongPass1" } });
    fireEvent.click(screen.getByRole("button", { name: /Complete Setup/i }));

    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith(
        "/auth/setup/bootstrap/",
        expect.objectContaining({ owner_email: "deepak@ssj.in", company_name: "Shiv Shambhu Jute" })
      );
    });
  });
});
