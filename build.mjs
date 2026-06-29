import { build } from "esbuild";

/**
 * Bundle the MCP server into a single, self-contained production file.
 *
 * We bundle dependencies (rather than relying on node_modules at runtime) so the
 * server can be dropped into any MCP host config as a single `node dist/index.js`
 * command. The shebang banner makes the output directly executable.
 */
await build({
  entryPoints: ["src/index.ts"],
  outfile: "dist/index.js",
  bundle: true,
  platform: "node",
  target: "node20",
  format: "esm",
  minify: true,
  sourcemap: false,
  banner: {
    js: "#!/usr/bin/env node",
  },
  // Node built-ins are provided by the runtime; everything else is bundled.
  external: [],
  logLevel: "info",
});

console.log("Built dist/index.js");
