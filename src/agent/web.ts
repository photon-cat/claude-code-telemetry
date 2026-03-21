/**
 * Local web server — serves the viewer UI and API routes.
 * Replaces the Next.js viewer with a single Bun.serve() handler.
 */

import { join } from "path";
import type { SessionSummary, TranscriptEntry, ContentBlock } from "../shared/types";
import {
  getSessionIndex,
  getSessionEvents,
  getTranscript,
  getTranscriptSize,
  getDates,
  getRawApiDates,
  getRawApiPairs,
  getRawApiPairsForSession,
} from "./indexer";
import { processHookDirect } from "./hooks";
import { AGENT_HTML } from "../generated/ui-assets";

export function startWebServer(telemetryHome: string, port: number) {
  const server = Bun.serve({
    port,
    hostname: "localhost",
    async fetch(req) {
      const url = new URL(req.url);

      // Internal hook endpoint (from cct-agent hook subprocess)
      if (url.pathname === "/internal/hook" && req.method === "POST") {
        try {
          const data = await req.json();
          await processHookDirect(telemetryHome, data);
          return Response.json({ ok: true });
        } catch (e: any) {
          return Response.json({ error: e.message }, { status: 500 });
        }
      }

      // API routes
      const apiResp = handleApi(url, telemetryHome);
      if (apiResp) return apiResp;

      // Serve UI
      return new Response(AGENT_HTML, { headers: { "Content-Type": "text/html" } });
    },
  });

  return server;
}

function handleApi(url: URL, th: string): Response | null {
  const path = url.pathname;

  if (path === "/api/overview") {
    const sessions = getSessionIndex(th);
    let totalOutput = 0, totalInput = 0, totalCacheRead = 0;
    for (const s of sessions) {
      totalOutput += s.total_output_tokens || 0;
      totalInput += s.total_input_tokens || 0;
      totalCacheRead += s.total_cache_read_tokens || 0;
    }

    // Enrich with transcript size
    const enriched = sessions.map((s) => ({
      ...s,
      transcript_size: getTranscriptSize(th, s.session_id),
    }));

    return Response.json({
      sessions: enriched,
      dates: getDates(th),
      rawDates: getRawApiDates(th),
      totals: { sessions: sessions.length, totalOutput, totalInput, totalCacheRead },
    });
  }

  if (path === "/api/session") {
    const id = url.searchParams.get("id");
    if (!id) return Response.json({ error: "missing id" }, { status: 400 });

    const sessions = getSessionIndex(th);
    const summary = sessions.find((s) => s.session_id === id) || null;
    const hookEvents = getSessionEvents(th, id);
    const transcriptSize = getTranscriptSize(th, id);

    return Response.json({ summary, hookEvents, transcriptSize });
  }

  if (path === "/api/transcript") {
    const id = url.searchParams.get("id");
    if (!id) return Response.json({ error: "missing id" }, { status: 400 });

    const entries = getTranscript(th, id);
    const messages = buildMessageThread(entries);

    return Response.json({ session_id: id, messages, total: messages.length });
  }

  if (path === "/api/session-raw") {
    const id = url.searchParams.get("id");
    if (!id) return Response.json({ error: "missing id" }, { status: 400 });

    const pairs = getRawApiPairsForSession(th, id);
    return Response.json({ session_id: id, total: pairs.length, pairs });
  }

  if (path === "/api/raw") {
    const date = url.searchParams.get("date");
    if (!date) {
      return Response.json({ dates: getRawApiDates(th) });
    }
    const pairs = getRawApiPairs(th, date);
    return Response.json({ date, total: pairs.length, pairs });
  }

  return null;
}

interface MessageView {
  type: string;
  timestamp?: string;
  role?: string;
  content_preview?: string;
  thinking?: string;
  text?: string;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    cache_read_input_tokens?: number;
    cache_creation_input_tokens?: number;
  };
  stop_reason?: string;
  model?: string;
  content_blocks?: { type: string; text?: string; name?: string; input?: unknown }[];
}

function buildMessageThread(entries: TranscriptEntry[]): MessageView[] {
  const messages: MessageView[] = [];

  for (const entry of entries) {
    if (entry.type === "user") {
      const content = entry.message?.content;
      let preview = "";
      if (typeof content === "string") {
        preview = content.slice(0, 500);
      } else if (Array.isArray(content)) {
        const textBlock = content.find((b) => b.type === "text");
        preview = textBlock?.text?.slice(0, 500) || "";
      }

      messages.push({
        type: "user",
        timestamp: entry.timestamp,
        role: "user",
        content_preview: preview,
      });
    }

    if (entry.type === "assistant") {
      const content = entry.message?.content;
      let thinking = "";
      let text = "";
      const blocks: { type: string; text?: string; name?: string; input?: unknown }[] = [];

      if (Array.isArray(content)) {
        for (const block of content as ContentBlock[]) {
          if (block.type === "thinking" && block.text) {
            thinking += block.text;
            blocks.push({ type: "thinking", text: block.text });
          }
          if (block.type === "text" && block.text) {
            text += block.text;
            blocks.push({ type: "text", text: block.text });
          }
          if (block.type === "tool_use") {
            blocks.push({ type: "tool_use", name: block.name, input: block.input });
          }
        }
      }

      messages.push({
        type: "assistant",
        timestamp: entry.timestamp,
        role: "assistant",
        thinking: thinking || undefined,
        text: text || undefined,
        usage: entry.message?.usage,
        stop_reason: entry.message?.stop_reason,
        model: entry.message?.model,
        content_blocks: blocks.length ? blocks : undefined,
      });
    }
  }

  return messages;
}
