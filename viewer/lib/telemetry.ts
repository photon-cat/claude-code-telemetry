import { readFileSync, readdirSync, existsSync } from "fs";
import { join } from "path";
import { homedir } from "os";
import type { SessionSummary, HookEvent, ApiCallPair, TranscriptEntry } from "./types";

const TELEMETRY_HOME =
  process.env.CLAUDE_TELEMETRY_HOME || join(homedir(), ".claude-telemetry");

function loadJsonl<T = unknown>(path: string): T[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line) as T;
      } catch {
        return null;
      }
    })
    .filter((x): x is T => x !== null);
}

export function getActiveSessions(): Set<string> {
  const activeDir = join(TELEMETRY_HOME, "active");
  if (!existsSync(activeDir)) return new Set();
  return new Set(
    readdirSync(activeDir)
      .filter((f) => f.endsWith(".json"))
      .map((f) => f.replace(".json", ""))
  );
}

export function getSessionIndex(): (SessionSummary & { _state?: string })[] {
  const all = loadJsonl<SessionSummary & { _state?: string }>(
    join(TELEMETRY_HOME, "sessions.jsonl")
  );
  // Deduplicate — keep latest per session_id
  const map = new Map<string, SessionSummary & { _state?: string }>();
  for (const s of all) map.set(s.session_id, s);

  // Mark active sessions
  const active = getActiveSessions();
  for (const [id, s] of map) {
    if (active.has(id)) {
      s._state = "active";
    } else if (!s._state) {
      s._state = "completed";
    }
  }

  return [...map.values()].sort((a, b) =>
    (b.first_timestamp || "").localeCompare(a.first_timestamp || "")
  );
}

export function getDates(): string[] {
  const logDir = join(TELEMETRY_HOME, "logs");
  if (!existsSync(logDir)) return [];
  return readdirSync(logDir)
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
    .sort()
    .reverse();
}

export function getRawApiDates(): string[] {
  const dir = join(TELEMETRY_HOME, "logs", "raw-api");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
    .sort()
    .reverse();
}

export function getHookEvents(date: string): HookEvent[] {
  return loadJsonl<HookEvent>(
    join(TELEMETRY_HOME, "logs", date, "all.jsonl")
  );
}

export function getSessionEvents(sessionId: string): HookEvent[] {
  return loadJsonl<HookEvent>(
    join(TELEMETRY_HOME, "logs", "sessions", `${sessionId}.jsonl`)
  );
}

function findTranscriptPath(sessionId: string): string | null {
  // Check session index for transcript_path
  const sessions = getSessionIndex().filter((s) => s.session_id === sessionId);
  const summary = sessions[0];
  if (summary?.transcript_path && existsSync(summary.transcript_path)) {
    return summary.transcript_path;
  }

  // Search ~/.claude/projects/ directly
  const projectsDir = join(homedir(), ".claude", "projects");
  if (!existsSync(projectsDir)) return null;
  for (const project of readdirSync(projectsDir)) {
    const path = join(projectsDir, project, `${sessionId}.jsonl`);
    if (existsSync(path)) return path;
  }
  return null;
}

export function getTranscript(sessionId: string): TranscriptEntry[] {
  const path = findTranscriptPath(sessionId);
  if (!path) return [];
  return loadJsonl<TranscriptEntry>(path);
}

export function getTranscriptSize(sessionId: string): number {
  const path = findTranscriptPath(sessionId);
  if (!path) return 0;
  const { statSync } = require("fs");
  return statSync(path).size;
}

export function getRawApiEntries(date: string): Record<string, unknown>[] {
  return loadJsonl(
    join(TELEMETRY_HOME, "logs", "raw-api", date, "all.jsonl")
  );
}

function parseStream(raw: string): {
  thinking: string;
  text: string;
  toolCalls: { name: string; id: string; input: unknown }[];
  signatures: string[];
} {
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
      if (
        evt.type === "content_block_start" &&
        evt.content_block?.type === "tool_use"
      ) {
        toolCalls.push({
          name: evt.content_block.name,
          id: evt.content_block.id,
          input: "",
        });
      }
      if (evt.delta?.type === "thinking_delta") thinking.push(evt.delta.thinking);
      if (evt.delta?.type === "signature_delta") signatures.push(evt.delta.signature);
      if (evt.delta?.type === "text_delta") text.push(evt.delta.text);
      if (evt.delta?.type === "input_json_delta" && toolCalls.length) {
        toolCalls[toolCalls.length - 1].input += evt.delta.partial_json;
      }
    } catch {
      // skip malformed lines
    }
  }

  return {
    thinking: thinking.join(""),
    text: text.join(""),
    toolCalls: toolCalls.map((tc) => {
      try {
        return { ...tc, input: JSON.parse(tc.input) };
      } catch {
        return tc;
      }
    }),
    signatures,
  };
}

