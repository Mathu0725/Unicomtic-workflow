import { randomUUID } from "node:crypto";
import { storageMode, transaction } from "../data/repository";
import { createAdminClient } from "../supabase/admin";
import { autoCampaignExists, autoCompletionKey, available, isOneOffAutomaticCampaign, previewToken, queueSms, recentPhoneContact, renderSms, smsCandidates, smsExpiry, smsRetentionMs, smsState, sriLankaDay } from "./core";
import type { SmsState } from "./types";
import { AppError } from "../errors/app-error";

export function smsTickRequired(state: SmsState | null | undefined, now = Date.now(), dispatchEnabled = true) {
  if (!state) return false;
  if (!Array.isArray(state.jobs) || !Array.isArray(state.templates) || !state.settings) return true;
  if (state.jobs.some(job => !["queued", "sending"].includes(job.status) && Date.parse(job.createdAt) <= now - smsRetentionMs)) return true;
  if (state.jobs.some(job => job.status === "sending" && (dispatchEnabled || Date.parse(job.leaseUntil || "") <= now) || job.status === "queued" && (smsExpiry(job) <= now || (dispatchEnabled && !(state.pausedCampaignIds || []).includes(job.campaignId) && (!job.scheduledAt || Date.parse(job.scheduledAt) <= now) && (!state.providerRetryAt || Date.parse(state.providerRetryAt) <= now))))) return true;
  if (!dispatchEnabled) return false;
  const settings = state.settings;
  const workshopDue = Boolean(settings.autoWorkshop && settings.sender && settings.workshopIds?.length && settings.autoTemplateId &&
    state.templates.some(t => t.id === settings.autoTemplateId && t.kind === "workshop_tomorrow" && t.active) &&
    state.lastAutoScanDay !== sriLankaDay(now) && new Date(now + 19800000).toISOString().slice(11, 16) >= settings.autoTime);
  const applicationDue = Boolean(settings.autoApplication && settings.sender && settings.autoApplicationCampaignIds?.length && settings.autoApplicationTemplateId &&
    state.templates.some(t => t.id === settings.autoApplicationTemplateId && t.kind === "application_pending" && t.active) &&
    state.lastApplicationScanDay !== sriLankaDay(now) && new Date(now + 19800000).toISOString().slice(11, 16) >= (settings.autoApplicationTime || "17:00"));
  const followupDue = Boolean(settings.sender && settings.workshopIds?.length && state.lastWorkshopFollowupScanDay !== sriLankaDay(now) && new Date(now + 19800000).toISOString().slice(11, 16) >= settings.autoTime &&
    (settings.autoBooking && state.templates.some(t => t.id === settings.autoBookingTemplateId && t.kind === "workshop_booked" && t.active) || settings.autoAbsent && state.templates.some(t => t.id === settings.autoAbsentTemplateId && t.kind === "workshop_missed" && t.active)));
  return workshopDue || applicationDue || followupDue;
}

// Read only the SMS section when the shared worker is idle. Loading the full
// admissions snapshot every minute would undo the existing egress fast path.
export async function smsWorkerHasWork(now = Date.now()) {
  if (storageMode() !== "supabase") return true;
  try {
    const { data, error } = await createAdminClient().from("platform_state").select("sms:data->sms").eq("id", "admissions").maybeSingle();
    if (error || !data) throw new Error("SMS queue read failed");
    return smsTickRequired((data as unknown as { sms?: SmsState | null }).sms, now, Boolean(process.env.TEXTLK_API_TOKEN));
  } catch { throw new AppError("DATABASE_UNAVAILABLE", "Could not check the SMS queue. The scheduler will retry.", 503, {}, true, "retry"); }
}

