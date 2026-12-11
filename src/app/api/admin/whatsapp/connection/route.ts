import { NextResponse } from "next/server";
import { route } from "@/lib/http";
import { addWebhookObservation, checkWhatsAppConnection } from "@/lib/whatsapp/connection";
import { getDb } from "@/lib/data/store";

export const dynamic = "force-dynamic";
export const GET = route(async () => NextResponse.json({ success: true, ...addWebhookObservation(await checkWhatsAppConnection(), getDb().whatsapp) }), true);
