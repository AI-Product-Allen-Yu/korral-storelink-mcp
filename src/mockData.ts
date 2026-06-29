/**
 * Mock backend for the Korral "StoreLink" API.
 *
 * In production these two shapes come from two separate StoreLink endpoints:
 *   - GET /inventory/{store_id}/{sku}   -> warehouse / shelf on-hand counts
 *   - GET /pos/{store_id}/{sku}/sales   -> point-of-sale units sold
 *
 * The MCP server collapses both into a single tool response so an AI agent can
 * reason about a potential stock-out in one call instead of two.
 */

export interface ProductInfo {
  sku: string;
  name: string;
  unit: string;
}

export interface InventoryRecord {
  /** Units physically counted as available in this store right now. */
  on_hand: number;
  /** ISO timestamp of the last inventory sync for this store/SKU. */
  last_counted_at: string;
}

export interface PosRecord {
  /** Units sold through the register in the trailing 24 hours. */
  units_sold_last_24h: number;
  /** ISO timestamp of the most recent POS transaction for this store/SKU. */
  last_sale_at: string;
}

export interface StoreSkuData {
  product: ProductInfo;
  inventory: InventoryRecord;
  pos: PosRecord;
}

/** The single SKU this mock tracks. */
export const PRODUCT: ProductInfo = {
  sku: "8847291",
  name: "Madeta butter 250g",
  unit: "each",
};

/**
 * Keyed by `${store_id}:${sku}`.
 *
 * Store 47  -> on_hand 2,  sold 10 in 24h  => 8-unit demand gap (likely stock-out)
 * Store 102 -> on_hand 12, sold 14 in 24h  => 2-unit demand gap (healthy)
 */
export const STORE_SKU_DATA: Record<string, StoreSkuData> = {
  "47:8847291": {
    product: PRODUCT,
    inventory: {
      on_hand: 2,
      last_counted_at: "2026-06-29T06:00:00Z",
    },
    pos: {
      units_sold_last_24h: 10,
      last_sale_at: "2026-06-29T13:42:00Z",
    },
  },
  "102:8847291": {
    product: PRODUCT,
    inventory: {
      on_hand: 12,
      last_counted_at: "2026-06-29T06:00:00Z",
    },
    pos: {
      units_sold_last_24h: 14,
      last_sale_at: "2026-06-29T13:55:00Z",
    },
  },
};

export function lookupStoreSku(
  storeId: string,
  sku: string,
): StoreSkuData | undefined {
  return STORE_SKU_DATA[`${storeId}:${sku}`];
}

export interface ReplenishmentOrder {
  order_id: string;
  store_id: string;
  sku: string;
  quantity: number;
  status: "submitted";
  created_at: string;
}

/**
 * Simulates a POST to the StoreLink replenishment endpoint.
 *
 * A real implementation would `fetch(POST /replenishment-orders)`; here we just
 * mint a deterministic-ish order id and echo back a confirmation payload.
 */
export function createMockReplenishmentOrder(
  storeId: string,
  sku: string,
  quantity: number,
): ReplenishmentOrder {
  const orderId = `RPL-${storeId}-${sku}-${quantity}`;
  return {
    order_id: orderId,
    store_id: storeId,
    sku,
    quantity,
    status: "submitted",
    created_at: "2026-06-29T14:00:00Z",
  };
}
