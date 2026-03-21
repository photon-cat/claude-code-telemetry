#!/usr/bin/env bun
/**
 * cct-agent — Claude Code Telemetry agent.
 *
 * Usage:
 *   cct-agent setup                    Install hooks + daemon
 *   cct-agent daemon                   Run as daemon (called by launchd/systemd)
 *   cct-agent hook                     Handle hook event (called by CC, reads stdin)
 *   cct-agent connect <url> --key <k>  Link to remote server
 *   cct-agent disconnect               Unlink from remote server
 *   cct-agent status                   Show daemon status
 *   cct-agent uninstall                Remove hooks + daemon
 */

import { startDaemon } from "./daemon";
import { handleHook } from "./hooks";
import { runSetup, runUninstall, showStatus, connectServer, disconnectServer, loadConfig } from "./setup";

const command = process.argv[2];
const config = loadConfig();

switch (command) {
  case "setup":
    await runSetup();
    break;

  case "daemon":
    await startDaemon();
    break;

  case "hook":
    await handleHook(config.telemetry_home);
    break;

  case "connect":
    await connectServer(process.argv.slice(3));
    break;

  case "disconnect":
    await disconnectServer();
    break;

  case "status":
    await showStatus();
    break;

  case "uninstall":
    await runUninstall();
    break;

  default:
    console.log(`cct-agent — Claude Code Telemetry

Usage:
  cct-agent setup                    Install hooks + start daemon
  cct-agent daemon                   Run as daemon
  cct-agent hook                     Handle hook event (stdin)
  cct-agent connect <url> --key <k>  Connect to remote server
  cct-agent disconnect               Disconnect from server
  cct-agent status                   Show status
  cct-agent uninstall                Remove hooks + daemon
`);
    break;
}
