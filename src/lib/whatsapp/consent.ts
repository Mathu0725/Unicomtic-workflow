import { randomUUID } from "node:crypto";
import type { DatabaseStore } from "../data/store";
import { normalizeSmsPhone } from "../sms/phone";
import type { WhatsAppConsentScope, WhatsAppState } from "./types";

// Consent stays pending until a message from the WhatsApp account confirms it.
// A submitted phone number alone is not proof that its owner made the request.
export const WHATSAPP_CONSENT_VERSION = "registration-v1";
export function whatsAppState(db: DatabaseStore): WhatsAppState {
  return db.whatsapp ||= { contacts: [], consentEvents: [], incoming: [], statuses: [] };
}

export function requestWhatsAppConsent(db: DatabaseStore, input: {
  phone: string; studentId: string; submissionId: string;
  updates: boolean; marketing: boolean;
}, now = new Date()) {
  const phone = normalizeSmsPhone(input.phone);
  if (!phone || (!input.updates && !input.marketing)) return;
  const state = whatsAppState(db);
  for (const scope of ["updates", "marketing"] as const) {
    if (!input[scope]) continue;
    if (state.consentEvents.some(e => e.submissionId === input.submissionId && e.scope === scope && e.action === "requested")) continue;
    state.consentEvents.push({ id: randomUUID(), phone, studentId: input.studentId, submissionId: input.submissionId, scope, action: "requested", at: now.toISOString(), source: "registration", textVersion: WHATSAPP_CONSENT_VERSION });
  }
}

export function hasWhatsAppConsent(state: WhatsAppState, phone: string, scope: WhatsAppConsentScope, bsuid?: string): boolean {
  const event = [...state.consentEvents].reverse().find(e => e.phone === phone && e.scope === scope && e.action !== "requested");
  const identityBlock = bsuid ? [...state.consentEvents].reverse().find(e => e.bsuid === bsuid && e.scope === scope && e.action !== "requested") : undefined;
  return event?.action === "confirmed" && identityBlock?.action !== "revoked";
}

/** A verified incoming START confirms only requests made after the last revocation. */
export function confirmRequestedConsent(state: WhatsAppState, phone: string, at: string, bsuid?: string) {
  for (const scope of ["updates", "marketing"] as const) {
    const events = state.consentEvents.filter(e => e.phone === phone && e.scope === scope);
    const latest = events.at(-1);
    if (latest?.action !== "requested" || Date.parse(latest.at) > Date.parse(at)) continue;
    state.consentEvents.push({ id: randomUUID(), phone, bsuid, studentId: latest.studentId, submissionId: latest.submissionId, scope, action: "confirmed", at, source: "whatsapp_start", textVersion: latest.textVersion });
  }
}

export function revokeWhatsAppConsent(state: WhatsAppState, phone: string, scopes: WhatsAppConsentScope[], at: string, source = "whatsapp", bsuid?: string) {
  for (const scope of scopes) state.consentEvents.push({ id: randomUUID(), phone, bsuid, scope, action: "revoked", at, source });
}