export function getRawApiPairsForSession(sessionId: string): ApiCallPair[] {
  const sessions = getSessionIndex().filter((s) => s.session_id === sessionId);
  const summary = sessions[0];
  if (!summary?.first_timestamp) return [];

  const start = new Date(summary.first_timestamp).getTime() - 5000;
  const end = summary.last_timestamp
    ? new Date(summary.last_timestamp).getTime() + 5000
    : Date.now();

  // Figure out which dates overlap the session window
  const startDate = new Date(start).toISOString().slice(0, 10);
  const endDate = new Date(end).toISOString().slice(0, 10);
  const rawDates = getRawApiDates().filter((d) => d >= startDate && d <= endDate);

  const matched: ApiCallPair[] = [];

  for (const date of rawDates) {
    const entries = getRawApiEntries(date);
    const requests = entries.filter((e: any) => e._type === "request");
    const responses = entries.filter(
      (e: any) => e._type === "response" || e._type === "response_stream"
    );

    for (let i = 0; i < requests.length; i++) {
      const req = requests[i] as any;
      if (!req._ts) continue;
      const reqTime = new Date(req._ts).getTime();
      if (reqTime < start || reqTime > end) continue;

      const resp = responses[i] as any;
      const parsed = resp?.raw_stream ? parseStreamExport(resp.raw_stream) : null;
      const thinking = resp?.thinking || parsed?.thinking || "";
      const text = resp?.text || resp?.text_output || parsed?.text || "";
      const toolCalls = resp?.tool_calls?.length
        ? resp.tool_calls
        : parsed?.toolCalls?.length
          ? parsed.toolCalls
          : [];

      matched.push({
        idx: i,
        request: {
          model: req.model,
          endpoint: req.endpoint,
          messages_count: req.messages_count || req.body?.messages?.length,
          tools_count: req.tools_count || req.body?.tools?.length,
        },
        response: resp
          ? {
              model: resp.model,
              status: resp.status,
              stop_reason: resp.stop_reason,
              input_tokens: resp.input_tokens,
              output_tokens: resp.output_tokens,
              cache_read_tokens: resp.cache_read_tokens,
              cache_creation_tokens: resp.cache_creation_tokens,
              duration_ms: resp.duration_ms,
            }
          : null,
        thinking,
        text,
        toolCalls,
        hasSignature: false,
      });
    }
  }

  return matched;
}

// Exported version for session linking
function parseStreamExport(raw: string) {
  const thinking: string[] = [];
  const text: string[] = [];
  const toolCalls: { name: string; id: string; input: string }[] = [];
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
  };
}

export function getRawApiPairs(date: string): ApiCallPair[] {
  const entries = getRawApiEntries(date);
  const requests = entries.filter((e: any) => e._type === "request");
  const responses = entries.filter(
    (e: any) => e._type === "response" || e._type === "response_stream"
  );

  const pairs: ApiCallPair[] = [];

  for (let i = 0; i < requests.length; i++) {
    const req = requests[i] as any;
    const resp = responses[i] as any;

    const parsed = resp?.raw_stream ? parseStream(resp.raw_stream) : null;
    const thinking = resp?.thinking || parsed?.thinking || "";
    const text = resp?.text || resp?.text_output || parsed?.text || "";
    const toolCalls = resp?.tool_calls?.length
      ? resp.tool_calls
      : parsed?.toolCalls?.length
        ? parsed.toolCalls
        : [];
    const hasSig =
      resp?.signatures?.length > 0 ||
      resp?.has_signature ||
      (parsed?.signatures?.length || 0) > 0;

    pairs.push({
      idx: i,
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
      response: resp
        ? {
            model: resp.model,
            status: resp.status,
            stop_reason: resp.stop_reason,
            input_tokens: resp.input_tokens,
            output_tokens: resp.output_tokens,
            cache_read_tokens: resp.cache_read_tokens,
            cache_creation_tokens: resp.cache_creation_tokens,
            duration_ms: resp.duration_ms,
            stream_bytes: resp.raw_stream?.length || 0,
          }
        : null,
      thinking,
      text,
      toolCalls,
      hasSignature: hasSig,
    });
  }

  return pairs;
}
