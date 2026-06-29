import { describe, expect, it } from "vitest";
import {
  createReplenishmentOrder,
  getStoreInventoryAndSales,
} from "./index.js";

describe("getStoreInventoryAndSales", () => {
  it("reports an 8-unit gap and high risk for Store 47", () => {
    const result = getStoreInventoryAndSales("47", "8847291");
    expect(result.on_hand).toBe(2);
    expect(result.units_sold_last_24h).toBe(10);
    expect(result.demand_gap).toBe(8);
    expect(result.stockout_risk).toBe("high");
    expect(result.product.name).toBe("Madeta butter 250g");
  });

  it("reports a 2-unit gap and moderate risk for Store 102", () => {
    const result = getStoreInventoryAndSales("102", "8847291");
    expect(result.on_hand).toBe(12);
    expect(result.units_sold_last_24h).toBe(14);
    expect(result.demand_gap).toBe(2);
    expect(result.stockout_risk).toBe("moderate");
  });

  it("throws a helpful error for an unknown store/SKU", () => {
    expect(() => getStoreInventoryAndSales("999", "8847291")).toThrow(
      /No StoreLink data/,
    );
  });
});

describe("createReplenishmentOrder", () => {
  it("returns a submitted order echoing the inputs", () => {
    const order = createReplenishmentOrder("47", "8847291", 8);
    expect(order.status).toBe("submitted");
    expect(order.store_id).toBe("47");
    expect(order.sku).toBe("8847291");
    expect(order.quantity).toBe(8);
    expect(order.order_id).toContain("47");
  });

  it("rejects non-positive or non-integer quantities", () => {
    expect(() => createReplenishmentOrder("47", "8847291", 0)).toThrow();
    expect(() => createReplenishmentOrder("47", "8847291", -3)).toThrow();
    expect(() => createReplenishmentOrder("47", "8847291", 2.5)).toThrow();
  });
});
