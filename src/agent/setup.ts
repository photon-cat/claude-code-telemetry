/**
 * Setup/uninstall — wires hooks into ~/.claude/settings.json,
 * installs daemon as launchd/systemd service.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync, unlinkSync, realpathSync } from "fs";
import { join, resolve } from "path";
import { homedir } from "os";
import { platform } from "process";
import type { AgentConfig } from "../shared/types";

function getAgentBinPath(): string {
  // In a compiled Bun binary, process.execPath gives the real binary path
  return process.execPath;
}

const GREEN = "\x1b[32m";
const YELLOW = "\x1b[33m";
const RED = "\x1b[31m";
const NC = "\x1b[0m";

function info(msg: string) { console.log(`${GREEN}[cct]${NC} ${msg}`); }
function warn(msg: string) { console.log(`${YELLOW}[cct]${NC} ${msg}`); }
function err(msg: string) { console.log(`${RED}[cct]${NC} ${msg}`); }

export function getDefaultConfig(): AgentConfig {
  return {
    port: parseInt(process.env.CCT_PORT || "3456"),
    proxy_port: parseInt(process.env.CCT_PROXY_PORT || "9876"),
    telemetry_home: process.env.CLAUDE_TELEMETRY_HOME || join(homedir(), ".claude-telemetry"),
  };
}

export function loadConfig(): AgentConfig {
  const defaults = getDefaultConfig();
  const configPath = join(defaults.telemetry_home, "config.json");
  if (existsSync(configPath)) {
    try {
      const saved = JSON.parse(readFileSync(configPath, "utf8"));
      return { ...defaults, ...saved };
    } catch {}
  }
  return defaults;
}

export function saveConfig(config: AgentConfig): void {
  mkdirSync(config.telemetry_home, { recursive: true });
  writeFileSync(
    join(config.telemetry_home, "config.json"),
    JSON.stringify(config, null, 2) + "\n"
  );
}

export async function runSetup(): Promise<void> {
  const config = loadConfig();
  const th = config.telemetry_home;

  info("Setting up cct-agent...");

  // Create directories
  mkdirSync(th, { recursive: true });
  mkdirSync(join(th, "active"), { recursive: true });
  mkdirSync(join(th, "logs"), { recursive: true });

  // Save config
  saveConfig(config);
  info(`Config saved to ${join(th, "config.json")}`);

  // Install hooks
  installHooks(config);

  // Install daemon service
  installDaemon(config);

  console.log("");
  info("Setup complete!");
  info(`  Hooks: SessionStart + Stop in ~/.claude/settings.json`);
  info(`  Viewer: http://localhost:${config.port}`);
  info(`  Data: ${th}`);
  console.log("");
  info("Start a new Claude Code session to begin collecting telemetry.");
  info("All prior sessions will be backfilled on first hook invocation.");
}

function installHooks(config: AgentConfig): void {
  const settingsPath = join(homedir(), ".claude", "settings.json");
  mkdirSync(join(homedir(), ".claude"), { recursive: true });

  let settings: any = {};
  if (existsSync(settingsPath)) {
    try { settings = JSON.parse(readFileSync(settingsPath, "utf8")); } catch {}
  }

  const agentBin = getAgentBinPath();

  // Remove existing cct hooks
  if (settings.hooks?.SessionStart) {
    settings.hooks.SessionStart = settings.hooks.SessionStart.filter(
      (entry: any) => !entry.hooks?.some((h: any) => h.command?.includes("cct-agent") || h.command?.includes("session-start.sh"))
    );
  }
  if (settings.hooks?.Stop) {
    settings.hooks.Stop = settings.hooks.Stop.filter(
      (entry: any) => !entry.hooks?.some((h: any) => h.command?.includes("cct-agent") || h.command?.includes("session-stop.sh"))
    );
  }

  // Add new hooks
  if (!settings.hooks) settings.hooks = {};
  if (!settings.hooks.SessionStart) settings.hooks.SessionStart = [];
  if (!settings.hooks.Stop) settings.hooks.Stop = [];

  settings.hooks.SessionStart.push({
    hooks: [{ type: "command", command: `${agentBin} hook`, timeout: 30 }],
  });
  settings.hooks.Stop.push({
    hooks: [{ type: "command", command: `${agentBin} hook`, timeout: 15 }],
  });

  writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + "\n");
  info(`Hooks installed in ${settingsPath}`);
}

function installDaemon(config: AgentConfig): void {
  const agentBin = getAgentBinPath();

  if (platform === "darwin") {
    installLaunchd(agentBin, config);
  } else {
    installSystemd(agentBin, config);
  }
}

function installLaunchd(agentBin: string, config: AgentConfig): void {
  const plist = join(homedir(), "Library", "LaunchAgents", "com.cct-agent.plist");
  mkdirSync(join(homedir(), "Library", "LaunchAgents"), { recursive: true });

  const content = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.cct-agent</string>
  <key>ProgramArguments</key>
  <array>
    <string>${agentBin}</string>
    <string>daemon</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>CLAUDE_TELEMETRY_HOME</key>
    <string>${config.telemetry_home}</string>
    <key>CCT_PORT</key>
    <string>${config.port}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${config.telemetry_home}/agent.log</string>
  <key>StandardErrorPath</key>
  <string>${config.telemetry_home}/agent.log</string>
</dict>
</plist>`;

  // Unload existing
  try { Bun.spawnSync(["launchctl", "unload", plist]); } catch {}

  writeFileSync(plist, content);
  Bun.spawnSync(["launchctl", "load", plist]);
  info(`Daemon installed (launchd) — http://localhost:${config.port}`);
}

function installSystemd(agentBin: string, config: AgentConfig): void {
  const serviceDir = join(homedir(), ".config", "systemd", "user");
  mkdirSync(serviceDir, { recursive: true });
  const servicePath = join(serviceDir, "cct-agent.service");

  const content = `[Unit]
Description=CCT Agent — Claude Code Telemetry
After=network.target

[Service]
Type=simple
ExecStart=${agentBin} daemon
Environment=CLAUDE_TELEMETRY_HOME=${config.telemetry_home}
Environment=CCT_PORT=${config.port}
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
`;

  writeFileSync(servicePath, content);
  Bun.spawnSync(["systemctl", "--user", "daemon-reload"]);
  Bun.spawnSync(["systemctl", "--user", "enable", "cct-agent"]);
  Bun.spawnSync(["systemctl", "--user", "start", "cct-agent"]);
  info(`Daemon installed (systemd) — http://localhost:${config.port}`);
}

export async function runUninstall(): Promise<void> {
  info("Uninstalling cct-agent...");

  // Remove hooks from settings.json
  const settingsPath = join(homedir(), ".claude", "settings.json");
  if (existsSync(settingsPath)) {
    try {
      const settings = JSON.parse(readFileSync(settingsPath, "utf8"));
      if (settings.hooks?.SessionStart) {
        settings.hooks.SessionStart = settings.hooks.SessionStart.filter(
          (entry: any) => !entry.hooks?.some((h: any) => h.command?.includes("cct-agent"))
        );
        if (!settings.hooks.SessionStart.length) delete settings.hooks.SessionStart;
      }
      if (settings.hooks?.Stop) {
        settings.hooks.Stop = settings.hooks.Stop.filter(
          (entry: any) => !entry.hooks?.some((h: any) => h.command?.includes("cct-agent"))
        );
        if (!settings.hooks.Stop.length) delete settings.hooks.Stop;
      }
      if (settings.hooks && !Object.keys(settings.hooks).length) delete settings.hooks;
      writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + "\n");
      info("Hooks removed from settings.json");
    } catch {}
  }

  // Remove daemon
  if (platform === "darwin") {
    const plist = join(homedir(), "Library", "LaunchAgents", "com.cct-agent.plist");
    if (existsSync(plist)) {
      try { Bun.spawnSync(["launchctl", "unload", plist]); } catch {}
      unlinkSync(plist);
      info("Daemon removed (launchd)");
    }
  } else {
    Bun.spawnSync(["systemctl", "--user", "stop", "cct-agent"]);
    Bun.spawnSync(["systemctl", "--user", "disable", "cct-agent"]);
    const servicePath = join(homedir(), ".config", "systemd", "user", "cct-agent.service");
    if (existsSync(servicePath)) {
      unlinkSync(servicePath);
      Bun.spawnSync(["systemctl", "--user", "daemon-reload"]);
      info("Daemon removed (systemd)");
    }
  }

  const th = loadConfig().telemetry_home;
  info(`Uninstall complete. Data in ${th} is preserved.`);
}

export async function showStatus(): Promise<void> {
  const config = loadConfig();
  const th = config.telemetry_home;

  console.log("cct-agent status");
  console.log(`  Data: ${th}`);
  console.log(`  Port: ${config.port}`);

  // Check if daemon is running
  try {
    const resp = await fetch(`http://localhost:${config.port}/api/overview`);
    if (resp.ok) {
      const data = await resp.json() as any;
      console.log(`  Daemon: ${GREEN}running${NC}`);
      console.log(`  Sessions: ${data.totals?.sessions || 0}`);
      console.log(`  Viewer: http://localhost:${config.port}`);
    } else {
      console.log(`  Daemon: ${RED}error${NC} (port ${config.port} responding but not healthy)`);
    }
  } catch {
    console.log(`  Daemon: ${YELLOW}not running${NC}`);
  }

  if (config.server_url) {
    console.log(`  Server: ${config.server_url}`);
  } else {
    console.log(`  Server: not connected`);
  }
}

export async function connectServer(args: string[]): Promise<void> {
  if (args.length < 1) {
    err("Usage: cct-agent connect <server-url> --key <api-key>");
    process.exit(1);
  }

  const serverUrl = args[0];
  const keyIdx = args.indexOf("--key");
  const key = keyIdx >= 0 ? args[keyIdx + 1] : undefined;

  if (!key) {
    err("--key is required");
    process.exit(1);
  }

  const config = loadConfig();
  config.server_url = serverUrl;
  config.server_key = key;
  saveConfig(config);

  info(`Server configured: ${serverUrl}`);
  info("Restart the daemon to connect: launchctl unload/load or systemctl restart");
}

export async function disconnectServer(): Promise<void> {
  const config = loadConfig();
  delete config.server_url;
  delete config.server_key;
  saveConfig(config);
  info("Server disconnected. Restart daemon to apply.");
}
