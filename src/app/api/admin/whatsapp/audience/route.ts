import { NextResponse } from "next/server";
import { z } from "zod";
import { route } from "@/lib/http";
import { getDb } from "@/lib/data/store";
import { previewAudience } from "@/lib/whatsapp/audience";
import { whatsAppAudienceFilters } from "@/lib/whatsapp/audience-schema";

export const dynamic = "force-dynamic";
export const GET = route(async req => {
  const params = Object.fromEntries(req.nextUrl.searchParams);
  const page = z.coerce.number().int().min(1).max(1000000).default(1).parse(params.page);
  return NextResponse.json({ success: true, ...previewAudience(getDb(), whatsAppAudienceFilters.parse(params), page) });
}, true);
