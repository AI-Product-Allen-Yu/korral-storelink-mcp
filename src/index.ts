import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import {
  createMockReplenishmentOrder,
  lookupStoreSku,
  type ReplenishmentOrder,
} from "./mockData.js";
import {
  BUYER_AUDIT_LOG,
  FDE_DEBUG_LOG,
  logBuyerAudit,
  logFdeDebug,
  newRequestId,
  simulatedUpstream,
  type UpstreamCall,
} from "./logger.js";

const STORELINK_BASE = "https://storelink.korral.internal";

/**
 * Korral StoreLink MCP server.
 *
 * Design goal: expose the *minimum* number of *semantic* tools an AI agent needs
 * to detect and resolve a stock-out — not a 1:1 mirror of the underlying REST API.
 * See README.md for the full rationale.
 */

// ---------------------------------------------------------------------------
// Input schemas (shared by the tool registration and the unit tests).
// ---------------------------------------------------------------------------

export const StoreInventoryInput = {
  store_id: z
    .string()
    .min(1)
    .describe("Korral store identifier, e.g. \"47\" or \"102\"."),
  sku: z
    .string()
    .min(1)
    .describe("Product SKU to look up, e.g. \"8847291\" (Madeta butter 250g)."),
};

export const ReplenishmentInput = {
  store_id: z.string().min(1).describe("Store that needs replenishment."),
  sku: z.string().min(1).describe("SKU to replenish."),
  quantity: z
    .number()
    .int()
    .positive()
    .describe("Number of units to order. Must be a positive integer."),
};

// ---------------------------------------------------------------------------
// Tool implementations (pure functions — easy to unit test in isolation).
// ---------------------------------------------------------------------------

export interface StoreInventoryAndSales {
  store_id: string;
  product: { sku: string; name: string; unit: string };
  on_hand: number;
  units_sold_last_24h: number;
  /** units_sold_last_24h - on_hand. Positive => demand outran stock. */
  demand_gap: number;
  /** Convenience signal so the agent doesn't have to re-derive intent. */
  stockout_risk: "high" | "moderate" | "low";
  last_counted_at: string;
  last_sale_at: string;
}

/**
 * Combines the StoreLink inventory and POS endpoints into one payload and adds a
 * pre-computed `demand_gap` / `stockout_risk` so the agent spends context on the
 * decision, not on arithmetic.
 */
export function getStoreInventoryAndSales(
  storeId: string,
  sku: string,
): StoreInventoryAndSales {
  const record = lookupStoreSku(storeId, sku);
  if (!record) {
    throw new Error(
      `No StoreLink data for store "${storeId}" and SKU "${sku}". ` +
        `Known stores for SKU 8847291: 47, 102.`,
    );
  }

  const onHand = record.inventory.on_hand;
  const sold = record.pos.units_sold_last_24h;
  const demandGap = sold - onHand;

  let stockoutRisk: StoreInventoryAndSales["stockout_risk"];
  if (demandGap >= 5) stockoutRisk = "high";
  else if (demandGap >= 1) stockoutRisk = "moderate";
  else stockoutRisk = "low";

  return {
    store_id: storeId,
    product: record.product,
    on_hand: onHand,
    units_sold_last_24h: sold,
    demand_gap: demandGap,
    stockout_risk: stockoutRisk,
    last_counted_at: record.inventory.last_counted_at,
    last_sale_at: record.pos.last_sale_at,
  };
}

/** Triggers the mock replenishment POST and returns the confirmation. */
export function createReplenishmentOrder(
  storeId: string,
  sku: string,
  quantity: number,
): ReplenishmentOrder {
  if (!Number.isInteger(quantity) || quantity <= 0) {
    throw new Error(`quantity must be a positive integer, got ${quantity}.`);
  }
  return createMockReplenishmentOrder(storeId, sku, quantity);
}

// ---------------------------------------------------------------------------
// Server wiring.
// ---------------------------------------------------------------------------

/** Wraps any JSON-serializable value into an MCP text-content result. */
function jsonResult(value: unknown) {
  return {
    content: [
      { type: "text" as const, text: JSON.stringify(value, null, 2) },
    ],
  };
}

