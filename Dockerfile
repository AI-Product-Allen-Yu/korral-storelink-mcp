# syntax=docker/dockerfile:1

# ---------------------------------------------------------------------------
# Build stage: install dev deps, typecheck/test optional, bundle with esbuild.
# ---------------------------------------------------------------------------
FROM node:20-alpine AS build

WORKDIR /app

# Install dependencies against the lockfile first for better layer caching.
COPY package.json package-lock.json* ./
RUN npm ci

# Copy sources and produce the single bundled production file (dist/index.js).
COPY tsconfig.json build.mjs ./
COPY src ./src
RUN npm run build

# ---------------------------------------------------------------------------
# Runtime stage: only the bundled artifact, no node_modules, no sources.
# esbuild bundles every dependency into dist/index.js, so the runtime image
# needs nothing but the file itself.
# ---------------------------------------------------------------------------
FROM node:20-alpine AS runtime

WORKDIR /app

# Write logs to a fixed, writable directory regardless of how the container is
# launched. The logger honours KORRAL_LOG_DIR (see src/logger.ts).
ENV KORRAL_LOG_DIR=/app/logs
RUN mkdir -p /app/logs && chown -R node:node /app

COPY --from=build /app/dist/index.js ./dist/index.js

# Run as the unprivileged built-in 'node' user.
USER node

# The MCP server speaks JSON-RPC over stdio — keep stdin open and stdout clean.
ENTRYPOINT ["node", "dist/index.js"]
