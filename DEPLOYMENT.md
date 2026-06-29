# Deployment Guide — Korral StoreLink MCP Server

This document covers how to build, run, and wire the server into an MCP host, plus
the operational details (transport, logging, configuration).

> **TL;DR**
> ```bash
> npm install && npm run build      # produces dist/index.js
> node dist/index.js                # runs the server over stdio
> ```
> or with Docker:
> ```bash
> docker build -t korral-storelink-mcp .
> docker run --rm -i -v "$PWD/logs:/app/logs" korral-storelink-mcp
> ```

---

## 1. What this server is

A standalone [Model Context Protocol](https://modelcontextprotocol.io) server that
exposes Korral's **StoreLink** backend to an AI agent via two collapsed, semantic
tools:

| Tool | Purpose |
| --- | --- |
| `get_store_inventory_and_sales(store_id, sku)` | On-hand inventory **and** trailing-24h POS sales in one call, with a pre-computed `demand_gap` and `stockout_risk`. |
| `create_replenishment_order(store_id, sku, quantity)` | Raises a (mock) replenishment order. |

**Transport: Stdio.** The server reads JSON-RPC from **stdin** and writes to
**stdout**. Stdout carries *only* protocol traffic — all diagnostics go to stderr or
the log files. This is the transport MCP hosts (Claude Desktop, IDEs, agent
runtimes) use to launch a local server as a child process.

---

## 2. Prerequisites

- **Node.js 20+** (for local/native runs)
- **npm 10+**
- **Docker** (optional, for the containerized artifact)

---

## 3. Build & run locally (native Node)

```bash
npm install        # install dependencies
npm run typecheck  # optional: tsc --noEmit
npm test           # optional: vitest (5 unit tests)
npm run build      # esbuild -> single bundled dist/index.js (~335 KB)
npm start          # node dist/index.js  (serves over stdio)
```

For development without a build step:

```bash
npm run dev        # tsx src/index.ts
```

Because the transport is stdio, running `npm start` in a bare terminal will appear
to "hang" — it is waiting for JSON-RPC on stdin. That is expected; an MCP host
drives it. To smoke-test by hand, pipe in a handshake:

```bash
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"smoke","version":"0"}}}' \
  '{"jsonrpc":"2.0","method":"notifications/initialized"}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' \
  | node dist/index.js
```

---

## 4. Run with Docker (runnable artifact)

The [`Dockerfile`](./Dockerfile) is a two-stage build: stage one installs deps and
bundles with esbuild; the runtime stage copies **only** `dist/index.js` (esbuild
bundles all dependencies, so no `node_modules` ships) and runs as the unprivileged
`node` user.

```bash
# Build the image
docker build -t korral-storelink-mcp .

# Run it. -i keeps stdin open for the stdio transport.
# Mount a host directory at /app/logs to inspect the audit/debug logs.
docker run --rm -i -v "$PWD/logs:/app/logs" korral-storelink-mcp
```

Smoke test against the container:

```bash
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"smoke","version":"0"}}}' \
  '{"jsonrpc":"2.0","method":"notifications/initialized"}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"get_store_inventory_and_sales","arguments":{"store_id":"47","sku":"8847291"}}}' \
  | docker run --rm -i -v "$PWD/logs:/app/logs" korral-storelink-mcp
```

---

## 5. Wiring into an MCP host

MCP hosts launch the server as a subprocess. Example host config (e.g. Claude
Desktop `claude_desktop_config.json`, or a `.mcp.json`):

**Native Node:**
```json
{
  "mcpServers": {
    "korral-storelink": {
      "command": "node",
      "args": ["/absolute/path/to/dist/index.js"]
    }
  }
}
```

**Docker:**
```json
{
  "mcpServers": {
    "korral-storelink": {
      "command": "docker",
      "args": ["run", "--rm", "-i",
               "-v", "/absolute/path/to/logs:/app/logs",
               "korral-storelink-mcp"]
    }
  }
}
```

> **Important — working directory & logs.** Hosts often launch servers from an
> arbitrary (and sometimes unwritable) directory — e.g. `npx` launches with
> `cwd = C:\Windows\System32` on Windows. The logger therefore does **not** use
> `process.cwd()`. It anchors the log directory to the server's own module
> location (`<dist>/../logs`), and you can override it with `KORRAL_LOG_DIR`.

---

## 6. Observability — the two log files

Every tool invocation writes to **two** local files (see `src/logger.ts`):

| File | Audience | Format |
| --- | --- | --- |
| `logs/fde_debug.log` | Forward Deployed Engineer debugging at 11pm | Structured JSONL: timestamp, level, tool, phase, `request_id`, raw params, simulated upstream HTTP metadata, result/error. |
| `logs/buyer_audit.log` | Korral category buyer reading the trail next morning | Plain-English, timestamped sentences describing each business decision. |

- Both files **append**; they are never truncated on start. Reset between demos
  with `npm run clean:logs`.
- A `request_id` correlates the FDE and buyer lines for the same call.
- Log writes are best-effort and error-swallowing **by design** — a failed write
  can never crash a tool call or leak a byte onto stdout.

### Log location resolution (in order)
1. `KORRAL_LOG_DIR` environment variable, if set (the Docker image sets it to `/app/logs`).
2. Otherwise `<directory of dist/index.js>/../logs` → i.e. `<projectRoot>/logs`.

---

## 7. Configuration reference

| Variable | Default | Purpose |
| --- | --- | --- |
| `KORRAL_LOG_DIR` | `<projectRoot>/logs` (native), `/app/logs` (Docker) | Directory for `fde_debug.log` and `buyer_audit.log`. |

---

## 8. Mock data

The mock StoreLink backend (`src/mockData.ts`) tracks one SKU — **8847291, Madeta
butter 250g** — at two stores:

| Store | On-hand | POS (last 24h) | Demand gap |
| ----- | ------- | -------------- | ---------- |
| 47    | 2       | 10             | **8** (high risk) |
| 102   | 12      | 14             | **2** (moderate)  |

There is no external network dependency — the "StoreLink API" is simulated
in-process, so the container runs fully offline.

---

## 9. Health / verification checklist

```bash
npm run typecheck   # no type errors
npm test            # 5/5 passing
npm run build       # dist/index.js emitted
docker build -t korral-storelink-mcp .   # image builds
```

A successful `tools/list` response over stdio (see the smoke tests above) confirms
the server is live and advertising both tools.
