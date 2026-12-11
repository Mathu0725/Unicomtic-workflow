import { timingSafeEqual } from "node:crypto";
import { transaction } from "@/lib/data/repository";
import { applyWhatsAppWebhook, validWhatsAppSignature, validateWhatsAppWebhook, whatsappWebhookFingerprint } from "@/lib/whatsapp/webhook";
import { whatsAppState } from "@/lib/whatsapp/consent";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const MAX_BODY = 2 * 1024 * 1024;

function equal(a: string, b: string) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export async function GET(req: Request) {
  const url = new URL(req.url), token = process.env.WHATSAPP_VERIFY_TOKEN || "";
  const supplied = url.searchParams.get("hub.verify_token") || "", challenge = url.searchParams.get("hub.challenge");
  if (!token || url.searchParams.get("hub.mode") !== "subscribe" || challenge === null || !equal(token, supplied)) return new Response("Forbidden", { status: 403 });
  return new Response(challenge, { status: 200, headers: { "Content-Type": "text/plain" } });
}

export async function POST(req: Request) {
  const secret = process.env.WHATSAPP_APP_SECRET || "", accountId = process.env.WHATSAPP_MESSAGING_ACCOUNT_ID || "", senderId = process.env.WHATSAPP_PHONE_NUMBER_ID || "";
  if (!secret || !accountId || !senderId) return new Response("Not configured", { status: 503 });
  if (Number(req.headers.get("content-length")) > MAX_BODY || !req.body) return new Response("Invalid body", { status: 413 });
  const reader = req.body.getReader(), chunks: Uint8Array[] = [], deadline = Date.now() + 15000; let size = 0;
  try {
    while (true) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const part = await Promise.race([
        reader.read(),
        new Promise<never>((_, reject) => { timer = setTimeout(() => { void reader.cancel().catch(() => {}); reject(new Error("Webhook body timed out")); }, Math.max(1, deadline - Date.now())); }),
      ]).finally(() => clearTimeout(timer));
      if (part.done) break;
      size += part.value.byteLength;
      if (size > MAX_BODY) { await reader.cancel(); return new Response("Too large", { status: 413 }); }
      chunks.push(part.value);
    }
  } catch { return new Response("Invalid body", { status: 400 }); }
  finally { reader.releaseLock(); }
  const bytes = Buffer.concat(chunks);
  if (!validWhatsAppSignature(bytes, req.headers.get("x-hub-signature-256"), secret)) return new Response("Forbidden", { status: 403 });
  let payload: unknown;
  try { payload = JSON.parse(bytes.toString("utf8")); } catch { return new Response("Invalid JSON", { status: 400 }); }
  if (!validateWhatsAppWebhook(payload, accountId, senderId)) return new Response("Invalid account", { status: 400 });
  // Empty changes do not prove that the configured phone's messages field was delivered.
  const hasPhoneEvent = (payload as { entry: { changes: unknown[] }[] }).entry.some(entry => entry.changes.length > 0);
  try { await transaction(db => {
    applyWhatsAppWebhook(db, payload);
    if (hasPhoneEvent) whatsAppState(db).lastVerifiedWebhook = { fingerprint: whatsappWebhookFingerprint(secret, accountId, senderId), at: new Date().toISOString() };
  }, { maxConflictRetries: 8 }); }
  catch { return new Response("Temporarily unavailable", { status: 503 }); }
  return new Response("OK", { status: 200 });
}
