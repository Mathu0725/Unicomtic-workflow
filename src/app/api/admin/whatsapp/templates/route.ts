import { NextResponse } from "next/server";
import { route } from "@/lib/http";
import { listMetaTemplates } from "@/lib/whatsapp/templates";
import { submitTemplate } from "@/lib/whatsapp/template-submit";
import { getSession } from "@/lib/security/session";

export const dynamic = "force-dynamic";
export const GET = route(async () => NextResponse.json({ success: true, ...await listMetaTemplates() }), true, { database: false });
export const POST = route(async req => NextResponse.json({ success: true, ...await submitTemplate(await req.json(), getSession(req)!.email) }), true, { database: false, bodyLimit: 16384 });
