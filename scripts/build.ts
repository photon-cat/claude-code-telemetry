#!/usr/bin/env bun
/**
 * Build script — embeds UI assets then compiles binaries.
 *
 * Usage:
 *   bun run scripts/build.ts              # build for current platform
 *   bun run scripts/build.ts --all        # build for all platforms
 */

import { join, dirname } from "path";

const ROOT = join(dirname(import.meta.dir));
const DIST = join(ROOT, "dist");

// Step 1: Embed UI assets
console.log("Embedding UI assets...");
const embedResult = Bun.spawnSync(["bun", "run", join(ROOT, "scripts", "embed-ui.ts")]);
if (embedResult.exitCode !== 0) {
  console.error("Failed to embed UI:", new TextDecoder().decode(embedResult.stderr));
  process.exit(1);
}

// Step 2: Compile
const { mkdirSync } = await import("fs");
mkdirSync(DIST, { recursive: true });

const buildAll = process.argv.includes("--all");

interface Target {
  name: string;
  bunTarget: string;
}

const agentTargets: Target[] = buildAll
  ? [
      { name: "cct-agent-darwin-arm64", bunTarget: "bun-darwin-arm64" },
      { name: "cct-agent-darwin-x64", bunTarget: "bun-darwin-x64" },
      { name: "cct-agent-linux-x64", bunTarget: "bun-linux-x64" },
    ]
  : [
      { name: "cct-agent", bunTarget: "bun" },  // current platform
    ];

const serverTargets: Target[] = buildAll
  ? [
      { name: "cct-server-linux-x64", bunTarget: "bun-linux-x64" },
    ]
  : [];

for (const target of [...agentTargets, ...serverTargets]) {
  const isServer = target.name.includes("server");
  const entrypoint = isServer
    ? join(ROOT, "src", "server", "index.ts")
    : join(ROOT, "src", "agent", "index.ts");
  const outfile = join(DIST, target.name);

  console.log(`Building ${target.name}...`);
  const args = [
    "bun", "build", "--compile",
    ...(target.bunTarget !== "bun" ? ["--target", target.bunTarget] : []),
    entrypoint,
    "--outfile", outfile,
  ];

  const result = Bun.spawnSync(args);
  if (result.exitCode !== 0) {
    console.error(`Failed to build ${target.name}:`, new TextDecoder().decode(result.stderr));
  } else {
    console.log(`  -> ${outfile}`);
  }
}

console.log("Build complete!");
