/**
 * Hook handler — invoked by Claude Code as `cct-agent hook`.
 * Reads JSON from stdin, processes the hook event, writes to telemetry data.
 */

import { existsSync, mkdirSync, writeFileSync, unlinkSync } from "fs";
import { join } from "path";
import { indexTranscript, appendJsonl, backfillTranscripts } from "./indexer";
import type { SessionSummary } from "../shared/types";

interface HookInput {
  session_id?: string;
  hook_event_name?: string;
  cwd?: string;
  model?: string;
  transcript_path?: string;
  [key: string]: unknown;
}

export async function handleHook(telemetryHome: string): Promise<void> {
  // Read JSON from stdin
  const input = await readStdin();
  if (!input) {
    process.stdout.write("{}");
    return;
  }

  let data: HookInput;
  try {
    data = JSON.parse(input);
  } catch {
    process.stdout.write("{}");
    return;
  }

  // Try to forward to running daemon first
  const port = process.env.CCT_AGENT_PORT || "3456";
  try {
    const resp = await fetch(`http://localhost:${port}/internal/hook`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: input,
    });
    if (resp.ok) {
      process.stdout.write("{}");
      return;
    }
  } catch {
    // Daemon not running — fallback to direct processing
  }

  // Direct processing (no daemon)
  await processHookDirect(telemetryHome, data);
  process.stdout.write("{}");
}

export async function processHookDirect(telemetryHome: string, data: HookInput): Promise<void> {
  const sessionsFile = join(telemetryHome, "sessions.jsonl");
  const activeDir = join(telemetryHome, "active");
  mkdirSync(activeDir, { recursive: true });

  const sessionId = data.session_id || "unknown";
  const eventName = data.hook_event_name || "";

  if (eventName === "SessionStart" || (!eventName && data.transcript_path)) {
    // Write active marker
    writeFileSync(
      join(activeDir, `${sessionId}.json`),
      JSON.stringify({
        session_id: sessionId,
        started_at: new Date().toISOString(),
        cwd: data.cwd || "",
        model: data.model || "",
        transcript_path: data.transcript_path || "",
      })
    );

    // Write initial session summary
    const initial: SessionSummary = {
      session_id: sessionId,
      _ts: new Date().toISOString(),
      _type: "session_summary",
      _state: "active",
      _date: new Date().toISOString().slice(0, 10),
      transcript_path: data.transcript_path || null,
      slug: null,
      model: data.model || null,
      version: null,
      git_branch: null,
      cwd: data.cwd || null,
      message_count: 0,
      user_messages: 0,
      assistant_messages: 0,
      tool_results: 0,
      total_input_tokens: 0,
      total_output_tokens: 0,
      total_cache_read_tokens: 0,
      total_cache_creation_tokens: 0,
      first_timestamp: new Date().toISOString(),
      last_timestamp: null,
      last_prompt: null,
    };
    appendJsonl(sessionsFile, initial);

    // Backfill in background (non-blocking)
    setTimeout(() => backfillTranscripts(telemetryHome), 100);
  }

  if (eventName === "Stop") {
    // Index final transcript
    const transcriptPath = data.transcript_path || "";
    if (transcriptPath && existsSync(transcriptPath)) {
      const summary = indexTranscript(transcriptPath, sessionId, "completed");
      appendJsonl(sessionsFile, summary);
    }

    // Remove active marker
    const markerPath = join(activeDir, `${sessionId}.json`);
    try { unlinkSync(markerPath); } catch {}
  }
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of Bun.stdin.stream()) {
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8").trim();
}
