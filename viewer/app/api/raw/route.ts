import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { getRawApiDates, getRawApiPairs } from "@/lib/telemetry";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const date = request.nextUrl.searchParams.get("date");

  // If no date, return available dates
  if (!date) {
    return NextResponse.json({ dates: getRawApiDates() });
  }

  const pairs = getRawApiPairs(date);
  return NextResponse.json({ date, total: pairs.length, pairs });
}
