import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { getRawApiPairsForSession } from "@/lib/telemetry";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const id = request.nextUrl.searchParams.get("id");
  if (!id) {
    return NextResponse.json({ error: "missing id" }, { status: 400 });
  }

  const pairs = getRawApiPairsForSession(id);
  return NextResponse.json({ session_id: id, total: pairs.length, pairs });
}
