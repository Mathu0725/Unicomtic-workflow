import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { DatabaseStore } from "../data/store";
import { confirmRequestedConsent, revokeWhatsAppConsent, whatsAppState } from "./consent";
import { wakeWhatsAppConsentJobs } from "./automation";

export function validWhatsAppSignature(bytes: Buffer, signature: string | null, secret: string): boolean {
  if (!secret || !signature || !/^sha256=[0-9a-f]{64}$/i.test(signature)) return false;
  const expected = createHmac("sha256", secret).update(bytes).digest();
  const actual = Buffer.from(signature.slice(7), "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** Bind historic receipt evidence to the configured sender and app secret without storing the secret. */
export function whatsappWebhookFingerprint(secret: string, accountId: string, senderId: string): string {
  return createHmac("sha256", secret).update(JSON.stringify([accountId, senderId])).digest("hex");
}

function timestamp(value: unknown): string | undefined {
  const seconds = Number(value), ms = seconds * 1000;
  return Number.isFinite(ms) && ms > 0 && ms <= Date.now() + 300000 ? new Date(ms).toISOString() : undefined;
}
const record = (v: unknown): Record<string, any> | null => v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, any> : null;
const array = (v: unknown): any[] => Array.isArray(v) ? v : [];

/** Reject an unexpected account before saving any part of a batch. */
export function validateWhatsAppWebhook(payload: unknown, accountId: string, senderId: string): boolean {
  const root = record(payload);
  if (!root || root.object !== "whatsapp_business_account" || !accountId || !senderId || !Array.isArray(root.entry) || root.entry.length === 0) return false;
  return root.entry.every((item: unknown) => {
    const entry = record(item);
    if (!entry || entry.id !== accountId || !Array.isArray(entry.changes)) return false;
    return entry.changes.every((raw: unknown) => {
      const change = record(raw), value = record(change?.value), metadata = record(value?.metadata);
      // This endpoint currently persists the messages field only. Reject other
      // subscriptions rather than acknowledge and silently lose their events.
      return !!change && !!value && change.field === "messages" && metadata?.phone_number_id === senderId;
    });
  });
}

export function applyWhatsAppWebhook(db: DatabaseStore, payload: any, now = new Date()) {
  const state = whatsAppState(db), receivedAt = now.toISOString();
  for (const entry of array(payload.entry)) for (const change of array(entry.changes)) {
    const value = record(change?.value); if (!value) continue;
    for (const raw of array(value.messages)) {
      const msg = record(raw); if (!msg || typeof msg.id !== "string" || !msg.id || state.incoming.some(m => m.id === msg.id)) continue;
      const phone = typeof msg.from === "string" && /^\d{7,15}$/.test(msg.from) ? msg.from : undefined;
      const bsuid = typeof msg.from_user_id === "string" && /^[A-Z]{2}\.[A-Za-z0-9]{1,128}$/.test(msg.from_user_id) ? msg.from_user_id : undefined;
      if (!phone && !bsuid) continue;
      // Conflicting identities must stay unlinked; a phone change is not consent transfer.
      const byPhone = phone ? state.contacts.find(c => c.phone === phone) : undefined;
      const byBsuid = bsuid ? state.contacts.find(c => c.bsuid === bsuid) : undefined;
      const identityConflict = Boolean((byPhone?.bsuid && bsuid && byPhone.bsuid !== bsuid) || (byBsuid?.phone && phone && byBsuid.phone !== phone) || (byPhone && byBsuid && byPhone.id !== byBsuid.id));
      let contact = byBsuid || (!identityConflict ? byPhone : undefined);
      if (!contact) { contact = { id: randomUUID(), phone: identityConflict ? undefined : phone, bsuid }; state.contacts.push(contact); }
      if (bsuid && !contact.bsuid && (!byBsuid || byBsuid.id === contact.id)) contact.bsuid = bsuid;
      if (phone && !contact.phone && (!byPhone || byPhone.id === contact.id)) contact.phone = phone;
      const profile = array(value.contacts).map(record).find(c => c && ((phone && c.wa_id === phone) || (bsuid && c.user_id === bsuid)));
      const displayName = record(profile?.profile)?.name;
      if (typeof displayName === "string" && displayName.trim()) contact.displayName = displayName.trim().slice(0, 100);
      const verifiedAt = timestamp(msg.timestamp), at = verifiedAt || receivedAt;
      if (verifiedAt && (!contact.lastInboundAt || Date.parse(verifiedAt) > Date.parse(contact.lastInboundAt))) contact.lastInboundAt = verifiedAt;
      const rawText = msg.type === "text" ? msg.text?.body : msg.type === "image" ? msg.image?.caption : msg.type === "button" ? (msg.button?.payload || msg.button?.text) : msg.type === "interactive" ? (msg.interactive?.button_reply?.id || msg.interactive?.button_reply?.title || msg.interactive?.list_reply?.id) : undefined;
      const text = typeof rawText === "string" ? rawText.slice(0, 4096) : undefined;
      const replyTo = record(msg.context)?.id;
      const mediaId = msg.type === "image" && typeof msg.image?.id === "string" && /^\d{1,32}$/.test(msg.image.id) ? msg.image.id : undefined;
      state.incoming.push({ id: msg.id, contactId: contact.id, at, receivedAt, type: String(msg.type || "unknown").slice(0, 50), text, mediaId, replyToMessageId: typeof replyTo === "string" ? replyTo.slice(0, 256) : undefined });
      const command = text?.trim().toLowerCase().replace(/_/g, " ");
      if (command) {
        // A verified BSUID-only opt-out must block future sends too. A previously
        // linked phone is suppressed as well, including on identity conflicts.
        const blockedPhone = contact.phone || phone || "";
        if (["stop", "unsubscribe", "நிறுத்து"].includes(command)) {
          revokeWhatsAppConsent(state, blockedPhone, ["updates", "marketing"], receivedAt, "whatsapp", bsuid);
          if (phone && phone !== blockedPhone) revokeWhatsAppConsent(state, phone, ["updates", "marketing"], receivedAt, "whatsapp", bsuid);
        } else if (["stop promotions", "stop marketing"].includes(command)) {
          revokeWhatsAppConsent(state, blockedPhone, ["marketing"], receivedAt, "whatsapp", bsuid);
          if (phone && phone !== blockedPhone) revokeWhatsAppConsent(state, phone, ["marketing"], receivedAt, "whatsapp", bsuid);
        } else if (command === "stop updates") {
          revokeWhatsAppConsent(state, blockedPhone, ["updates"], receivedAt, "whatsapp", bsuid);
          if (phone && phone !== blockedPhone) revokeWhatsAppConsent(state, phone, ["updates"], receivedAt, "whatsapp", bsuid);
        }
        // Never confirm consent using a phone inferred from a BSUID-only event.
        else if (command === "start" && verifiedAt && !identityConflict && phone && contact.phone === phone) { confirmRequestedConsent(state, phone, verifiedAt, bsuid); wakeWhatsAppConsentJobs(state, phone, now.getTime()); }
      }
    }
    for (const raw of array(value.statuses)) {
      const status = record(raw); if (!status || typeof status.id !== "string" || typeof status.status !== "string") continue;
      const at = timestamp(status.timestamp) || receivedAt, key = `${status.id}:${status.status}:${String(status.timestamp ?? "")}`;
      if (!state.statuses.some(s => s.key === key)) state.statuses.push({ key, messageId: status.id, status: status.status.slice(0, 50), at });
    }
  }
}
