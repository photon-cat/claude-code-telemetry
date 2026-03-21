/**
 * Agent daemon — runs web server, optional WebSocket to remote server.
 */

import { mkdirSync, writeFileSync, unlinkSync } from "fs";
import { join } from "path";
import { startWebServer } from "./web";
import { backfillTranscripts } from "./indexer";
import { loadConfig } from "./setup";

export async function startDaemon(): Promise<void> {
  const config = loadConfig();
  const th = config.telemetry_home;

  // Ensure directories
  mkdirSync(th, { recursive: true });
  mkdirSync(join(th, "active"), { recursive: true });
  mkdirSync(join(th, "logs"), { recursive: true });

  // Write PID file
  const pidFile = join(th, "agent.pid");
  writeFileSync(pidFile, process.pid.toString());

  // Start web server
  const server = startWebServer(th, config.port);
  console.log(`cct-agent daemon running on http://localhost:${config.port}`);
  console.log(`Data: ${th}`);

  // Backfill transcripts on startup
  const count = backfillTranscripts(th);
  if (count > 0) {
    console.log(`Backfilled ${count} sessions from ~/.claude/projects/`);
  }

  // TODO: Start WebSocket client if server_url is configured
  // if (config.server_url && config.server_key) {
  //   startWsClient(config);
  // }

  // Clean up on exit
  process.on("SIGTERM", () => {
    console.log("Shutting down...");
    try { unlinkSync(pidFile); } catch {}
    server.stop();
    process.exit(0);
  });

  process.on("SIGINT", () => {
    try { unlinkSync(pidFile); } catch {}
    server.stop();
    process.exit(0);
  });
}
