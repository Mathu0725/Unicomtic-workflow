import { NextResponse } from "next/server";
import { z } from "zod";
import { route } from "@/lib/http";
import { getDb } from "@/lib/data/store";
import { previewAudience } from "@/lib/whatsapp/audience";

export const dynamic = "force-dynamic";
const filters = z.object({ scope: z.enum(["updates", "marketing"]).default("updates"), intake: z.string().max(128).default(""), district: z.string().max(100).default(""), registrationStatus: z.enum(["", "registered", "invited", "applied", "cancelled"]).default(""), applicationStatus: z.enum(["", "none", "invited", "started", "submitted", "under_review", "approved", "rejected", "withdrawn"]).default(""), workshop: z.string().max(128).default(""), bookingStatus: z.enum(["", "booked", "unbooked"]).default(""), attendance: z.enum(["", "attended", "absent", "late", "excused"]).default("") });
export const GET = route(async req => {
  const params = Object.fromEntries(req.nextUrl.searchParams);
  const page = z.coerce.number().int().min(1).max(1000000).default(1).parse(params.page);
  return NextResponse.json({ success: true, ...previewAudience(getDb(), filters.parse(params), page) });
}, true);
