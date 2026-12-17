import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { readSubmissionReceipt } from "@/lib/data/repository";
import { route, RequestError } from "@/lib/http";
import { getSession } from "@/lib/security/session";

export const dynamic = "force-dynamic";

export const GET = route(async req => {
  const key = req.headers.get("idempotency-key");
  if (!key || !/^[A-Za-z0-9_-]{16,128}$/.test(key)) throw new RequestError("The original message retry key is required.");
  const keyHash = createHash("sha256").update(`/api/admin/email/manual:${getSession(req)!.email}:${key}`).digest("hex");
  const receipt = await readSubmissionReceipt(keyHash);
  return NextResponse.json({ success: true, found: Boolean(receipt), ...(receipt ? { result: receipt.response, status: receipt.status } : {}) }, { headers: { "Cache-Control": "no-store" } });
}, true, { database: false });
