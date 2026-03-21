/**
 * Claude Code process manager — spawns, stops, restarts CC instances.
 * Relays stdin/stdout for remote control.
 */

import { mkdirSync, appendFileSync } from "fs";
import { join } from "path";
import { makeId } from "../shared/protocol";

export interface ManagedProcess {
  id: string;
  proc: ReturnType<typeof Bun.spawn>;
  cwd: string;
  args: string[];
  startedAt: string;
  sessionId?: string; // CC session_id once correlated
  status: "running" | "stopped" | "error";
  exitCode?: number;
  onOutput?: (stream: "stdout" | "stderr", data: string) => void;
  onStatus?: (status: "running" | "stopped" | "error", exitCode?: number) => void;
}

const processes = new Map<string, ManagedProcess>();

export function getProcesses(): Map<string, ManagedProcess> {
  return processes;
}

export function startCC(opts: {
  cwd: string;
  prompt?: string;
  model?: string;
  args?: string[];
  telemetryHome: string;
  onOutput?: (stream: "stdout" | "stderr", data: string) => void;
  onStatus?: (status: "running" | "stopped" | "error", exitCode?: number) => void;
}): string {
  const id = makeId();
  const ccArgs = ["claude"];

  if (opts.args) ccArgs.push(...opts.args);
  if (opts.prompt) {
    ccArgs.push("-p", opts.prompt);
  }

  const logDir = join(opts.telemetryHome, "cc-output");
  mkdirSync(logDir, { recursive: true });
  const logPath = join(logDir, `${id}.log`);

  const proc = Bun.spawn(ccArgs, {
    cwd: opts.cwd,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env },
  });

  const managed: ManagedProcess = {
    id,
    proc,
    cwd: opts.cwd,
    args: ccArgs,
    startedAt: new Date().toISOString(),
    status: "running",
    onOutput: opts.onOutput,
    onStatus: opts.onStatus,
  };

  processes.set(id, managed);

  // Consume stdout
  (async () => {
    try {
      for await (const chunk of proc.stdout as ReadableStream) {
        const text = new TextDecoder().decode(chunk);
        appendFileSync(logPath, text);
        managed.onOutput?.("stdout", text);
      }
    } catch {}
  })();

  // Consume stderr
  (async () => {
    try {
      for await (const chunk of proc.stderr as ReadableStream) {
        const text = new TextDecoder().decode(chunk);
        appendFileSync(logPath, `[stderr] ${text}`);
        managed.onOutput?.("stderr", text);
      }
    } catch {}
  })();

  // Wait for exit
  proc.exited.then((code) => {
    managed.status = code === 0 ? "stopped" : "error";
    managed.exitCode = code;
    managed.onStatus?.(managed.status, code);
  });

  return id;
}

export function stopCC(id: string, signal: "SIGTERM" | "SIGINT" = "SIGTERM"): boolean {
  const managed = processes.get(id);
  if (!managed || managed.status !== "running") return false;

  managed.proc.kill(signal === "SIGINT" ? 2 : 15);

  // Force kill after 5 seconds
  setTimeout(() => {
    if (managed.status === "running") {
      managed.proc.kill(9);
    }
  }, 5000);

  return true;
}

export function restartCC(id: string, telemetryHome: string): string | null {
  const managed = processes.get(id);
  if (!managed) return null;

  stopCC(id);
  processes.delete(id);

  return startCC({
    cwd: managed.cwd,
    args: managed.args.slice(1), // remove "claude" prefix
    telemetryHome,
    onOutput: managed.onOutput,
    onStatus: managed.onStatus,
  });
}

export function sendPrompt(id: string, text: string): boolean {
  const managed = processes.get(id);
  if (!managed || managed.status !== "running") return false;

  managed.proc.stdin.write(text + "\n");
  return true;
}

export function interruptCC(id: string): boolean {
  const managed = processes.get(id);
  if (!managed || managed.status !== "running") return false;

  managed.proc.kill(2); // SIGINT
  return true;
}