export function buildServer(): McpServer {
  const server = new McpServer({
    name: "korral-storelink",
    version: "1.0.0",
  });

  server.registerTool(
    "get_store_inventory_and_sales",
    {
      title: "Get store inventory and sales",
      description:
        "Fetch on-hand inventory AND trailing-24h POS sales for a single store/SKU " +
        "in one call. Returns a pre-computed demand_gap and stockout_risk so you can " +
        "decide whether to replenish without making two separate requests.",
      inputSchema: StoreInventoryInput,
    },
    async ({ store_id, sku }) => {
      const requestId = newRequestId();
      const tool = "get_store_inventory_and_sales";
      const params = { store_id, sku };

      logFdeDebug({
        level: "debug",
        tool,
        phase: "invocation",
        request_id: requestId,
        params,
      });

      try {
        const data = getStoreInventoryAndSales(store_id, sku);

        // This single tool fans out to two StoreLink endpoints under the hood.
        const upstream: UpstreamCall[] = [
          simulatedUpstream(
            "GET",
            `${STORELINK_BASE}/inventory/${store_id}/${sku}`,
          ),
          simulatedUpstream(
            "GET",
            `${STORELINK_BASE}/pos/${store_id}/${sku}/sales?window=24h`,
          ),
        ];

        logFdeDebug({
          level: "info",
          tool,
          phase: "result",
          request_id: requestId,
          params,
          upstream,
          result: data,
        });

        logBuyerAudit(
          `Reviewed ${data.product.name} (SKU ${sku}) at Store ${store_id}: ` +
            `${data.on_hand} units on hand against ${data.units_sold_last_24h} ` +
            `sold in the last 24 hours — a ${data.demand_gap}-unit shortfall ` +
            `(${data.stockout_risk} stock-out risk). No order placed at this step.`,
        );

        return jsonResult(data);
      } catch (err) {
        const message = (err as Error).message;
        logFdeDebug({
          level: "error",
          tool,
          phase: "error",
          request_id: requestId,
          params,
          error: message,
        });
        logBuyerAudit(
          `Attempted to review SKU ${sku} at Store ${store_id}, but StoreLink ` +
            `returned no data. No order placed.`,
        );
        return {
          isError: true,
          content: [{ type: "text" as const, text: message }],
        };
      }
    },
  );

  server.registerTool(
    "create_replenishment_order",
    {
      title: "Create replenishment order",
      description:
        "Raise a replenishment (restock) order for a store/SKU via StoreLink. " +
        "Use after get_store_inventory_and_sales shows a meaningful demand gap. " +
        "quantity is the number of units to order (positive integer).",
      inputSchema: ReplenishmentInput,
    },
    async ({ store_id, sku, quantity }) => {
      const requestId = newRequestId();
      const tool = "create_replenishment_order";
      const params = { store_id, sku, quantity };

      logFdeDebug({
        level: "debug",
        tool,
        phase: "invocation",
        request_id: requestId,
        params,
      });

      try {
        const order = createReplenishmentOrder(store_id, sku, quantity);

        const upstream: UpstreamCall[] = [
          simulatedUpstream(
            "POST",
            `${STORELINK_BASE}/replenishment-orders`,
            201,
          ),
        ];

        logFdeDebug({
          level: "info",
          tool,
          phase: "result",
          request_id: requestId,
          params,
          upstream,
          result: order,
        });

        logBuyerAudit(
          `Placed replenishment order ${order.order_id}: ordered ${quantity} ` +
            `units of SKU ${sku} for Store ${store_id} (status: ${order.status}).`,
        );

        return jsonResult(order);
      } catch (err) {
        const message = (err as Error).message;
        logFdeDebug({
          level: "error",
          tool,
          phase: "error",
          request_id: requestId,
          params,
          error: message,
        });
        logBuyerAudit(
          `Tried to place a replenishment order for ${quantity} units of SKU ` +
            `${sku} at Store ${store_id}, but it was rejected (${message}). ` +
            `No order placed.`,
        );
        return {
          isError: true,
          content: [{ type: "text" as const, text: message }],
        };
      }
    },
  );

  return server;
}

async function main(): Promise<void> {
  const server = buildServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  // Stdout is reserved for the JSON-RPC stream; log to stderr.
  console.error("Korral StoreLink MCP server running on stdio.");
  console.error(`  FDE debug log : ${FDE_DEBUG_LOG}`);
  console.error(`  Buyer audit log: ${BUYER_AUDIT_LOG}`);
}

// Only auto-start when executed directly (not when imported by tests).
const isDirectRun =
  typeof process !== "undefined" &&
  !!process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  main().catch((err) => {
    console.error("Fatal error starting StoreLink MCP server:", err);
    process.exit(1);
  });
}
