import { NextResponse } from "next/server";
import { route } from "@/lib/http";
import { getDb } from "@/lib/data/store";
import { formForShortCode } from "@/lib/forms/short-link";

export const dynamic = "force-dynamic";
export const GET = route(async (_req, { params }: { params: { code: string } }) => {
  const form = formForShortCode(getDb().customForms, params.code);
  if (!form) return new NextResponse("Form link not found.", { status: 404, headers: { "Cache-Control": "no-store" } });
  // A relative Location prevents a request Host header from becoming a redirect target.
  return new NextResponse(null, { status: 307, headers: { Location: `/form/${encodeURIComponent(form.slug)}`, "Cache-Control": "no-store" } });
});
