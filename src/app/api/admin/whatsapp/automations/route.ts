import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { route } from "@/lib/http";
import { AppError } from "@/lib/errors/app-error";
import { readDatabase, transaction } from "@/lib/data/repository";
import { getSession } from "@/lib/security/session";
import { addWebhookObservation, checkWhatsAppConnection } from "@/lib/whatsapp/connection";
import { AUTOMATION_KINDS, allowedFields, updateAutomationNextRun } from "@/lib/whatsapp/automation";
import { whatsAppState } from "@/lib/whatsapp/consent";
import { templatePayload } from "@/lib/whatsapp/send";
import { listMetaTemplates } from "@/lib/whatsapp/templates";
import { whatsappWebhookFingerprint } from "@/lib/whatsapp/webhook";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const kind = z.enum(["registration_confirmation", "application_reminder", "workshop_confirmation", "workshop_reminder"]);
const fields = z.enum(["name", "reference", "intake", "workshop", "workshop_date", "workshop_time", "venue"]);
const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("enable"), kind, expectedRevision: z.string().uuid().nullable(), templateId: z.string().regex(/^\d{1,32}$/), fields: z.array(fields).max(10), days: z.number().int().min(1).max(30) }),
  z.object({ action: z.literal("disable"), kind, expectedRevision: z.string().uuid().nullable() }),
]);
const workerReady = (last?: number) => Boolean(last && last <= Date.now() && Date.now() - last < 5 * 60000);

export const GET = route(async () => {
  const db = await readDatabase(), state = whatsAppState(db);
  const jobs = state.automationJobs || [];
  const secret = process.env.WHATSAPP_APP_SECRET || "", account = process.env.WHATSAPP_MESSAGING_ACCOUNT_ID || "", phone = process.env.WHATSAPP_PHONE_NUMBER_ID || "";
  const webhookReady = Boolean(secret && account && phone && state.lastVerifiedWebhook?.fingerprint === whatsappWebhookFingerprint(secret, account, phone));
  return NextResponse.json({ success: true, settings: state.automationSettings || {}, workerReady: workerReady(db.queueControl.last_worker_at), webhookReady, retryAt: state.automationRetryAt, counts: Object.fromEntries(AUTOMATION_KINDS.map(k => [k, { waiting: jobs.filter(j => j.kind === k && j.status === "waiting_consent").length, queued: jobs.filter(j => j.kind === k && j.status === "queued").length, accepted: jobs.filter(j => j.kind === k && j.status === "accepted").length, review: jobs.filter(j => j.kind === k && ["uncertain", "rejected", "skipped"].includes(j.status)).length }])), recent: jobs.slice(-20).reverse().map(j => ({ id: j.id, kind: j.kind, status: j.status, dueAt: j.dueAt, reason: j.reason })) });
}, true, { database: false });

export const POST = route(async req => {
  const parsed = schema.safeParse(await req.json());
  if (!parsed.success) throw new AppError("WHATSAPP_AUTOMATION_INVALID", "Check the automation settings and variable mappings.", 400);
  const input = parsed.data, actor = getSession(req)!.email;
  if (input.action === "enable") {
    if (input.fields.some(field => !allowedFields(input.kind).includes(field))) throw new AppError("WHATSAPP_AUTOMATION_FIELDS", "A selected variable is unavailable for this automation.", 400);
    const db = await readDatabase();
    if (!workerReady(db.queueControl.last_worker_at)) throw new AppError("WHATSAPP_WORKER_OFFLINE", "The scheduled worker has not checked in recently. Configure the existing scheduler first.", 503);
    const connection = addWebhookObservation(await checkWhatsAppConnection(), db.whatsapp);
    if (connection.api.status !== "connected" || connection.phone.status !== "connected" || connection.webhook.status !== "received") throw new AppError("WHATSAPP_CONNECTION_UNVERIFIED", "Verify the Meta account, phone and incoming webhook before enabling an automation.", 503);
    const list = await listMetaTemplates(), chosen = list.templates.find(template => template.id === input.templateId);
    if (!chosen || chosen.category !== "UTILITY") throw new AppError("WHATSAPP_AUTOMATION_TEMPLATE", "Choose an approved utility template.", 400);
    templatePayload(chosen, input.fields.map(() => "Example"));
  }
  const settings = await transaction(db => {
    const state = whatsAppState(db), all = state.automationSettings ||= {}, old = all[input.kind];
    if ((old?.revision || null) !== input.expectedRevision) throw new AppError("WHATSAPP_AUTOMATION_CONFLICT", "These settings changed. Refresh before saving again.", 409);
    if (input.action === "enable") {
      if (old?.enabled) throw new AppError("WHATSAPP_AUTOMATION_ALREADY_ON", "Turn this automation off before changing its settings.", 409);
      if (!workerReady(db.queueControl.last_worker_at)) throw new AppError("WHATSAPP_WORKER_OFFLINE", "The scheduled worker has not checked in recently.", 503);
      all[input.kind] = { enabled: true, templateId: input.templateId, fields: input.fields, days: input.days, revision: randomUUID(), enabledAt: new Date().toISOString() };
    } else if (old) {
      old.enabled = false;
      old.revision = randomUUID();
      for (const job of state.automationJobs || []) if (job.kind === input.kind && ["waiting_consent", "queued"].includes(job.status)) { job.status = "cancelled"; job.reason = "Automation switched off before sending."; }
    }
    updateAutomationNextRun(state);
    db.auditLogs.push({ id: randomUUID(), user_email: actor, action: input.action === "enable" ? "WHATSAPP_AUTOMATION_ENABLED" : "WHATSAPP_AUTOMATION_DISABLED", entity_name: "whatsapp_automation", entity_id: input.kind, changes: { templateId: input.action === "enable" ? input.templateId : old?.templateId }, created_at: new Date().toISOString() });
    return all;
  }, { maxConflictRetries: 8 });
  return NextResponse.json({ success: true, settings });
}, true, { database: false, bodyLimit: 8192 });
