import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { route, RequestError } from "@/lib/http";
import { getDb } from "@/lib/data/store";
import { getSession, safeEqual } from "@/lib/security/session";
import { emailCandidateResolver } from "@/lib/email/candidates";
import { available, normalizeSmsPhone, previewToken, queueSms, queueTestSms, recentPhoneContact, renderSms, smsCandidates, smsKinds, smsSegments, smsState, unitsReservedToday, validateBody, type SmsCandidate } from "@/lib/sms/core";
import { workshopSheetSummary } from "@/lib/workshops/sheet-sync";
import { templateSupportsKind } from "@/lib/sms/template-compatibility";
import { smsCampaignSummaries } from "@/lib/sms/campaigns";
export const dynamic = "force-dynamic";
const kindSchema = z.enum(smsKinds);
const selection = z.object({ kind: kindSchema, ids: z.array(z.string().max(200)).max(500), numbers: z.string().max(8000).default(""), templateId: z.string().max(128), scheduleAt: z.string().max(40).default(""), expiresAt: z.number().int().optional(), token: z.string().optional() });
const settingsSchema = z.object({
  sender: z.string().trim().refine(value => /^(?=.{1,11}$)[A-Za-z0-9 ._-]+$/.test(value) || /^\+?[1-9]\d{7,14}$/.test(value), "Enter an approved Sender ID of up to 11 letters, numbers, spaces, dots, hyphens or underscores, or a phone number with country code."),
  dailyLimit: z.number().int("Use a whole number for the daily limit.").min(1, "Daily limit must be at least 1 unit.").max(100000, "Daily limit cannot exceed 100,000 units."),
  unitPrice: z.number().min(0, "Unit price cannot be negative.").max(10000, "Unit price cannot exceed 10,000.").optional(),
  duplicateHours: z.number().int().min(0).max(720).optional(),
  autoWorkshop: z.boolean(), autoTime: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, "Select a valid reminder time."),
  autoTemplateId: z.string().max(128), workshopIds: z.array(z.string().max(128)).max(500),
  autoBooking: z.boolean().default(false), autoBookingTemplateId: z.string().max(128).default(""), autoAbsent: z.boolean().default(false), autoAbsentTemplateId: z.string().max(128).default(""),
  autoApplication: z.boolean().default(false), autoApplicationDays: z.number().int().min(1).max(365).default(7),
  autoApplicationTime: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/).default("17:00"), autoApplicationTemplateId: z.string().max(128).default(""), autoApplicationCampaignIds: z.array(z.string().max(128)).max(500).default([]),
});

