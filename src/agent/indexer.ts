/**
 * Transcript indexer — replaces all jq pipelines from session-start.sh / session-stop.sh.
 * Reads Claude Code transcript JSONL files and produces SessionSummary objects.
 */

import { readFileSync, readdirSync, existsSync, appendFileSync, statSync } from "fs";
import { join, basename } from "path";
import { homedir } from "os";
import type { SessionSummary, TranscriptEntry, HookEvent, ApiCallPair } from "../shared/types";

// --- JSONL utilities ---

export function loadJsonl<T = unknown>(path: string): T[] {
  if (!existsSync(path)) return [];
  const content = readFileSync(path, "utf8").trim();
  if (!content) return [];
  return content
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      try { return JSON.parse(line) as T; } catch { return null; }
    })
    .filter((x): x is T => x !== null);
}

export function appendJsonl(path: string, obj: unknown): void {
  appendFileSync(path, JSON.stringify(obj) + "\n");
}

// --- Transcript indexing (replaces jq -sc '{...}' pipelines) ---

export function indexTranscript(
  transcriptPath: string,
  sessionId?: string,
  state: "active" | "completed" = "completed"
): SessionSummary {
  const entries = loadJsonl<TranscriptEntry>(transcriptPath);
  const sid = sessionId || basename(transcriptPath, ".jsonl");

  const firstWithTs = entries.find((e) => e.timestamp);
  const lastWithTs = [...entries].reverse().find((e) => e.timestamp);

  return {
    session_id: sid,
    _ts: new Date().toISOString(),
    _type: "session_summary",
    _state: state,
    _date: firstWithTs?.timestamp?.slice(0, 10) ?? new Date().toISOString().slice(0, 10),
    transcript_path: transcriptPath,
    slug: entries.find((e) => e.slug)?.slug ?? null,
    model: entries.find((e) => e.message?.model)?.message!.model ?? null,
    version: entries.find((e) => e.version)?.version ?? null,
    git_branch: entries.find((e) => e.gitBranch)?.gitBranch ?? null,
    cwd: entries.find((e) => e.cwd)?.cwd ?? null,
    message_count: entries.filter((e) => e.type === "user" || e.type === "assistant").length,
    user_messages: entries.filter((e) => e.type === "user" && !e.toolUseResult).length,
    assistant_messages: entries.filter((e) => e.type === "assistant").length,
    tool_results: entries.filter((e) => e.toolUseResult != null).length,
    total_input_tokens: entries.reduce((s, e) => s + (e.message?.usage?.input_tokens ?? 0), 0),
    total_output_tokens: entries.reduce((s, e) => s + (e.message?.usage?.output_tokens ?? 0), 0),
    total_cache_read_tokens: entries.reduce((s, e) => s + (e.message?.usage?.cache_read_input_tokens ?? 0), 0),
    total_cache_creation_tokens: entries.reduce((s, e) => s + (e.message?.usage?.cache_creation_input_tokens ?? 0), 0),
    first_timestamp: firstWithTs?.timestamp ?? null,
    last_timestamp: lastWithTs?.timestamp ?? null,
    last_prompt: entries.find((e) => e.type === "last-prompt")?.lastPrompt ?? null,
  };
}

// --- Session index ---

export function getSessionIndex(telemetryHome: string): SessionSummary[] {
  const all = loadJsonl<SessionSummary>(join(telemetryHome, "sessions.jsonl"));
  const map = new Map<string, SessionSummary>();
  for (const s of all) map.set(s.session_id, s);

  // Mark active sessions
  const active = getActiveSessions(telemetryHome);
  for (const [id, s] of map) {
    if (active.has(id)) s._state = "active";
    else if (!s._state) s._state = "completed";
  }

  return [...map.values()].sort((a, b) =>
    (b.first_timestamp || "").localeCompare(a.first_timestamp || "")
  );
}

