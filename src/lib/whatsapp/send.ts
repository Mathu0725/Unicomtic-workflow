import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { transaction, readDatabase } from "../data/repository";
import { AppError } from "../errors/app-error";
import { normalizeSmsPhone } from "../sms/phone";
import { whatsAppState } from "./consent";
import { listMetaTemplates, type MetaTemplate } from "./templates";
import { dynamicUrlButtons, validWebsiteButton } from "./template-buttons";
import type { WhatsAppConsentScope, WhatsAppState } from "./types";

const uuid = z.string().uuid();
const requestSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("reply"), requestId: uuid, contactId: uuid, text: z.string().trim().min(1).max(4096) }),
  z.object({ kind: z.literal("reply_image"), requestId: uuid, contactId: uuid, mediaId: z.string().regex(/^\d{1,32}$/), text: z.string().trim().max(1024) }),
  z.object({ kind: z.literal("template_test"), requestId: uuid, phone: z.string().min(1).max(32), templateId: z.string().regex(/^\d{1,32}$/), parameters: z.array(z.string().trim().min(1).max(256)).max(10), urlParameters: z.array(z.string().trim().min(1).max(256)).max(10).default([]), mediaId: z.string().regex(/^\d{1,32}$/).optional(), consentAttested: z.literal(true) }),
]);
type RequestInput = z.infer<typeof requestSchema>;

function optedOut(state: WhatsAppState, phone: string, bsuid: string | undefined, scope: WhatsAppConsentScope) {
  const relevant = state.consentEvents.filter(event => event.scope === scope && event.action !== "requested");
  const phoneEvent = relevant.findLast(event => event.phone === phone);
  const identityEvent = bsuid ? relevant.findLast(event => event.bsuid === bsuid) : undefined;
  return phoneEvent?.action === "revoked" || identityEvent?.action === "revoked";
}

export function templatePayload(template: MetaTemplate, parameters: string[], mediaId?: string, urlParameters: string[] = []) {
  if (template.status !== "APPROVED" || !["UTILITY", "MARKETING"].includes(template.category)) throw new AppError("WHATSAPP_TEMPLATE_UNAVAILABLE", "Select an approved utility or marketing template.", 400);
  if (!/^[a-z0-9_]{1,128}$/.test(template.name) || !/^[a-z]{2,3}(?:_[A-Z]{2})?$/.test(template.language)) throw new AppError("WHATSAPP_TEMPLATE_UNSUPPORTED", "This template cannot be used for a test yet.", 400);
  const bodies = template.components.filter(component => component.type.toUpperCase() === "BODY");
  if (bodies.length !== 1 || template.components.some(component => {
    const type = component.type.toUpperCase();
    if (type === "HEADER") return component.format === "IMAGE" ? !mediaId || !/^\d{1,32}$/.test(mediaId) : component.format !== "TEXT" || /[{}]/.test(component.text || "");
    if (type === "BUTTONS") return (component.buttons || []).some(button => !["QUICK_REPLY", "PHONE_NUMBER"].includes(button.type) && !(button.type === "URL" && !!button.url && validWebsiteButton(button.url)));
    return !["BODY", "FOOTER"].includes(type);
  })) throw new AppError("WHATSAPP_TEMPLATE_UNSUPPORTED", "Use a supported template and add an image when required.", 400);
  const dynamicButtons = dynamicUrlButtons(template);
  if (dynamicButtons.length !== urlParameters.length || urlParameters.some(value => typeof value !== "string" || !value.trim() || value.length > 256)) throw new AppError("WHATSAPP_TEMPLATE_PARAMETERS", "Supply a value for each dynamic website button.", 400);
  const body = bodies[0].text || "";
  const matches = [...body.matchAll(/\{\{(\d+)\}\}/g)].map(match => Number(match[1]));
  const unique = [...new Set(matches)].sort((a, b) => a - b);
  if (body.replace(/\{\{\d+\}\}/g, "").match(/[{}]/) || unique.some((number, index) => number !== index + 1) || unique.length !== parameters.length) throw new AppError("WHATSAPP_TEMPLATE_PARAMETERS", "Supply one value for each numbered template variable.", 400);
  const text = body.replace(/\{\{(\d+)\}\}/g, (_, number) => parameters[Number(number) - 1]);
  const components: object[] = [];
  if (template.components.some(item => item.type.toUpperCase() === "HEADER" && item.format === "IMAGE")) components.push({ type: "header", parameters: [{ type: "image", image: { id: mediaId } }] });
  if (parameters.length) components.push({ type: "body", parameters: parameters.map(value => ({ type: "text", text: value })) });
  for (const [index, button] of dynamicButtons.entries()) components.push({ type: "button", sub_type: "url", index: String(button.index), parameters: [{ type: "text", text: encodeURIComponent(urlParameters[index]) }] });
  return { text, template: { name: template.name, language: { code: template.language }, ...(components.length ? { components } : {}) }, scope: template.category === "MARKETING" ? "marketing" as const : "updates" as const };
}