export async function runSmsQueue(limit = 25, now = Date.now()) {
  const token = process.env.TEXTLK_API_TOKEN;
  // Allow multiple slow provider/database round trips while leaving time for
  // email and sheet work in the shared scheduler invocation.
  const deadline = Date.now() + 25000;
  await transaction(db => {
    const state = smsState(db);
    for (const job of state.jobs) if (job.status === "queued" && smsExpiry(job) <= now) { job.status = "expired"; job.completedAt = new Date(now).toISOString(); job.error = "Message expired before it could be sent."; }
    for (const job of state.jobs) if (job.status === "sending" && Date.parse(job.leaseUntil || "") < now) { job.status = "uncertain"; job.error = "Worker interrupted; check Text.lk before sending again."; }
    const retainedKeys = new Set(state.autoCompletionKeys || []);
    state.jobs = state.jobs.filter(job => {
      const createdAt = Date.parse(job.createdAt);
      if (["queued", "sending"].includes(job.status) || !Number.isFinite(createdAt) || createdAt > now - smsRetentionMs) return true;
      if (isOneOffAutomaticCampaign(job.campaignId)) retainedKeys.add(autoCompletionKey(job.campaignId));
      return false;
    });
    if (retainedKeys.size) state.autoCompletionKeys = [...retainedKeys];
    if (state.pausedCampaignIds?.length) { const campaigns = new Set(state.jobs.map(job => job.campaignId)); state.pausedCampaignIds = state.pausedCampaignIds.filter(id => campaigns.has(id)); }
    if (!token) return;
    state.lastWorkerAt = new Date(now).toISOString();
    const settings = state.settings, template = state.templates.find(t => t.id === settings.autoTemplateId && t.kind === "workshop_tomorrow" && t.active);
    const local = new Date(now + 19800000), clock = local.toISOString().slice(11, 16);
    if (settings.autoWorkshop && settings.sender && template && clock >= settings.autoTime && state.lastAutoScanDay !== sriLankaDay(now)) {
      const scheduledAt = Date.parse(`${sriLankaDay(now)}T${settings.autoTime}:00+05:30`);
      for (const candidate of smsCandidates(db, "workshop_tomorrow", now)) {
        const booking = db.workshopBookings.find(b => b.id === candidate.bookingId);
        const campaignId = `auto:${sriLankaDay(now)}:${candidate.bookingId}`;
        if (!booking || !settings.workshopIds.includes(booking.workshop_id) || Date.parse(booking.created_at) > scheduledAt || state.jobs.some(j => j.campaignId === campaignId) || available(db, candidate, now)) continue;
        try { queueSms(db, candidate, template.body, campaignId, now); } catch (error) {
          state.jobs.push({ id: randomUUID(), campaignId, kind: candidate.kind, candidateId: candidate.id, studentId: candidate.studentId, registrationId: candidate.registrationId, phone: candidate.phone, sender: settings.sender, body: "", templateBody: template.body, segments: 0, createdAt: new Date(now).toISOString(), status: "skipped", error: error instanceof Error ? error.message : "Could not prepare automatic reminder. Review template and unit limit." });
        }
      }
      state.lastAutoScanDay = sriLankaDay(now);
    }
    if (settings.sender && settings.workshopIds.length && clock >= settings.autoTime && state.lastWorkshopFollowupScanDay !== sriLankaDay(now)) {
      const actions = [
        { enabled: settings.autoBooking, kind: "workshop_booked" as const, templateId: settings.autoBookingTemplateId, prefix: "auto-booked" },
        { enabled: settings.autoAbsent, kind: "workshop_missed" as const, templateId: settings.autoAbsentTemplateId, prefix: "auto-absent" },
      ];
      let scanned = false;
      for (const action of actions) {
        const followupTemplate = state.templates.find(t => t.id === action.templateId && t.kind === action.kind && t.active);
        if (!action.enabled || !followupTemplate) continue;
        scanned = true;
        for (const candidate of smsCandidates(db, action.kind, now)) {
          const campaignId = `${action.prefix}:${candidate.bookingId}`;
          const workshop = db.workshops.find(w => w.id === candidate.workshopId);
          if (!candidate.workshopId || !settings.workshopIds.includes(candidate.workshopId) || action.kind === "workshop_booked" && (!workshop?.is_active || !candidate.workshopStart || Date.parse(candidate.workshopStart) <= now) || action.kind === "workshop_missed" && (!workshop || Date.parse(workshop.end_time) < now - 7 * 86400000) || autoCampaignExists(state, campaignId) || available(db, candidate, now) || recentPhoneContact(state, candidate.phone, now)) continue;
          try { queueSms(db, candidate, followupTemplate.body, campaignId, now); } catch (error) {
            state.jobs.push({ id: randomUUID(), campaignId, kind: candidate.kind, candidateId: candidate.id, studentId: candidate.studentId, registrationId: candidate.registrationId, phone: candidate.phone, sender: settings.sender, body: "", templateBody: followupTemplate.body, segments: 0, createdAt: new Date(now).toISOString(), status: "skipped", error: error instanceof Error ? error.message : "Could not prepare automatic reminder." });
          }
        }
      }
      if (scanned) state.lastWorkshopFollowupScanDay = sriLankaDay(now);
    }
    const applicationTemplate = state.templates.find(t => t.id === settings.autoApplicationTemplateId && t.kind === "application_pending" && t.active);
    if (settings.autoApplication && settings.sender && applicationTemplate && settings.autoApplicationCampaignIds?.length && clock >= (settings.autoApplicationTime || "17:00") && state.lastApplicationScanDay !== sriLankaDay(now)) {
      const cutoff = now - (settings.autoApplicationDays || 7) * 86400000;
      for (const candidate of smsCandidates(db, "application_pending", now)) {
        const campaignId = `auto-application:${candidate.registrationId}`;
        if (!settings.autoApplicationCampaignIds.includes(candidate.campaignId) || !Number.isFinite(Date.parse(candidate.registeredAt)) || Date.parse(candidate.registeredAt) > cutoff || autoCampaignExists(state, campaignId) || available(db, candidate, now) || recentPhoneContact(state, candidate.phone, now)) continue;
        try { queueSms(db, candidate, applicationTemplate.body, campaignId, now); } catch (error) {
          state.jobs.push({ id: randomUUID(), campaignId, kind: candidate.kind, candidateId: candidate.id, studentId: candidate.studentId, registrationId: candidate.registrationId, phone: candidate.phone, sender: settings.sender, body: "", templateBody: applicationTemplate.body, segments: 0, createdAt: new Date(now).toISOString(), status: "skipped", error: error instanceof Error ? error.message : "Could not prepare automatic reminder." });
        }
      }
      state.lastApplicationScanDay = sriLankaDay(now);
    }
  }, { maxConflictRetries: 8 });
  if (!token) return { processed: 0 };
  let processed = 0;
  // Leave time in the shared invocation for email and sheet processing.
  while (processed < limit && Date.now() < deadline) {
    const claim = await transaction(db => {
      const state = smsState(db), job = state.jobs.find(j => j.status === "queued" && !(state.pausedCampaignIds || []).includes(j.campaignId) && (!j.scheduledAt || Date.parse(j.scheduledAt) <= Date.now()));
      if (!job) return undefined;
      if (smsExpiry(job) <= Date.now()) { job.status = "expired"; job.completedAt = new Date().toISOString(); job.error = "Message expired before it could be sent."; return { skipped: true }; }
      if (state.providerRetryAt && Date.parse(state.providerRetryAt) > Date.now()) return undefined;
      if (job.kind !== "direct") {
        const candidate = smsCandidates(db, job.kind).find(c => c.id === job.candidateId);
        let current = "";
        try { if (candidate) current = renderSms(job.templateBody, candidate); } catch { /* stale template variables */ }
        const workshop = candidate?.workshopId && db.workshops.find(w => w.id === candidate.workshopId);
        const staleBookingConfirmation = job.campaignId.startsWith("auto-booked:") && (!workshop || !workshop.is_active || Date.parse(workshop.start_time) <= Date.now());
        const staleAbsenceFollowup = job.campaignId.startsWith("auto-absent:") && (!workshop || Date.parse(workshop.end_time) < Date.now() - 7 * 86400000);
        if (!candidate || staleBookingConfirmation || staleAbsenceFollowup || candidate.phone !== job.phone || current !== job.body || job.contextHash !== previewToken(candidate.values)) { job.status = "skipped"; job.error = "Candidate, booking, form link, or message details changed. Review before sending again."; return { skipped: true }; }
      }
      const attempted = state.jobs.filter(j => j.id !== job.id && ["sending", "accepted", "uncertain"].includes(j.status) && j.attemptedAt && sriLankaDay(Date.parse(j.attemptedAt)) === sriLankaDay(Date.now())).reduce((total, j) => total + j.segments, 0);
      if (attempted + job.segments > state.settings.dailyLimit) return undefined;
      job.attemptedAt = new Date().toISOString();
      job.status = "sending"; job.leaseUntil = new Date(Date.now() + 120000).toISOString();
      return { skipped: false, job: { ...job } };
    }, { maxConflictRetries: 8 });
    if (!claim) break;
    processed++;
    if (claim.skipped || !claim.job) continue;
    const job = claim.job; let status: "accepted" | "failed" | "uncertain" = "uncertain", providerId = "", error = "Provider response could not be confirmed; check Text.lk before sending again.", stopDispatch = false;
    try {
      const res = await fetch("https://app.text.lk/api/v3/sms/send", { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify({ recipient: job.phone, sender_id: job.sender, type: "plain", message: job.body }), signal: AbortSignal.timeout(15000), redirect: "error" });
      const result = await res.json().catch(() => null);
      if ([401, 403, 429].includes(res.status) || res.status >= 500) stopDispatch = true;
      if (res.ok && (result?.status === true || result?.status === "success")) { status = "accepted"; providerId = String(result?.data?.uid || result?.data?.sms_id || "").slice(0, 200); error = ""; }
      else if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429 || res.ok && (result?.status === false || result?.status === "error")) { status = "failed"; error = "Text.lk rejected this request. Check sender, account balance and recipient."; }
    } catch { /* Network errors may have occurred after acceptance. */ }
    await transaction(db => { const state = smsState(db), saved = state.jobs.find(j => j.id === job.id); if (saved?.status !== "sending" || saved.leaseUntil !== job.leaseUntil) return; saved.status = status; saved.error = error || undefined; saved.providerId = providerId || undefined; saved.completedAt = new Date().toISOString(); delete saved.leaseUntil; if (stopDispatch || status === "uncertain") state.providerRetryAt = new Date(Date.now() + 15 * 60000).toISOString(); }, { maxConflictRetries: 8 });
    if (stopDispatch || status === "uncertain") break;
  }
  return { processed };
}
