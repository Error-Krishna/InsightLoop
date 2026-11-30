import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import FinishedInventoryPage from "../../src/features/inventory/FinishedInventoryPage";
import api from "../../src/lib/api";
import { toast } from "sonner";

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));

describe("FinishedInventoryPage - Lifecycle States", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("loading / initial state renders page title and inventory table skeleton", () => {
    vi.spyOn(api, "get").mockReturnValue(new Promise(() => {}));
    render(<FinishedInventoryPage />);
    expect(screen.getByRole("heading", { name: /Finished Goods Inventory/i })).toBeInTheDocument();
  });

  it("empty state displays empty inventory items notice", async () => {
    vi.spyOn(api, "get").mockResolvedValue({ data: [] });
    render(<FinishedInventoryPage />);

    await waitFor(() => {
      expect(screen.getByText("No inventory items match the current filters.")).toBeInTheDocument();
    });
  });

  it("error state notifies when items fail to load", async () => {
    vi.spyOn(api, "get").mockRejectedValue(new Error("Network failed"));
    render(<FinishedInventoryPage />);

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith("Failed to load finished goods inventory");
    });
  });

  it("success state renders loaded finished goods list", async () => {
    vi.spyOn(api, "get").mockImplementation(async (url: string) => {
      if (url.includes("/warehouses")) return { data: [{ id: "wh-1", name: "Central Hub" }] };
      return {
        data: [
          {
            id: "fin-1",
            name: "Premium Embroidered Kurta",
            sku: "SKU-00001",
            type: "finished",
            quantity: 50,
            unit: "pcs",
            selling_price: 1500,
            cost_price: 800,
            reorder_level: 10,
            status: "In Stock",
            created_at: new Date().toISOString(),
          },
        ],
      };
    });

    render(<FinishedInventoryPage />);

    await waitFor(() => {
      expect(screen.getByText("Premium Embroidered Kurta")).toBeInTheDocument();
      expect(screen.getByText("SKU-00001")).toBeInTheDocument();
    });
  });

  it("omits quantity when submitting finished goods metadata update", async () => {
    vi.spyOn(api, "get").mockImplementation(async (url: string) => {
      if (url.includes("/warehouses")) return { data: [{ id: "wh-1", name: "Central Hub" }] };
      return {
        data: [
          {
            id: "fin-1",
            name: "Premium Embroidered Kurta",
            sku: "SKU-00001",
            type: "finished",
            quantity: 50,
            unit: "pcs",
            selling_price: 1500,
            cost_price: 800,
            reorder_level: 10,
            warehouse_id: null,
            image_url: "",
            status: "In Stock",
            created_at: new Date().toISOString(),
          },
        ],
      };
    });
    const putSpy = vi.spyOn(api, "put").mockResolvedValue({ data: {} });

    render(<FinishedInventoryPage />);

    const editBtn = await screen.findByRole("button", { name: "Edit" });
    fireEvent.click(editBtn);

    fireEvent.change(screen.getByLabelText(/Selling Price/i), { target: { value: "1750" } });
    fireEvent.change(screen.getByLabelText(/Reorder Level/i), { target: { value: "20" } });
    fireEvent.change(screen.getByLabelText(/Image URL/i), { target: { value: "https://example.com/kurta.png" } });
    fireEvent.change(screen.getByLabelText(/Warehouse/i), { target: { value: "wh-1" } });

    fireEvent.click(screen.getByRole("button", { name: /Update Item/i }));

    await waitFor(() => {
      expect(putSpy).toHaveBeenCalledTimes(1);
    });

    const [url, payload] = putSpy.mock.calls[0];
    expect(url).toBe("/inventory/finished/fin-1/");
    expect(payload).not.toHaveProperty("quantity");
    expect(payload).toMatchObject({
      selling_price: 1750,
      reorder_level: 20,
      image_url: "https://example.com/kurta.png",
      warehouse_id: "wh-1",
    });
    expect(toast.success).toHaveBeenCalledWith("Inventory item updated");
  });
});
