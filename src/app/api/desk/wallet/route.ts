import { NextResponse } from "next/server";
import { getDeskWallet } from "@/lib/desk/wallet";
export const dynamic = "force-dynamic";
export async function GET() {
  const w = await getDeskWallet();
  return NextResponse.json(w);
}
