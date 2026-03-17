import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { getSessionIndex, getSessionEvents, getTranscriptSize } from "@/lib/telemetry";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const id = request.nextUrl.searchParams.get("id");
  if (!id) {
    return NextResponse.json({ error: "missing id" }, { status: 400 });
  }

  const sessions = getSessionIndex().filter((s) => s.session_id === id);
  const summary = sessions[sessions.length - 1] || null;
  const hookEvents = getSessionEvents(id);
  const transcriptSize = getTranscriptSize(id);

  return NextResponse.json({ summary, hookEvents, transcriptSize });
}
