import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { getTranscript } from "@/lib/telemetry";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const id = request.nextUrl.searchParams.get("id");
  if (!id) {
    return NextResponse.json({ error: "missing id" }, { status: 400 });
  }

  const entries = getTranscript(id);

  // Build a conversation thread from transcript entries
  const messages: {
    type: string;
    timestamp?: string;
    role?: string;
    content_preview?: string;
    tool_name?: string;
    tool_input?: unknown;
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
  }[] = [];

  for (const entry of entries) {
    if (entry.type === "user" && entry.message) {
      const content = entry.message.content;
      let preview = "";
      if (typeof content === "string") {
        // Strip XML tags for cleaner display
        preview = content.replace(/<[^>]+>/g, "").trim().slice(0, 200);
      } else if (Array.isArray(content)) {
        const textParts = content.filter((c) => c.type === "text");
        preview = textParts.map((c) => c.text || "").join(" ").slice(0, 200);
      }
      messages.push({
        type: "user",
        timestamp: entry.timestamp,
        role: "user",
        content_preview: preview,
      });
    } else if (entry.type === "assistant" && entry.message) {
      const content = entry.message.content;
      let thinking = "";
      let text = "";
      const contentBlocks: { type: string; text?: string; name?: string; input?: unknown }[] = [];

      if (Array.isArray(content)) {
        for (const block of content) {
          if (block.type === "thinking" && block.text) {
            thinking += block.text;
            contentBlocks.push({ type: "thinking", text: block.text });
          } else if (block.type === "text" && block.text) {
            text += block.text;
            contentBlocks.push({ type: "text", text: block.text });
          } else if (block.type === "tool_use") {
            contentBlocks.push({
              type: "tool_use",
              name: block.name,
              input: block.input,
            });
          }
        }
      }

      messages.push({
        type: "assistant",
        timestamp: entry.timestamp,
        role: "assistant",
        thinking: thinking || undefined,
        text: text || undefined,
        usage: entry.message.usage,
        stop_reason: entry.message.stop_reason || undefined,
        model: entry.message.model || undefined,
        content_blocks: contentBlocks.length ? contentBlocks : undefined,
      });
    }
  }

  return NextResponse.json({ session_id: id, messages, total: messages.length });
}
