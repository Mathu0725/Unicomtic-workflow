import { createHash, randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { route } from "@/lib/http";
import { AppError } from "@/lib/errors/app-error";
import { readDatabase, transaction } from "@/lib/data/repository";
import { getSession } from "@/lib/security/session";
import { whatsAppAudienceFilters } from "@/lib/whatsapp/audience-schema";
import { CAMPAIGN_LIMIT, campaignAudience, campaignValues, templateFingerprint, updateCampaignNextRun } from "@/lib/whatsapp/campaigns";
import { whatsAppState } from "@/lib/whatsapp/consent";
import { addWebhookObservation, checkWhatsAppConnection } from "@/lib/whatsapp/connection";
import { templatePayload } from "@/lib/whatsapp/send";
import { listMetaTemplates } from "@/lib/whatsapp/templates";
import { whatsappWebhookFingerprint } from "@/lib/whatsapp/webhook";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const spec = z.object({ name: z.string().trim().min(1).max(80), templateId: z.string().regex(/^\d{1,32}$/), mediaId: z.string().regex(/^\d{1,32}$/).optional(), filters: whatsAppAudienceFilters, fields: z.array(z.enum(["name", "reference", "intake", "district"])).max(10), urlFields: z.array(z.enum(["name", "reference", "intake", "district"])).max(10).default([]), dailyLimit: z.number().int().min(1).max(50) });
const schema = z.discriminatedUnion("action", [
  spec.extend({ action: z.literal("preview") }),
  spec.extend({ action: z.literal("create"), creationId: z.string().uuid(), previewHash: z.string().regex(/^[0-9a-f]{64}$/) }),
  z.object({ action: z.literal("launch"), campaignId: z.string().uuid(), confirm: z.literal(true), scheduledAt: z.string().datetime({ offset: true }).nullable() }),
  z.object({ action: z.enum(["pause", "resume", "cancel"]), campaignId: z.string().uuid() }),
]);
const ready = (last?: number) => Boolean(last && last <= Date.now() && Date.now() - last < 5 * 60000);

export const GET = route(async () => {
  const db = await readDatabase(), state = whatsAppState(db);
  return NextResponse.json({ success: true, workerReady: ready(db.queueControl.last_worker_at), campaigns: (state.campaigns || []).slice(-50).reverse().map(campaign => ({ id: campaign.id, name: campaign.name, templateId: campaign.templateId, scope: campaign.scope, status: campaign.status, pauseReason: campaign.pauseReason, createdAt: campaign.createdAt, scheduledAt: campaign.scheduledAt, dailyLimit: campaign.dailyLimit, total: campaign.recipients.length, counts: Object.fromEntries(["queued", "sending", "accepted", "rejected", "uncertain", "skipped", "cancelled"].map(status => [status, campaign.recipients.filter(recipient => recipient.status === status).length])), recent: campaign.recipients.filter(recipient => recipient.reason).slice(-5).map(recipient => ({ status: recipient.status, reason: recipient.reason })) })) });
}, true, { database: false });

export const POST = route(async req => {
  const parsed = schema.safeParse(await req.json());
  if (!parsed.success) throw new AppError("WHATSAPP_CAMPAIGN_INVALID", "Check the campaign settings and audience filters.", 400);
  const input = parsed.data, actor = getSession(req)!.email;
  if (input.action === "preview" || input.action === "create") {
    const template = (await listMetaTemplates()).templates.find(item => item.id === input.templateId);
    if (!template || template.category !== (input.filters.scope === "marketing" ? "MARKETING" : "UTILITY")) throw new AppError("WHATSAPP_CAMPAIGN_TEMPLATE", "Choose an approved template matching the message purpose.", 400);
    templatePayload(template, input.fields.map(() => "Example"), input.mediaId, input.urlFields.map(() => "Example"));
    if (input.action === "preview") {
      const db = await readDatabase();
      if (input.mediaId && !whatsAppState(db).mediaUploads?.some(item => item.id === input.mediaId && item.actor === actor && item.phoneId === process.env.WHATSAPP_PHONE_NUMBER_ID && Date.parse(item.createdAt) > Date.now() - 29 * 86400000)) throw new AppError("WHATSAPP_MEDIA_INVALID", "Upload the image again.", 400);
      const result = campaignAudience(db, input.filters, template, input.fields, input.dailyLimit, input.name, input.mediaId, input.urlFields);
      const missing = result.eligible.filter(row => campaignValues(db, row, [...input.fields, ...input.urlFields]).some(value => !value.trim() || value.length > 256)).length;
      return NextResponse.json({ success: true, matched: result.rows.length, eligible: result.eligible.length, excluded: result.rows.length - result.eligible.length, missingValues: missing, maxRecipients: CAMPAIGN_LIMIT, previewHash: result.hash, samples: result.eligible.slice(0, 3).map(row => ({ name: row.name, reference: row.reference, values: campaignValues(db, row, input.fields), urlValues: campaignValues(db, row, input.urlFields) })) });
    }
    const requestHash = createHash("sha256").update(JSON.stringify(input)).digest("hex");
    const campaign = await transaction(db => {
      const state = whatsAppState(db), campaigns = state.campaigns ||= [];
      const previous = campaigns.find(item => item.creationId === input.creationId);
      if (previous) {
        if (previous.creator !== actor || previous.creationHash !== requestHash) throw new AppError("WHATSAPP_CAMPAIGN_CONFLICT", "This draft request belongs to another campaign.", 409);
        return previous;
      }
      if (input.mediaId && !state.mediaUploads?.some(item => item.id === input.mediaId && item.actor === actor && item.phoneId === process.env.WHATSAPP_PHONE_NUMBER_ID && Date.parse(item.createdAt) > Date.now() - 29 * 86400000)) throw new AppError("WHATSAPP_MEDIA_INVALID", "Upload the image again.", 400);
      const result = campaignAudience(db, input.filters, template, input.fields, input.dailyLimit, input.name, input.mediaId, input.urlFields);
      if (result.hash !== input.previewHash) throw new AppError("WHATSAPP_CAMPAIGN_CHANGED", "The audience or template changed. Preview again before creating the draft.", 409);
      if (!result.eligible.length || result.eligible.length > CAMPAIGN_LIMIT) throw new AppError("WHATSAPP_CAMPAIGN_SIZE", `Choose between 1 and ${CAMPAIGN_LIMIT} eligible recipients.`, 400);
      if (result.eligible.some(row => campaignValues(db, row, [...input.fields, ...input.urlFields]).some(value => !value.trim() || value.length > 256))) throw new AppError("WHATSAPP_CAMPAIGN_VALUES", "Some recipients have missing or invalid template values. Adjust the audience or template.", 400);
      const item = { id: randomUUID(), creationId: input.creationId, creationHash: requestHash, creator: actor, name: input.name, createdAt: new Date().toISOString(), templateId: input.templateId, templateHash: templateFingerprint(template), mediaId: input.mediaId, scope: input.filters.scope, filters: input.filters, fields: input.fields, urlFields: input.urlFields, dailyLimit: input.dailyLimit, status: "draft" as const, recipients: result.eligible.map(row => ({ id: randomUUID(), studentId: row.id, phone: row.phone.replace(/^\+/, ""), reference: row.reference, values: campaignValues(db, row, input.fields), urlValues: campaignValues(db, row, input.urlFields), status: "queued" as const })) };
      campaigns.push(item);
      db.auditLogs.push({ id: randomUUID(), user_email: actor, action: "WHATSAPP_CAMPAIGN_CREATED", entity_name: "whatsapp_campaign", entity_id: item.id, changes: { templateId: item.templateId, scope: item.scope, recipients: item.recipients.length }, created_at: item.createdAt });
      return item;
    }, { maxConflictRetries: 8 });
    return NextResponse.json({ success: true, id: campaign.id, status: campaign.status, total: campaign.recipients.length });
  }
  if (input.action === "launch" || input.action === "resume") {
    const db = await readDatabase(), connection = addWebhookObservation(await checkWhatsAppConnection(), db.whatsapp);
    if (!ready(db.queueControl.last_worker_at) || connection.api.status !== "connected" || connection.phone.status !== "connected" || connection.webhook.status !== "received") throw new AppError("WHATSAPP_CAMPAIGN_NOT_READY", "Verify the Meta account, webhook and scheduler before starting a campaign.", 503);
  }
  if (input.action === "launch" && input.scheduledAt) {
    const when = Date.parse(input.scheduledAt);
    if (!Number.isFinite(when) || when <= Date.now() || when > Date.now() + 30 * 86400000) throw new AppError("WHATSAPP_CAMPAIGN_SCHEDULE", "Choose a future time within 30 days.", 400);
  }
  const campaign = await transaction(db => {
    const state = whatsAppState(db), item = state.campaigns?.find(campaign => campaign.id === input.campaignId);
    if (!item) throw new AppError("WHATSAPP_CAMPAIGN_NOT_FOUND", "Campaign not found.", 404);
    if (input.action === "launch" || input.action === "resume") {
      const secret = process.env.WHATSAPP_APP_SECRET || "", account = process.env.WHATSAPP_MESSAGING_ACCOUNT_ID || "", phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID || "";
      if (!ready(db.queueControl.last_worker_at) || !secret || !account || !phoneId || state.lastVerifiedWebhook?.fingerprint !== whatsappWebhookFingerprint(secret, account, phoneId)) throw new AppError("WHATSAPP_CAMPAIGN_NOT_READY", "Verify the webhook and scheduler before starting a campaign.", 503);
    }
    if (input.action === "launch") {
      if (item.status !== "draft") throw new AppError("WHATSAPP_CAMPAIGN_STATE", "Only a draft campaign can be launched.", 409);
      item.scheduledAt = input.scheduledAt || new Date().toISOString(); item.status = input.scheduledAt ? "scheduled" : "running";
    } else if (input.action === "pause") {
      if (!["scheduled", "running"].includes(item.status)) throw new AppError("WHATSAPP_CAMPAIGN_STATE", "This campaign is not running.", 409);
      item.status = "paused";
    } else if (input.action === "resume") {
      if (item.status !== "paused") throw new AppError("WHATSAPP_CAMPAIGN_STATE", "This campaign is not paused.", 409);
      item.status = Date.parse(item.scheduledAt || "") > Date.now() ? "scheduled" : "running";
    } else {
      if (!["draft", "scheduled", "running", "paused"].includes(item.status)) throw new AppError("WHATSAPP_CAMPAIGN_STATE", "This campaign cannot be cancelled.", 409);
      item.status = "cancelled"; for (const recipient of item.recipients) if (recipient.status === "queued") { recipient.status = "cancelled"; recipient.reason = "Campaign cancelled before sending."; }
    }
    updateCampaignNextRun(state);
    db.auditLogs.push({ id: randomUUID(), user_email: actor, action: `WHATSAPP_CAMPAIGN_${input.action.toUpperCase()}`, entity_name: "whatsapp_campaign", entity_id: item.id, changes: { status: item.status }, created_at: new Date().toISOString() });
    return item;
  }, { maxConflictRetries: 8 });
  return NextResponse.json({ success: true, id: campaign.id, status: campaign.status });
}, true, { database: false, bodyLimit: 16384 });