function prepared(db: ReturnType<typeof getDb>, input: z.infer<typeof selection>, expiresAt: number) {
  const state = smsState(db), template = state.templates.find(t => t.id === input.templateId && templateSupportsKind(t, input.kind));
  const scheduledAt = input.scheduleAt ? Date.parse(input.scheduleAt) : undefined;
  if (input.scheduleAt && (!Number.isFinite(scheduledAt) || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(input.scheduleAt) || scheduledAt! <= Date.now() || scheduledAt! > Date.now() + 30 * 86400000)) throw new RequestError("Choose a future send time within 30 days.");
  if (!process.env.TEXTLK_API_TOKEN) throw new RequestError("Text.lk API token is missing. Add TEXTLK_API_TOKEN to the production environment and redeploy.");
  if (!state.settings.sender) throw new RequestError("Sender ID is missing. Open SMS Center → Settings, enter your approved Text.lk Sender ID, and save settings.");
  if (!template) throw new RequestError(input.kind === "direct" ? "Choose an active template without personalized variables for direct numbers." : "Choose an active template for this reminder type.");
  let candidates: SmsCandidate[];
  if (input.kind === "direct") {
    const raw = input.numbers.split(/[\s,;]+/).filter(Boolean);
    if (raw.length > 500) throw new RequestError("Select at most 500 numbers.");
    candidates = raw.map(n => { const phone = normalizeSmsPhone(n); if (!phone) throw new RequestError(`Invalid mobile number: ${n}`); return { id: `direct:${phone}`, kind: "direct", registrationId: "", studentId: "", campaignId: "", phone, district: "", registeredAt: "", values: {} }; });
  } else {
    const all = new Map(smsCandidates(db, input.kind).map(c => [c.id, c]));
    candidates = input.ids.map(id => { const c = all.get(id); if (!c) throw new RequestError("Recipients changed. Refresh the list and review again.", 409); return c; });
  }
  if (!candidates.length || new Set(candidates.map(c => c.phone)).size !== candidates.length || candidates.some(c => !c.phone)) throw new RequestError("Select valid, distinct phone numbers.");
  const rows = candidates.map(c => { const reason = available(db, c); if (reason) throw new RequestError(`${c.values.name || c.phone}: ${reason}.`); const body = renderSms(template.body, c), metrics = smsSegments(body); if (metrics.segments > 6) throw new RequestError("A message exceeds the 6 segment limit."); return { candidate: c, body, ...metrics }; });
  const units = rows.reduce((n, row) => n + row.segments, 0), used = unitsReservedToday(state, scheduledAt);
  if (used + units > state.settings.dailyLimit) throw new RequestError(`Daily limit exceeded: ${used} units already reserved, limit ${state.settings.dailyLimit}.`);
  const signed = { kind: input.kind, templateId: template.id, sender: state.settings.sender, scheduleAt: input.scheduleAt, rows: rows.map(r => ({ id: r.candidate.id, phone: r.candidate.phone, body: r.body, segments: r.segments, recentContact: recentPhoneContact(state, r.candidate.phone) })), expiresAt };
  return { rows, units, signed, template, scheduledAt };
}
function audit(db: ReturnType<typeof getDb>, user: string, action: string, changes: Record<string, unknown>) { db.auditLogs.push({ id: randomUUID(), user_email: user, action, entity_name: "sms", entity_id: "sms", changes, created_at: new Date().toISOString() }); }
export const GET = route(async req => {
  const kind = kindSchema.parse(req.nextUrl.searchParams.get("kind") || "application_pending"), db = getDb(), state = smsState(db), resolve = emailCandidateResolver(db);
  const emails = new Map<string, string>();
  for (const job of [...db.outbox].sort((a, b) => b.created_at.localeCompare(a.created_at))) { if (job.type !== "email") continue; const candidate = resolve(job); if (candidate && !emails.has(candidate.registrationId)) emails.set(candidate.registrationId, job.status); }
  const recipients = smsCandidates(db, kind).map(c => ({ ...c, reason: available(db, c), emailStatus: emails.get(c.registrationId) || "none", smsStatus: [...state.jobs].reverse().find(j => j.candidateId === c.id)?.status || "none" }));
  const workshops = db.workshops.map(w => {
    const booked = db.workshopBookings.filter(b => b.workshop_id === w.id && b.status === "confirmed").length;
    return { id: w.id, title: w.title, start: w.start_time, active: w.is_active, capacity: w.capacity || null, booked, remaining: w.capacity ? Math.max(0, w.capacity - booked) : null, sheet: { enabled: !!w.google_sheets_config?.enabled, tab: w.google_sheets_config?.sheet_name || "", ...workshopSheetSummary(db, w) } };
  });
  const runnable = state.jobs.filter(j => j.status === "queued" && !(state.pausedCampaignIds || []).includes(j.campaignId) && (!j.scheduledAt || Date.parse(j.scheduledAt) <= Date.now()));
  const oldestReady = runnable.reduce((oldest, job) => Math.min(oldest, Date.parse(job.scheduledAt || job.createdAt)), Infinity);
  return NextResponse.json({ success: true, configured: Boolean(process.env.TEXTLK_API_TOKEN), canManageSettings: getSession(req)?.role === "super_admin", numbersSheet: { id: state.numbersSheet?.id || "", creationPending: !!state.numbersSheet?.creationPending, busyUntil: state.numbersSheet?.lock?.expiresAt && state.numbersSheet.lock.expiresAt > Date.now() ? state.numbersSheet.lock.expiresAt : null, googleConnected: !!db.integrations.google }, usedUnitsToday: unitsReservedToday(state), settings: state.settings, templates: state.templates, recipients, campaigns: db.campaigns.filter(c => c.is_active).map(c => ({ id: c.id, title: c.title })), workshops, smsCampaigns: smsCampaignSummaries(state), worker: { lastProcessedAt: state.lastWorkerAt || null, lastErrorAt: state.lastWorkerErrorAt || null, providerRetryAt: state.providerRetryAt && Date.parse(state.providerRetryAt) > Date.now() ? state.providerRetryAt : null, pending: runnable.length, oldestPendingAt: Number.isFinite(oldestReady) ? new Date(oldestReady).toISOString() : null, stale: runnable.length > 0 && Date.now() - oldestReady > 180000 && (!state.providerRetryAt || Date.parse(state.providerRetryAt) <= Date.now()) && (!state.lastWorkerAt || Date.now() - Date.parse(state.lastWorkerAt) > 180000) } });
}, true);

