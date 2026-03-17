import { NextResponse } from "next/server";
import { getSessionIndex, getDates, getRawApiDates, getTranscriptSize } from "@/lib/telemetry";

export const dynamic = "force-dynamic";

export async function GET() {
  const sessions = getSessionIndex();
  const dates = getDates();
  const rawDates = getRawApiDates();

  let totalOutput = 0,
    totalInput = 0,
    totalCacheRead = 0;

  const enrichedSessions = sessions.map((s) => {
    totalOutput += s.total_output_tokens || 0;
    totalInput += s.total_input_tokens || 0;
    totalCacheRead += s.total_cache_read_tokens || 0;
    return {
      ...s,
      transcript_size: getTranscriptSize(s.session_id),
    };
  });

  return NextResponse.json({
    sessions: enrichedSessions,
    dates,
    rawDates,
    totals: {
      sessions: enrichedSessions.length,
      totalOutput,
      totalInput,
      totalCacheRead,
    },
  });
}
