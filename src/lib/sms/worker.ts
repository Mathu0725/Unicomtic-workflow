import { randomUUID } from "node:crypto";
import { storageMode, transaction } from "../data/repository";
import { createAdminClient } from "../supabase/admin";
import { available, previewToken, queueSms, renderSms, smsCandidates, smsState, sriLankaDay } from "./core";
import type { SmsState } from "./types";

export function smsTickRequired(state: SmsState | null | undefined, now = Date.now()) {
  if (!state) return false;
  if (!Array.isArray(state.jobs) || !Array.isArray(state.templates) || !state.settings) return true;
  if (state.jobs.some(job => job.status === "queued" || job.status === "sending")) return true;
  const settings = state.settings;
  return Boolean(settings.autoWorkshop && settings.sender && settings.workshopIds?.length && settings.autoTemplateId &&
    state.templates.some(t => t.id === settings.autoTemplateId && t.kind === "workshop_tomorrow" && t.active) &&
    state.lastAutoScanDay !== sriLankaDay(now) && new Date(now + 19800000).toISOString().slice(11, 16) >= settings.autoTime);
}

// Read only the SMS section when the shared worker is idle. Loading the full
// admissions snapshot every minute would undo the existing egress fast path.
export async function smsWorkerHasWork(now = Date.now()) {
  if (storageMode() !== "supabase") return true;
  try {
    const { data, error } = await createAdminClient().from("platform_state").select("sms:data->sms").eq("id", "admissions").maybeSingle();
    if (error || !data) return true;
    return smsTickRequired((data as unknown as { sms?: SmsState | null }).sms, now);
  } catch { return true; }
}

export async function runSmsQueue(limit = 25, now = Date.now()) {
  const token = process.env.TEXTLK_API_TOKEN;
  if (!token) return { processed: 0 };
  const deadline = Date.now() + 10000;
  await transaction(db => {
    const state = smsState(db);
    for (const job of state.jobs) if (job.status === "sending" && Date.parse(job.leaseUntil || "") < now) { job.status = "uncertain"; job.error = "Worker interrupted; check Text.lk before sending again."; }
    const settings = state.settings, template = state.templates.find(t => t.id === settings.autoTemplateId && t.kind === "workshop_tomorrow" && t.active);
    const local = new Date(now + 19800000), clock = local.toISOString().slice(11, 16);
    if (!settings.autoWorkshop || !settings.sender || !template || clock < settings.autoTime || state.lastAutoScanDay === sriLankaDay(now)) return;
    const scheduledAt = Date.parse(`${sriLankaDay(now)}T${settings.autoTime}:00+05:30`);
    for (const candidate of smsCandidates(db, "workshop_tomorrow", now)) {
      const booking = db.workshopBookings.find(b => b.id === candidate.bookingId);
      const campaignId = `auto:${sriLankaDay(now)}:${candidate.bookingId}`;
      if (!booking || !settings.workshopIds.includes(booking.workshop_id) || Date.parse(booking.created_at) > scheduledAt || state.jobs.some(j => j.campaignId === campaignId) || available(db, candidate, now)) continue;
      try { queueSms(db, candidate, template.body, campaignId, now); } catch (error) {
        state.jobs.push({ id: randomUUID(), campaignId, kind: candidate.kind, candidateId: candidate.id, phone: candidate.phone, sender: settings.sender, body: "", templateBody: template.body, segments: 0, createdAt: new Date(now).toISOString(), status: "skipped", error: error instanceof Error ? error.message : "Could not prepare automatic reminder. Review template and unit limit." });
      }
    }
    state.lastAutoScanDay = sriLankaDay(now);
  }, { maxConflictRetries: 8 });
  let processed = 0;
  // Leave time in the shared invocation for email and sheet processing.
  while (processed < limit && Date.now() < deadline) {
    const claim = await transaction(db => {
      const state = smsState(db), job = state.jobs.find(j => j.status === "queued");
      if (!job) return undefined;
      if (job.kind !== "direct") {
        const candidate = smsCandidates(db, job.kind).find(c => c.id === job.candidateId);
        let current = "";
        try { if (candidate) current = renderSms(job.templateBody, candidate); } catch { /* stale template variables */ }
        if (!candidate || candidate.phone !== job.phone || current !== job.body || job.contextHash !== previewToken(candidate.values)) { job.status = "skipped"; job.error = "Candidate, booking, form link, or message details changed. Review before sending again."; return { skipped: true }; }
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
    const job = claim.job; let status: "accepted" | "failed" | "uncertain" = "uncertain", providerId = "", error = "Provider response could not be confirmed; check Text.lk before sending again.";
    try {
      const res = await fetch("https://app.text.lk/api/v3/sms/send", { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify({ recipient: job.phone, sender_id: job.sender, type: "plain", message: job.body }), signal: AbortSignal.timeout(15000), redirect: "error" });
      const result = await res.json().catch(() => null);
      if (res.ok && (result?.status === true || result?.status === "success")) { status = "accepted"; providerId = String(result?.data?.uid || result?.data?.sms_id || "").slice(0, 200); error = ""; }
      else if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429 || res.ok && (result?.status === false || result?.status === "error")) { status = "failed"; error = "Text.lk rejected this request. Check sender, account balance and recipient."; }
    } catch { /* Network errors may have occurred after acceptance. */ }
    await transaction(db => { const saved = smsState(db).jobs.find(j => j.id === job.id); if (saved?.status !== "sending" || saved.leaseUntil !== job.leaseUntil) return; saved.status = status; saved.error = error || undefined; saved.providerId = providerId || undefined; saved.completedAt = new Date().toISOString(); delete saved.leaseUntil; }, { maxConflictRetries: 8 });
  }
  return { processed };
}
