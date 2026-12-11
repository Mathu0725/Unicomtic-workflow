import { NextResponse } from "next/server";
import { route } from "@/lib/http";
import { getSession } from "@/lib/security/session";
import { findWhatsAppSend, sendWhatsAppMessage } from "@/lib/whatsapp/send";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const GET = route(async req => NextResponse.json({ success: true, ...await findWhatsAppSend(req.nextUrl.searchParams.get("requestId") || "", getSession(req)!.email) }), true, { database: false });
export const POST = route(async req => NextResponse.json({ success: true, ...await sendWhatsAppMessage(await req.json(), getSession(req)!.email) }), true, { database: false, bodyLimit: 16384 });
