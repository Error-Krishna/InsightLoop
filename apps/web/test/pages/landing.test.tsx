import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import LandingPage from "../../src/features/landing/LandingPage";
import api from "../../src/lib/api";

describe("LandingPage - Private Shiv Shambhu Jute Portal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("loading / initial state renders Shiv Shambhu Jute private ERP portal without SaaS pricing", async () => {
    vi.spyOn(api, "get").mockResolvedValueOnce({
      data: { initialized: true, company_name: "Shiv Shambhu Jute" },
    });

    render(
      <MemoryRouter>
        <LandingPage />
      </MemoryRouter>
    );

    expect(
      screen.getByRole("heading", { name: /Operations, Accounting & Workforce Portal/i })
    ).toBeInTheDocument();
    expect(screen.queryByText(/Start Free Trial/i)).not.toBeInTheDocument();
    expect(screen.queryByText("₹499/mo")).not.toBeInTheDocument();
  });

  it("empty / capability state renders internal business modules", async () => {
    vi.spyOn(api, "get").mockResolvedValueOnce({
      data: { initialized: true, company_name: "Shiv Shambhu Jute" },
    });

    render(
      <MemoryRouter>
        <LandingPage />
      </MemoryRouter>
    );

    expect(screen.getByText(/Orders, Kacha & Pakka GST Billing/i)).toBeInTheDocument();
    expect(screen.getByText(/Raw, WIP & Finished Inventory/i)).toBeInTheDocument();
    expect(screen.getByText(/Double-Entry Ledger & Reports/i)).toBeInTheDocument();
  });

  it("error / fallback state handles status check failure gracefully", async () => {
    vi.spyOn(api, "get").mockRejectedValueOnce(new Error("Network offline"));

    render(
      <MemoryRouter>
        <LandingPage />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByRole("link", { name: /Sign In to Workspace/i })).toHaveAttribute(
        "href",
        "/login"
      );
    });
  });

  it("success state shows Initial Setup link when system is uninitialized", async () => {
    vi.spyOn(api, "get").mockResolvedValueOnce({
      data: { initialized: false, company_name: "Shiv Shambhu Jute" },
    });

    render(
      <MemoryRouter>
        <LandingPage />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByRole("link", { name: /Initialize Owner Workspace/i })).toHaveAttribute(
        "href",
        "/setup"
      );
    });
  });
});
