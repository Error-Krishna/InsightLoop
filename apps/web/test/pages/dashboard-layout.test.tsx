import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import DashboardLayout from "../../src/features/dashboard/DashboardLayout";
import * as auth from "../../src/lib/auth";
import api from "../../src/lib/api";

describe("DashboardLayout - Lifecycle States", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(api, "post").mockResolvedValue({ data: {} });
  });

  it("loading / initial state renders navigation sidebar, header, and user avatar", () => {
    vi.spyOn(auth, "getCurrentUser").mockReturnValue({
      id: "u-1",
      email: "owner@shivshambhujute.com",
      name: "Deepak Goyal",
      company_id: "c-1",
      company_name: "Shiv Shambhu Jute",
      role: "owner",
      is_owner: true,
    });

    render(
      <MemoryRouter initialEntries={["/dashboard"]}>
        <Routes>
          <Route element={<DashboardLayout />}>
            <Route path="/dashboard" element={<div>Dashboard Child Content</div>} />
          </Route>
        </Routes>
      </MemoryRouter>
    );

    expect(screen.getAllByText("Shiv Shambhu Jute").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Deepak Goyal").length).toBeGreaterThan(0);
    expect(screen.getByText("Dashboard Child Content")).toBeInTheDocument();
  });

  it("empty state handles anonymous / null user gracefully", () => {
    vi.spyOn(auth, "getCurrentUser").mockReturnValue(null);

    render(
      <MemoryRouter initialEntries={["/dashboard"]}>
        <Routes>
          <Route element={<DashboardLayout />}>
            <Route path="/dashboard" element={<div>Empty User Child</div>} />
          </Route>
        </Routes>
      </MemoryRouter>
    );

    expect(screen.getAllByText("Shiv Shambhu Jute").length).toBeGreaterThan(0);
    expect(screen.getByText("Empty User Child")).toBeInTheDocument();
  });

  it("error state handles logout action safely", () => {
    const clearSpy = vi.spyOn(auth, "clearSession");
    vi.spyOn(auth, "getCurrentUser").mockReturnValue({
      id: "u-1",
      email: "owner@shivshambhujute.com",
      name: "Deepak Goyal",
      company_id: "c-1",
      company_name: "Shiv Shambhu Jute",
      role: "owner",
    });

    render(
      <MemoryRouter initialEntries={["/dashboard"]}>
        <Routes>
          <Route element={<DashboardLayout />}>
            <Route path="/dashboard" element={<div>Child</div>} />
          </Route>
        </Routes>
      </MemoryRouter>
    );

    const logoutButtons = screen.getAllByRole("button", { name: /Log out/i });
    fireEvent.click(logoutButtons[0]);

    expect(clearSpy).toHaveBeenCalled();
  });

  it("success state filters navigation by permissions and renders child route outlets", () => {
    vi.spyOn(auth, "getCurrentUser").mockReturnValue({
      id: "u-2",
      email: "worker@shivshambhujute.com",
      name: "Ramesh Worker",
      company_id: "c-1",
      company_name: "Shiv Shambhu Jute",
      role: "worker",
      permissions: ["dashboard.view", "production.view", "inventory.view"],
    });

    render(
      <MemoryRouter initialEntries={["/inventory/raw"]}>
        <Routes>
          <Route element={<DashboardLayout />}>
            <Route path="/inventory/raw" element={<div>Worker Inventory</div>} />
          </Route>
        </Routes>
      </MemoryRouter>
    );

    expect(screen.getByText("Worker Inventory")).toBeInTheDocument();
    expect(screen.queryByText("Staff Accounts")).not.toBeInTheDocument();
    expect(screen.queryByText("Audit Trail")).not.toBeInTheDocument();
  });
});