export function getActiveSessions(telemetryHome: string): Set<string> {
  const dir = join(telemetryHome, "active");
  if (!existsSync(dir)) return new Set();
  return new Set(
    readdirSync(dir)
      .filter((f) => f.endsWith(".json"))
      .map((f) => f.replace(".json", ""))
  );
}

// --- Backfill: scan ~/.claude/projects/ for un-indexed transcripts ---

export function backfillTranscripts(telemetryHome: string): number {
  const sessionsFile = join(telemetryHome, "sessions.jsonl");
  const existing = new Set(
    loadJsonl<SessionSummary>(sessionsFile).map((s) => s.session_id)
  );

  const projectsDir = join(homedir(), ".claude", "projects");
  if (!existsSync(projectsDir)) return 0;

  let count = 0;
  for (const project of readdirSync(projectsDir)) {
    const projectPath = join(projectsDir, project);
    let files: string[];
    try { files = readdirSync(projectPath); } catch { continue; }

    for (const file of files) {
      if (!file.endsWith(".jsonl")) continue;
      // Skip subagent transcripts
      if (file.includes("_")) continue;

      const sid = file.replace(".jsonl", "");
      if (existing.has(sid)) continue;

      const transcriptPath = join(projectPath, file);
      try {
        const summary = indexTranscript(transcriptPath, sid, "completed");
        appendJsonl(sessionsFile, summary);
        existing.add(sid);
        count++;
      } catch {
        // Skip malformed transcripts
      }
    }
  }

  return count;
}

// --- Date listings ---

export function getDates(telemetryHome: string): string[] {
  const logDir = join(telemetryHome, "logs");
  if (!existsSync(logDir)) return [];
  return readdirSync(logDir)
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
    .sort()
    .reverse();
}

export function getRawApiDates(telemetryHome: string): string[] {
  const dir = join(telemetryHome, "logs", "raw-api");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
    .sort()
    .reverse();
}

// --- Hook events ---

export function getSessionEvents(telemetryHome: string, sessionId: string): HookEvent[] {
  return loadJsonl<HookEvent>(join(telemetryHome, "logs", "sessions", `${sessionId}.jsonl`));
}

// --- Transcripts ---

export function findTranscriptPath(telemetryHome: string, sessionId: string): string | null {
  const sessions = loadJsonl<SessionSummary>(join(telemetryHome, "sessions.jsonl"));
  const summary = [...sessions].reverse().find((s) => s.session_id === sessionId);
  if (summary?.transcript_path && existsSync(summary.transcript_path)) {
    return summary.transcript_path;
  }

  const projectsDir = join(homedir(), ".claude", "projects");
  if (!existsSync(projectsDir)) return null;
  for (const project of readdirSync(projectsDir)) {
    const path = join(projectsDir, project, `${sessionId}.jsonl`);
    if (existsSync(path)) return path;
  }
  return null;
}

export function getTranscript(telemetryHome: string, sessionId: string): TranscriptEntry[] {
  const path = findTranscriptPath(telemetryHome, sessionId);
  if (!path) return [];
  return loadJsonl<TranscriptEntry>(path);
}

export function getTranscriptSize(telemetryHome: string, sessionId: string): number {
  const path = findTranscriptPath(telemetryHome, sessionId);
  if (!path) return 0;
  try { return statSync(path).size; } catch { return 0; }
}

// --- Raw API data ---

export function getRawApiEntries(telemetryHome: string, date: string): Record<string, unknown>[] {
  return loadJsonl(join(telemetryHome, "logs", "raw-api", date, "all.jsonl"));
}