export const POST = route(async req => {
  const raw = await req.json(), db = getDb(), state = smsState(db), user = getSession(req)!.email;
  if (["pause_campaign", "resume_campaign", "cancel_campaign"].includes(raw.action)) {
    const { campaignId } = z.object({ campaignId: z.string().min(1).max(200) }).parse(raw);
    const jobs = state.jobs.filter(job => job.campaignId === campaignId);
    if (!jobs.length) throw new RequestError("Campaign not found.", 404);
    const pending = jobs.filter(job => job.status === "queued");
    if (!pending.length) throw new RequestError("This campaign has no queued messages to change.", 409);
    const paused = new Set(state.pausedCampaignIds || []);
    if (raw.action === "pause_campaign") paused.add(campaignId);
    else paused.delete(campaignId);
    state.pausedCampaignIds = [...paused];
    if (raw.action === "cancel_campaign") for (const job of pending) { job.status = "cancelled"; job.completedAt = new Date().toISOString(); job.error = "Cancelled by an administrator before dispatch."; }
    audit(db, user, `SMS_${raw.action.toUpperCase()}`, { campaignId, affected: pending.length });
    return NextResponse.json({ success: true, message: raw.action === "cancel_campaign" ? `${pending.length} queued SMS cancelled. Messages already being sent cannot be recalled.` : raw.action === "pause_campaign" ? "Campaign paused. Messages already being sent may still complete." : "Campaign resumed. Expired messages will not be sent." });
  }
  if (raw.action === "settings") {
    if (getSession(req)?.role !== "super_admin") throw new RequestError("Only a super admin can change SMS settings.", 403);
    const parsed = settingsSchema.safeParse(raw.settings);
    if (!parsed.success) {
      const fields: Record<string, string[]> = {};
      for (const issue of parsed.error.issues) (fields[String(issue.path[0] || "settings")] ||= []).push(issue.message);
      throw new RequestError(parsed.error.issues[0]?.message || "Review the SMS settings.", 400, { fieldErrors: fields });
    }
    const s = parsed.data;
    if (s.workshopIds.some(id => !db.workshops.some(w => w.id === id))) throw new RequestError("A selected workshop no longer exists.");
    if (s.autoWorkshop && (!process.env.TEXTLK_API_TOKEN || !s.workshopIds.length || !state.templates.some(t => t.id === s.autoTemplateId && t.active && t.kind === "workshop_tomorrow"))) throw new RequestError("Choose a workshop, active workshop template and configure the Text.lk token first.");
    if (s.autoBooking && (!process.env.TEXTLK_API_TOKEN || !s.workshopIds.length || !state.templates.some(t => t.id === s.autoBookingTemplateId && t.active && t.kind === "workshop_booked"))) throw new RequestError("Choose a workshop, active booking confirmation template and configure the Text.lk token first.");
    if (s.autoAbsent && (!process.env.TEXTLK_API_TOKEN || !s.workshopIds.length || !state.templates.some(t => t.id === s.autoAbsentTemplateId && t.active && t.kind === "workshop_missed"))) throw new RequestError("Choose a workshop, active missed-workshop template and configure the Text.lk token first.");
    if (s.autoApplicationCampaignIds.some(id => !db.campaigns.some(c => c.id === id && c.is_active))) throw new RequestError("A selected intake is no longer active.");
    if (s.autoApplication && (!process.env.TEXTLK_API_TOKEN || !s.autoApplicationCampaignIds.length || !state.templates.some(t => t.id === s.autoApplicationTemplateId && t.active && t.kind === "application_pending"))) throw new RequestError("Choose active intakes and an active application reminder template and configure the Text.lk token first.");
    state.settings = s; delete state.lastAutoScanDay; delete state.lastWorkshopFollowupScanDay; delete state.lastApplicationScanDay; audit(db, user, "SMS_SETTINGS_UPDATED", { sender: s.sender, autoWorkshop: s.autoWorkshop, autoBooking: s.autoBooking, autoAbsent: s.autoAbsent, autoApplication: s.autoApplication, dailyLimit: s.dailyLimit });
    return NextResponse.json({ success: true, message: "SMS settings saved." });
  }
  if (raw.action === "template") {
    const t = z.object({ id: z.string().max(128).optional(), name: z.string().trim().min(1).max(100), kind: kindSchema, body: z.string().min(1).max(1000), language: z.enum(["unspecified", "ta", "en"]).default("unspecified"), active: z.boolean() }).parse(raw.template); validateBody(t.body);
    if (t.kind === "direct" && !templateSupportsKind({ ...t, active: true }, "direct")) throw new RequestError("Direct-number templates cannot use candidate or form variables. Use a complete shared message instead.");
    const existing = t.id && state.templates.find(x => x.id === t.id); if (t.id && !existing) throw new RequestError("Template no longer exists.", 404);
    const usedByAutomation = t.id && (state.settings.autoWorkshop && state.settings.autoTemplateId === t.id || state.settings.autoApplication && state.settings.autoApplicationTemplateId === t.id || state.settings.autoBooking && state.settings.autoBookingTemplateId === t.id || state.settings.autoAbsent && state.settings.autoAbsentTemplateId === t.id);
    if (usedByAutomation && getSession(req)?.role !== "super_admin") throw new RequestError("Only a super admin can edit a template used by an automatic reminder.", 403);
    if (t.id && (state.settings.autoWorkshop && state.settings.autoTemplateId === t.id && (!t.active || t.kind !== "workshop_tomorrow") || state.settings.autoApplication && state.settings.autoApplicationTemplateId === t.id && (!t.active || t.kind !== "application_pending") || state.settings.autoBooking && state.settings.autoBookingTemplateId === t.id && (!t.active || t.kind !== "workshop_booked") || state.settings.autoAbsent && state.settings.autoAbsentTemplateId === t.id && (!t.active || t.kind !== "workshop_missed"))) throw new RequestError("This template is used by an automatic reminder. Change the automation settings first.", 409);
    const saved = { ...t, id: t.id || randomUUID(), updatedAt: new Date().toISOString() };
    if (existing) Object.assign(existing, saved); else state.templates.push(saved);
    audit(db, user, "SMS_TEMPLATE_SAVED", { templateId: saved.id, kind: saved.kind, active: saved.active });
    return NextResponse.json({ success: true, message: "Template saved.", template: saved });
  }
  if (raw.action === "delete_template") {
    const input = z.object({ id: z.string().min(1).max(128), updatedAt: z.string().min(1).max(100) }).parse(raw);
    const index = state.templates.findIndex(t => t.id === input.id), template = state.templates[index];
    if (!template) throw new RequestError("Template no longer exists.", 404);
    if (template.updatedAt !== input.updatedAt) throw new RequestError("Template changed. Reload and review before deleting.", 409);
    if (state.settings.autoWorkshop && state.settings.autoTemplateId === template.id) throw new RequestError("This template is used by automatic workshop reminders. Choose another template in Settings first.", 409);
    if (state.settings.autoApplication && state.settings.autoApplicationTemplateId === template.id) throw new RequestError("This template is used by automatic application reminders. Choose another template in Settings first.", 409);
    if (state.settings.autoBooking && state.settings.autoBookingTemplateId === template.id || state.settings.autoAbsent && state.settings.autoAbsentTemplateId === template.id) throw new RequestError("This template is used by an automatic workshop message. Choose another template in Settings first.", 409);
    if (state.settings.autoTemplateId === template.id) state.settings.autoTemplateId = "";
    state.templates.splice(index, 1);
    if (template.id.startsWith("starter-")) state.deletedDefaultTemplateIds = [...new Set([...(state.deletedDefaultTemplateIds || []), template.id])];
    audit(db, user, "SMS_TEMPLATE_DELETED", { templateId: template.id });
    return NextResponse.json({ success: true, message: "Template deleted. Previously queued messages are unchanged." });
  }
  if (raw.action === "resolve") {
    const input = z.object({ id: z.string().uuid(), outcome: z.enum(["accepted", "failed"]) }).parse(raw);
    const job = state.jobs.find(j => j.id === input.id);
    if (!job || job.status !== "uncertain") throw new RequestError("This message is no longer awaiting review.", 409);
    job.status = input.outcome; job.completedAt = new Date().toISOString();
    job.error = input.outcome === "accepted" ? "Marked accepted by admin after provider review." : "Marked not accepted by admin after provider review.";
    audit(db, user, "SMS_UNCERTAIN_RESOLVED", { jobId: job.id, outcome: input.outcome });
    return NextResponse.json({ success: true, message: "SMS status updated after provider review." });
  }
  if (raw.action === "preview" || raw.action === "queue" || raw.action === "test") {
    const input = selection.parse(raw), expiresAt = raw.action === "preview" ? Date.now() + 10 * 60000 : input.expiresAt || 0;
    if (expiresAt < Date.now() || expiresAt > Date.now() + 10 * 60000) throw new RequestError("Preview expired. Review again.", 409);
    const plan = prepared(db, input, expiresAt), token = previewToken(plan.signed);
    if (raw.action === "preview") return NextResponse.json({ success: true, expiresAt, token, units: plan.units, sender: state.settings.sender, rows: plan.rows.map(r => ({ id: r.candidate.id, name: r.candidate.values.name || "Direct number", phone: r.candidate.phone, body: r.body, encoding: r.encoding, length: r.length, remaining: r.remaining, segments: r.segments, recentContact: recentPhoneContact(state, r.candidate.phone) })) });
    if (!input.token || !safeEqual(input.token, token)) throw new RequestError("Recipients, message or sender changed. Preview again.", 409);
    if (raw.action === "test") {
      const phone = normalizeSmsPhone(z.string().trim().min(1).max(32).parse(raw.testPhone));
      if (!phone) throw new RequestError("Enter a valid Sri Lankan mobile number for the test.");
      const job = queueTestSms(db, phone, plan.rows[0].body);
      audit(db, user, "SMS_TEST_QUEUED", { jobId: job.id, kind: input.kind, units: job.segments });
      return NextResponse.json({ success: true, message: `Test SMS queued to the number ending ${phone.slice(-4)}; ${job.segments} estimated unit(s). Check SMS History for status.`, jobId: job.id });
    }
    const campaignId = randomUUID(); for (const row of plan.rows) queueSms(db, row.candidate, plan.template.body, campaignId, Date.now(), plan.scheduledAt);
    audit(db, user, "SMS_CAMPAIGN_QUEUED", { campaignId, kind: input.kind, recipients: plan.rows.length, units: plan.units });
    return NextResponse.json({ success: true, message: `${plan.rows.length} SMS queued; ${plan.units} estimated units. Provider acceptance is not delivery.`, campaignId });
  }
  throw new RequestError("Unknown SMS action.");
}, true, { submission: true });