export async function findWhatsAppSend(requestId: string, actor: string) {
  if (!uuid.safeParse(requestId).success) throw new AppError("WHATSAPP_INVALID_REQUEST", "Invalid request reference.", 400);
  const entry = whatsAppState(await readDatabase()).outgoing?.find(item => item.requestId === requestId && item.actor === actor);
  if (!entry) throw new AppError("WHATSAPP_REQUEST_NOT_FOUND", "No saved send was found for this request.", 404);
  return { requestId: entry.requestId, status: entry.status, providerId: entry.providerId };
}

export async function sendWhatsAppMessage(raw: unknown, actor: string) {
  const parsed = requestSchema.safeParse(raw);
  if (!parsed.success) throw new AppError("WHATSAPP_INVALID_REQUEST", "Check the message, phone number and consent selection.", 400);
  const input: RequestInput = parsed.data;
  const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID || "", token = process.env.WHATSAPP_ACCESS_TOKEN || "";
  if (!/^\d{1,32}$/.test(phoneId) || !token) throw new AppError("WHATSAPP_CONFIG_INVALID", "Configure the WhatsApp phone number ID and access token first.", 503);
  const hash = createHash("sha256").update(JSON.stringify(input)).digest("hex");
  // A repeated request must never call Meta again, even after an ambiguous result.
  const existing = whatsAppState(await readDatabase()).outgoing?.find(item => item.requestId === input.requestId);
  if (existing) {
    if (existing.requestHash !== hash || existing.actor !== actor) throw new AppError("WHATSAPP_REQUEST_CONFLICT", "This send reference belongs to another request.", 409);
    return { requestId: existing.requestId, status: existing.status, providerId: existing.providerId };
  }
  let template: ReturnType<typeof templatePayload> | undefined;
  if (input.kind === "template_test") {
    const list = await listMetaTemplates(), chosen = list.templates.find(item => item.id === input.templateId);
    if (!chosen) throw new AppError("WHATSAPP_TEMPLATE_UNAVAILABLE", "The template is not available from Meta. Refresh the template list.", 400);
    template = templatePayload(chosen, input.parameters, input.mediaId, input.urlParameters);
  }
  const claim = await transaction(db => {
    const state = whatsAppState(db), outgoing = state.outgoing ||= [];
    const previous = outgoing.find(item => item.requestId === input.requestId);
    if (previous) {
      if (previous.requestHash !== hash || previous.actor !== actor) throw new AppError("WHATSAPP_REQUEST_CONFLICT", "This send reference belongs to another request.", 409);
      return { send: false as const, entry: previous };
    }
    const isReply = input.kind !== "template_test", mediaId = input.kind === "reply" ? undefined : input.mediaId;
    if (mediaId && !state.mediaUploads?.some(item => item.id === mediaId && item.actor === actor && item.phoneId === phoneId && Date.parse(item.createdAt) > Date.now() - 29 * 86400000)) throw new AppError("WHATSAPP_MEDIA_INVALID", "Upload the image again before sending.", 400);
    const cutoff = Date.now() - (isReply ? 60 * 60 * 1000 : 24 * 60 * 60 * 1000);
    const limit = isReply ? 60 : 20;
    if (outgoing.filter(item => (isReply ? item.kind === "reply" : item.kind === "template_test") && Date.parse(item.createdAt) >= cutoff).length >= limit)
      throw new AppError("WHATSAPP_MANUAL_LIMIT", isReply ? "The manual reply limit has been reached. Try again later." : "The daily one-number test limit has been reached. Try again tomorrow.", 429);
    const phone = isReply ? state.contacts.find(item => item.id === input.contactId)?.phone : normalizeSmsPhone(input.phone);
    if (!phone) throw new AppError("WHATSAPP_NUMBER_INVALID", "A valid Sri Lankan WhatsApp number is required.", 400);
    if (state.contacts.filter(item => item.phone === phone).length > 1) throw new AppError("WHATSAPP_IDENTITY_CONFLICT", "This number is linked to multiple WhatsApp contacts. Resolve the contact records before sending.", 409);
    let contact = state.contacts.find(item => isReply ? item.id === input.contactId : item.phone === phone);
    if (isReply) {
      const last = contact?.lastInboundAt ? Date.parse(contact.lastInboundAt) : NaN;
      if (!Number.isFinite(last) || last > Date.now() || Date.now() - last >= 24 * 60 * 60 * 1000) throw new AppError("WHATSAPP_REPLY_WINDOW_CLOSED", "The 24-hour reply window is closed. Use an approved template instead.", 400);
    }
    const scope = isReply ? "updates" : template!.scope;
    if (optedOut(state, phone, contact?.bsuid, scope)) throw new AppError("WHATSAPP_OPTED_OUT", "This contact opted out of these messages.", 400);
    if (!contact) { contact = { id: randomUUID(), phone }; state.contacts.push(contact); }
    const entry = { requestId: input.requestId, requestHash: hash, actor, contactId: contact.id, phone, kind: isReply ? "reply" as const : "template_test" as const, text: isReply ? input.text : template!.text, createdAt: new Date().toISOString(), status: "sending" as const, ...(mediaId ? { mediaId } : {}), ...(input.kind === "template_test" ? { consentAttested: true } : {}) };
    outgoing.push(entry);
    db.auditLogs.push({ id: randomUUID(), user_email: actor, action: isReply ? "WHATSAPP_REPLY_ATTEMPTED" : "WHATSAPP_TEST_ATTEMPTED", entity_name: "whatsapp_message", entity_id: input.requestId, changes: { kind: input.kind, ...(input.kind === "template_test" ? { consentAttested: true, templateId: input.templateId } : {}) }, created_at: entry.createdAt });
    return { send: true as const, entry };
  }, { maxConflictRetries: 8 });
  if (!claim.send) return { requestId: claim.entry.requestId, status: claim.entry.status, providerId: claim.entry.providerId };
  // Recheck immediately before the provider call; a concurrent opt-out or
  // expired reply window must stop an unstarted send. An in-flight call cannot
  // be recalled once it has crossed the provider boundary.
  let canSend = false;
  try {
    const current = whatsAppState(await readDatabase());
    const contact = current.contacts.find(item => item.id === claim.entry.contactId && item.phone === claim.entry.phone);
    const last = contact?.lastInboundAt ? Date.parse(contact.lastInboundAt) : NaN;
    const inWindow = Number.isFinite(last) && last <= Date.now() && Date.now() - last < 24 * 60 * 60 * 1000;
    canSend = Boolean(contact && !optedOut(current, claim.entry.phone, contact.bsuid, input.kind !== "template_test" ? "updates" : template!.scope) && (input.kind === "template_test" || inWindow));
  } catch { /* Fail closed if the contact's current policy state is unavailable. */ }
  if (!canSend) {
    try { await transaction(db => { const entry = whatsAppState(db).outgoing?.find(item => item.requestId === input.requestId && item.actor === actor); if (entry && entry.status === "sending") entry.status = "rejected"; }, { maxConflictRetries: 8 }); }
    catch { return { requestId: input.requestId, status: "uncertain" as const }; }
    return { requestId: input.requestId, status: "rejected" as const };
  }
  let status: "accepted" | "rejected" | "uncertain" = "uncertain", providerId: string | undefined;
  try {
    const payload = input.kind === "reply" ? { type: "text", text: { body: input.text } } : input.kind === "reply_image" ? { type: "image", image: { id: input.mediaId, ...(input.text ? { caption: input.text } : {}) } } : { type: "template", template: template!.template };
    const response = await fetch(`https://graph.facebook.com/v27.0/${phoneId}/messages`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", to: claim.entry.phone, ...payload }), redirect: "error", signal: AbortSignal.timeout(15000) });
    if (response.ok) { const data = await response.json(); if (typeof data?.messages?.[0]?.id === "string" && data.messages[0].id.length > 0 && data.messages[0].id.length <= 256) { status = "accepted"; providerId = data.messages[0].id; } }
    else if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) status = "rejected";
  } catch { /* Meta may have accepted a request whose response was lost. */ }
  try {
    await transaction(db => { const entry = whatsAppState(db).outgoing?.find(item => item.requestId === input.requestId && item.actor === actor); if (entry && entry.status === "sending") { entry.status = status; entry.providerId = providerId; } }, { maxConflictRetries: 8 });
  } catch { return { requestId: input.requestId, status: "uncertain" as const }; }
  return { requestId: input.requestId, status, providerId };
}
