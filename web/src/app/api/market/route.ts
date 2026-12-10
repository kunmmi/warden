import { NextResponse } from "next/server";
import { fetchMarket } from "@/lib/market";

// Depends on the owner's settings (custom tokens, liquidity floor) — never statically cached.
export const dynamic = "force-dynamic";

export async function GET() {
  const data = await fetchMarket();
  return NextResponse.json(data, { headers: { "Cache-Control": "no-store" } });
}
