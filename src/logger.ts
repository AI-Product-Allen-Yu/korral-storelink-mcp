/**
 * Dual-logging utility for the Korral StoreLink MCP server.
 *
 * We write to TWO local files, each aimed at a different reader:
 *
 *   fde_debug.log   — Structured JSON, one object per line (JSONL). For a Forward
 *                     Deployed Engineer debugging at 11pm: raw params, timestamps,
 *                     request ids, and simulated HTTP response metadata.
 *
 *   buyer_audit.log — Plain-English narrative, one sentence per line. For a Korral
 *                     category buyer skimming the audit trail the next morning:
 *                     exactly what business decisions the agent made, and why.
 *
 * CRITICAL: neither logger ever writes to stdout. Stdout is reserved exclusively
 * for the MCP JSON-RPC stream — any stray byte there corrupts the protocol. All
 * diagnostics go to files (or stderr, elsewhere).
 */

import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

/**
 * Resolve the directory the logs live in.
 *
 * We deliberately do NOT use process.cwd(): an MCP host launches the server from
 * wherever it pleases (e.g. npx runs it with cwd = C:\Windows\System32), which is
 * often unwritable — and our writes are swallowed, so the logs would silently
 * vanish. Instead we anchor to this module's own location:
 *
 *   dist/index.js (prod)  ->  <projectRoot>/logs
 *   src/logger.ts (dev)   ->  <projectRoot>/logs
 *
 * Set KORRAL_LOG_DIR to override (e.g. a central log volume in deployment).
 */
function resolveLogDir(): string {
  if (process.env.KORRAL_LOG_DIR) return process.env.KORRAL_LOG_DIR;
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    return resolve(here, "..", "logs");
  } catch {
    return resolve(process.cwd(), "logs");
  }
}

const LOG_DIR = resolveLogDir();

// Create the log directory once at load — best-effort, never throws.
try {
  mkdirSync(LOG_DIR, { recursive: true });
} catch {
  // If this fails the per-write appends will fail too and be swallowed below;
  // either way we never crash the server or write to stdout.
}

export const FDE_DEBUG_LOG = resolve(LOG_DIR, "fde_debug.log");
export const BUYER_AUDIT_LOG = resolve(LOG_DIR, "buyer_audit.log");

/** Simulated metadata for one upstream StoreLink HTTP call. */
export interface UpstreamCall {
  method: "GET" | "POST";
  url: string;
  status: number;
  latency_ms: number;
}

export interface FdeDebugEntry {
  level: "debug" | "info" | "error";
  tool: string;
  /** Lifecycle stage: the call came in, succeeded, or failed. */
  phase: "invocation" | "result" | "error";
  request_id: string;
  /** Raw, unredacted tool parameters as received. */
  params: Record<string, unknown>;
  /** Simulated HTTP response metadata for any backend calls made. */
  upstream?: UpstreamCall[];
  /** The payload returned to the agent (result phase only). */
  result?: unknown;
  /** Error message (error phase only). */
  error?: string;
}

/**
 * Append a single line to a log file. Logging must never break a tool call, so
 * write failures are swallowed — and we never fall back to stdout.
 */
function writeLine(file: string, line: string): void {
  try {
    appendFileSync(file, line + "\n", "utf8");
  } catch {
    // Intentionally ignored: observability is best-effort and must not throw
    // into the tool handler, nor leak to stdout.
  }
}

/** Correlation id shared between the FDE and buyer log lines for one call. */
export function newRequestId(): string {
  return randomUUID();
}

/** Write one structured JSONL record to fde_debug.log. */
export function logFdeDebug(entry: FdeDebugEntry): void {
  const record = { timestamp: new Date().toISOString(), ...entry };
  writeLine(FDE_DEBUG_LOG, JSON.stringify(record));
}

/** Write one plain-English sentence (timestamp-prefixed) to buyer_audit.log. */
export function logBuyerAudit(message: string): void {
  const timestamp = new Date().toISOString();
  writeLine(BUYER_AUDIT_LOG, `[${timestamp}] ${message}`);
}

/**
 * Build simulated HTTP response metadata for a mock StoreLink endpoint.
 * Latency is randomized within a realistic band so the debug log reads like a
 * real distributed call rather than an instant in-memory lookup.
 */
export function simulatedUpstream(
  method: UpstreamCall["method"],
  url: string,
  status = 200,
): UpstreamCall {
  const latency_ms = 20 + Math.floor(Math.random() * 60);
  return { method, url, status, latency_ms };
}
