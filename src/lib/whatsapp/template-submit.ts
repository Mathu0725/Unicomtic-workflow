import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { transaction } from "../data/repository";
import { AppError } from "../errors/app-error";
import { whatsAppState } from "./consent";
import { validWebsiteButton } from "./template-buttons";

const button = z.discriminatedUnion("type", [
  z.object({ type: z.literal("QUICK_REPLY"), text: z.string().trim().min(1).max(25) }),
  z.object({ type: z.literal("URL"), text: z.string().trim().min(1).max(25), url: z.string().max(2000).refine(validWebsiteButton, "Use an HTTPS URL with an optional {{1}} at the end."), example: z.array(z.string().trim().min(1).max(2000)).length(1).optional() }).refine(value => value.url.endsWith("{{1}}") ? !!value.example?.[0].startsWith(value.url.slice(0, -5)) && value.example[0].length > value.url.length - 5 : !value.example, "Provide a complete example URL for the dynamic website button."),
  z.object({ type: z.literal("PHONE_NUMBER"), text: z.string().trim().min(1).max(25), phone_number: z.string().regex(/^\+[1-9]\d{7,14}$/) }),
]);
const schema = z.object({ requestId: z.string().uuid(), name: z.string().trim().regex(/^[a-z0-9_]{1,128}$/), language: z.string().regex(/^[a-z]{2,3}(?:_[A-Z]{2})?$/), category: z.enum(["UTILITY", "MARKETING"]), body: z.string().trim().min(1).max(1024), examples: z.array(z.string().trim().min(1).max(100)).max(10), buttons: z.array(button).max(3), exampleImageId: z.string().uuid().optional() });

export async function submitTemplate(raw: unknown, actor: string) {
  const input = schema.parse(raw);
  const numbers = [...input.body.matchAll(/\{\{(\d+)\}\}/g)].map(match => Number(match[1]));
  const unique = [...new Set(numbers)].sort((a, b) => a - b);
  if (input.body.replace(/\{\{\d+\}\}/g, "").match(/[{}]/) || unique.some((value, i) => value !== i + 1) || unique.length !== input.examples.length) throw new AppError("WHATSAPP_TEMPLATE_VARIABLES", "Use consecutive variables such as {{1}}, {{2}} and provide one example for each.", 400);
  if (input.buttons.filter(b => b.type === "URL").length > 1 || input.buttons.filter(b => b.type === "PHONE_NUMBER").length > 1) throw new AppError("WHATSAPP_TEMPLATE_BUTTONS", "Use at most one website button and one phone button.", 400);
  const account = process.env.WHATSAPP_MESSAGING_ACCOUNT_ID || "", token = process.env.WHATSAPP_ACCESS_TOKEN || "";
  if (!/^\d{1,32}$/.test(account) || !token) throw new AppError("WHATSAPP_CONFIG_INVALID", "Configure the WhatsApp account ID and access token first.", 503);
  const { requestId, ...details } = input;
  const hash = createHash("sha256").update(JSON.stringify(details)).digest("hex");
  const claimed = await transaction(db => {
    const state = whatsAppState(db), requests = state.templateRequests ||= [];
    const existing = requests.find(item => item.requestId === requestId);
    if (existing) {
      if (existing.hash !== hash || existing.actor !== actor || existing.account !== account) throw new AppError("WHATSAPP_REQUEST_CONFLICT", "This request belongs to another template submission.", 409);
      return { send: false, status: existing.status };
    }
    if (requests.some(item => item.account === account && item.name === input.name && item.language === input.language && item.status !== "rejected")) throw new AppError("WHATSAPP_TEMPLATE_REVIEW", "A submission for this name and language already exists. Refresh Meta templates and review it before submitting again.", 409);
    const image = input.exampleImageId ? state.templateImageExamples?.find(item => item.id === input.exampleImageId && item.actor === actor && item.account === account && item.appId === process.env.WHATSAPP_APP_ID && Date.parse(item.createdAt) > Date.now() - 7 * 86400000) : undefined;
    if (input.exampleImageId && !image) throw new AppError("WHATSAPP_TEMPLATE_IMAGE_INVALID", "Upload the template example image again.", 400);
    requests.push({ requestId, hash, account, name: input.name, language: input.language, actor, status: "submitting", createdAt: new Date().toISOString() });
    db.auditLogs.push({ id: randomUUID(), user_email: actor, action: "WHATSAPP_TEMPLATE_SUBMITTED", entity_name: "whatsapp_template", entity_id: requestId, changes: { name: input.name, language: input.language, category: input.category }, created_at: new Date().toISOString() });
    return { send: true, status: "submitting" as const, imageHandle: image?.handle };
  }, { maxConflictRetries: 8 });
  if (!claimed.send) return { status: claimed.status };
  const body: Record<string, unknown> = { type: "BODY", text: input.body };
  if (input.examples.length) body.example = { body_text: [input.examples] };
  const components: Record<string, unknown>[] = [body];
  if (claimed.imageHandle) components.unshift({ type: "HEADER", format: "IMAGE", example: { header_handle: [claimed.imageHandle] } });
  if (input.buttons.length) components.push({ type: "BUTTONS", buttons: input.buttons });
  let status: "submitted" | "rejected" | "uncertain" = "uncertain", providerId: string | undefined;
  try {
    const response = await fetch(`https://graph.facebook.com/v27.0/${account}/message_templates`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ name: input.name, language: input.language, category: input.category, components }), redirect: "error", signal: AbortSignal.timeout(15000) });
    if (response.ok) { const result = await response.json(); if (typeof result?.id === "string" && /^\d{1,32}$/.test(result.id)) { status = "submitted"; providerId = result.id; } }
    else if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) status = "rejected";
  } catch { /* Meta may have accepted a request whose response was lost. */ }
  await transaction(db => {
    const entry = whatsAppState(db).templateRequests?.find(item => item.requestId === requestId && item.account === account);
    if (entry && entry.status === "submitting") { entry.status = status; entry.providerId = providerId; }
  }, { maxConflictRetries: 8 });
  return { status };
}
