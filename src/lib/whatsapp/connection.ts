import type { WhatsAppState } from "./types";
import { whatsappWebhookFingerprint } from "./webhook";

type Status = "connected" | "not_configured" | "needs_attention" | "not_verified" | "received";
export type WhatsAppConnection = {
  checkedAt: string;
  credentials: { key: string; label: string; configured: boolean }[];
  api: { status: Status; message: string };
  phone: { status: Status; message: string };
  webhook: { status: "not_configured" | "not_verified" | "received"; message: string; lastReceivedAt?: string };
};

export function addWebhookObservation(result: WhatsAppConnection, state: WhatsAppState | undefined): WhatsAppConnection {
  const record = state?.lastVerifiedWebhook;
  const secret = process.env.WHATSAPP_APP_SECRET || "", account = process.env.WHATSAPP_MESSAGING_ACCOUNT_ID || "", phone = process.env.WHATSAPP_PHONE_NUMBER_ID || "";
  if (result.webhook.status !== "not_configured" && secret && account && phone && record && record.fingerprint === whatsappWebhookFingerprint(secret, account, phone) && Number.isFinite(Date.parse(record.at))) {
    result.webhook = { status: "received", message: "A verified webhook was received. This past event does not guarantee ongoing delivery; send a test message to confirm.", lastReceivedAt: record.at };
  }
  return result;
}

/** Check Meta's account access without exposing credentials or assuming webhook delivery. */
export async function checkWhatsAppConnection(): Promise<WhatsAppConnection> {
  const config = [
    ["WHATSAPP_VERIFY_TOKEN", "Webhook verify token"],
    ["WHATSAPP_APP_SECRET", "Meta app secret"],
    ["WHATSAPP_MESSAGING_ACCOUNT_ID", "WhatsApp Business Account ID"],
    ["WHATSAPP_PHONE_NUMBER_ID", "Phone number ID"],
    ["WHATSAPP_ACCESS_TOKEN", "Meta access token"],
  ] as const;
  const credentials = config.map(([key, label]) => ({ key, label, configured: Boolean(process.env[key]?.trim()) }));
  const account = process.env.WHATSAPP_MESSAGING_ACCOUNT_ID || "";
  const phone = process.env.WHATSAPP_PHONE_NUMBER_ID || "";
  const token = process.env.WHATSAPP_ACCESS_TOKEN || "";
  const missingWebhook = credentials.filter(item => item.key !== "WHATSAPP_ACCESS_TOKEN" && !item.configured).map(item => item.label);
  const result: WhatsAppConnection = {
    checkedAt: new Date().toISOString(), credentials,
    api: { status: "not_configured", message: "Add the account ID and access token in the server environment." },
    phone: { status: "not_verified", message: "Check Meta API access to verify the phone number." },
    webhook: missingWebhook.length ? { status: "not_configured", message: `Missing: ${missingWebhook.join(", ")}. Add these on the server, then configure Meta webhook messages.` } : { status: "not_verified", message: "A successful API check does not verify webhook delivery. Subscribe to messages in Meta and send a test message." },
  };
  if (!account || !token) return result;
  if (!/^\d{1,32}$/.test(account)) {
    result.api = { status: "needs_attention", message: "The account ID must contain only digits." };
    return result;
  }
  let cursor = "";
  try {
    for (let page = 0; page < 3; page++) {
      const url = new URL(`https://graph.facebook.com/v27.0/${account}/phone_numbers`);
      url.searchParams.set("fields", "id");
      url.searchParams.set("limit", "100");
      if (cursor) url.searchParams.set("after", cursor);
      const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(8000) });
      if (!response.ok) {
        result.api = response.status === 429 || response.status >= 500
          ? { status: "not_verified", message: "Meta is temporarily unavailable or limiting requests. Try again later." }
          : { status: "needs_attention", message: "Meta could not authorize this account. Check the account ID, access token and WhatsApp permissions." };
        return result;
      }
      const payload: unknown = await response.json();
      if (!payload || typeof payload !== "object" || !Array.isArray((payload as any).data)) throw new Error("Invalid Meta response");
      result.api = { status: "connected", message: "Meta accepted the account and access token for this account check." };
      if (!phone) { result.phone = { status: "not_configured", message: "Add the phone number ID in the server environment." }; return result; }
      if (!/^\d{1,32}$/.test(phone)) { result.phone = { status: "needs_attention", message: "The phone number ID must contain only digits." }; return result; }
      if ((payload as any).data.some((item: unknown) => item && typeof item === "object" && (item as any).id === phone)) {
        result.phone = { status: "connected", message: "The phone number ID belongs to this WhatsApp Business Account." };
        return result;
      }
      const paging = (payload as any).paging;
      if (!paging?.next) { result.phone = { status: "needs_attention", message: "The phone number ID was not found in this account. Check the configured IDs and account access." }; return result; }
      const nextCursor = paging.cursors?.after;
      if (typeof nextCursor !== "string" || !/^[A-Za-z0-9._~%+\/=\-]{1,512}$/.test(nextCursor) || nextCursor === cursor) throw new Error("Invalid Meta cursor");
      cursor = nextCursor;
    }
    result.phone = { status: "not_verified", message: "The account has more phone numbers than this check can inspect. Verify the ID in Meta." };
  } catch {
    result.api = { status: "not_verified", message: "Could not complete the Meta check. Check the connection and try again." };
    result.phone = { status: "not_verified", message: "The phone number could not be verified." };
  }
  result.checkedAt = new Date().toISOString();
  return result;
}