function parseStream(raw: string): { thinking: string; text: string; toolCalls: { name: string; id: string; input: unknown }[]; signatures: string[] } {
  const thinking: string[] = [];
  const text: string[] = [];
  const toolCalls: { name: string; id: string; input: string }[] = [];
  const signatures: string[] = [];

  for (const line of raw.split("\n")) {
    if (!line.startsWith("data: ")) continue;
    const data = line.slice(6);
    if (data === "[DONE]") continue;
    try {
      const evt = JSON.parse(data);
      if (evt.type === "content_block_start" && evt.content_block?.type === "tool_use") {
        toolCalls.push({ name: evt.content_block.name, id: evt.content_block.id, input: "" });
      }
      if (evt.delta?.type === "thinking_delta") thinking.push(evt.delta.thinking);
      if (evt.delta?.type === "signature_delta") signatures.push(evt.delta.signature);
      if (evt.delta?.type === "text_delta") text.push(evt.delta.text);
      if (evt.delta?.type === "input_json_delta" && toolCalls.length) {
        toolCalls[toolCalls.length - 1].input += evt.delta.partial_json;
      }
    } catch {}
  }

  return {
    thinking: thinking.join(""),
    text: text.join(""),
    toolCalls: toolCalls.map((tc) => {
      try { return { ...tc, input: JSON.parse(tc.input) }; } catch { return tc; }
    }),
    signatures,
  };
}

function buildPair(req: any, resp: any, idx: number): ApiCallPair {
  const parsed = resp?.raw_stream ? parseStream(resp.raw_stream) : null;
  const thinking = resp?.thinking || parsed?.thinking || "";
  const text = resp?.text || resp?.text_output || parsed?.text || "";
  const toolCalls = resp?.tool_calls?.length
    ? resp.tool_calls
    : parsed?.toolCalls?.length ? parsed.toolCalls : [];
  const hasSig = resp?.signatures?.length > 0 || resp?.has_signature || (parsed?.signatures?.length || 0) > 0;

  return {
    idx,
    request: {
      model: req.model,
      endpoint: req.endpoint,
      thinking_config: req.body?.thinking,
      max_tokens: req.body?.max_tokens,
      messages_count: req.messages_count || req.body?.messages?.length,
      tools_count: req.tools_count || req.body?.tools?.length,
      system_count: req.body?.system?.length,
      effort: req.body?.output_config?.effort,
    },
    response: resp ? {
      model: resp.model,
      status: resp.status,
      stop_reason: resp.stop_reason,
      input_tokens: resp.input_tokens,
      output_tokens: resp.output_tokens,
      cache_read_tokens: resp.cache_read_tokens,
      cache_creation_tokens: resp.cache_creation_tokens,
      duration_ms: resp.duration_ms,
      stream_bytes: resp.raw_stream?.length || 0,
    } : null,
    thinking,
    text,
    toolCalls,
    hasSignature: hasSig,
  };
}

export function getRawApiPairs(telemetryHome: string, date: string): ApiCallPair[] {
  const entries = getRawApiEntries(telemetryHome, date);
  const requests = entries.filter((e: any) => e._type === "request");
  const responses = entries.filter((e: any) => e._type === "response" || e._type === "response_stream");

  return requests.map((req, i) => buildPair(req, responses[i], i));
}

export function getRawApiPairsForSession(telemetryHome: string, sessionId: string): ApiCallPair[] {
  const sessions = getSessionIndex(telemetryHome).filter((s) => s.session_id === sessionId);
  const summary = sessions[0];
  if (!summary?.first_timestamp) return [];

  const start = new Date(summary.first_timestamp).getTime() - 5000;
  const end = summary.last_timestamp ? new Date(summary.last_timestamp).getTime() + 5000 : Date.now();

  const startDate = new Date(start).toISOString().slice(0, 10);
  const endDate = new Date(end).toISOString().slice(0, 10);
  const rawDates = getRawApiDates(telemetryHome).filter((d) => d >= startDate && d <= endDate);

  const matched: ApiCallPair[] = [];
  for (const date of rawDates) {
    const entries = getRawApiEntries(telemetryHome, date);
    const requests = entries.filter((e: any) => e._type === "request");
    const responses = entries.filter((e: any) => e._type === "response" || e._type === "response_stream");

    for (let i = 0; i < requests.length; i++) {
      const req = requests[i] as any;
      if (!req._ts) continue;
      const reqTime = new Date(req._ts).getTime();
      if (reqTime < start || reqTime > end) continue;
      matched.push(buildPair(req, responses[i], i));
    }
  }

  return matched;
}
