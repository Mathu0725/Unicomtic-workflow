import { createHash, createHmac, randomUUID } from "node:crypto";
import type { DatabaseStore } from "../data/store";
import { reminderCohorts } from "../reminders/eligibility";
import { emailCandidateResolver } from "../email/candidates";
import { formAvailabilityProblem } from "../forms/field-rules";
import { formForShortCode, shortFormCode } from "../forms/short-link";
import { workshopValues } from "../workshops/confirmation";
import { appSecret } from "../security/secrets";
import { RequestError } from "../http";
import type { SmsKind, SmsState, SmsJob } from "./types";
import { smsSegments } from "./segments";
import { normalizeSmsPhone } from "./phone";
export { smsSegments } from "./segments";
export { normalizeSmsPhone } from "./phone";

export const smsKinds = ["application_pending", "workshop_unbooked", "workshop_booked", "attendance_pending", "workshop_missed", "workshop_tomorrow", "direct"] as const;
export const variables = ["name", "reference", "intake", "application_link", "workshop_booking_link", "workshop_name", "workshop_date", "workshop_time", "venue", "address", "maps_link"] as const;
export function smsState(db: DatabaseStore): SmsState {
  const updatedAt = "1970-01-01T00:00:00.000Z";
  const state = db.sms ||= { settings: { sender: "", dailyLimit: 500, autoWorkshop: false, autoTime: "17:00", autoTemplateId: "", workshopIds: [] }, templates: [
    { id: "starter-application", name: "Complete your application", kind: "application_pending", body: "Hi {{name}}, please complete your application: {{application_link}} - Unicom TIC", active: true, updatedAt },
    { id: "starter-booking", name: "Book your workshop", kind: "workshop_unbooked", body: "Hi {{name}}, please book your workshop: {{workshop_booking_link}} - Unicom TIC", active: true, updatedAt },
    { id: "starter-booked", name: "Workshop booking reminder", kind: "workshop_booked", body: "Hi {{name}}, your {{workshop_name}} is on {{workshop_date}} at {{workshop_time}}, {{venue}}. - Unicom TIC", active: true, updatedAt },
    { id: "starter-attendance-review", name: "Workshop attendance follow-up", kind: "attendance_pending", body: "Hi {{name}}, please contact Unicom TIC about {{workshop_name}} on {{workshop_date}}.", active: true, updatedAt },
    { id: "starter-absent", name: "Missed workshop follow-up", kind: "workshop_missed", body: "Hi {{name}}, our records show you missed {{workshop_name}}. Please contact Unicom TIC about the next session.", active: true, updatedAt },
    { id: "starter-tomorrow", name: "Workshop tomorrow", kind: "workshop_tomorrow", body: "Hi {{name}}, reminder: {{workshop_name}} is on {{workshop_date}} at {{venue}}. - Unicom TIC", active: true, updatedAt },
  ], jobs: [] };
  // Existing installations also receive the new starter templates without
  // replacing an edited or archived starter.
  const additional: SmsState["templates"] = [
    { id: "starter-booked", name: "Workshop booking reminder", kind: "workshop_booked", body: "Hi {{name}}, your {{workshop_name}} is on {{workshop_date}} at {{workshop_time}}, {{venue}}. - Unicom TIC", active: true, updatedAt },
    { id: "starter-attendance-review", name: "Workshop attendance follow-up", kind: "attendance_pending", body: "Hi {{name}}, please contact Unicom TIC about {{workshop_name}} on {{workshop_date}}.", active: true, updatedAt },
  ];
  for (const template of additional) if (!state.deletedDefaultTemplateIds?.includes(template.id) && !state.templates.some(t => t.id === template.id)) state.templates.push(template);
  return state;
}
export function validateBody(body: string) {
  if (!body.trim() || body.length > 1000) throw new RequestError("Message must contain 1–1000 characters.");
  const keys = [...body.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map(m => m[1]);
  if (keys.some(key => !variables.includes(key as typeof variables[number])) || /\{\{|\}\}/.test(body.replace(/\{\{\s*\w+\s*\}\}/g, ""))) throw new RequestError("Message contains an unknown or malformed variable.");
}
const day = (ms: number) => new Date(ms + 19800000).toISOString().slice(0, 10);
export const sriLankaDay = day;
export const smsRetentionMs = 90 * 86400000;
/** Keep only a one-way marker so deleting history cannot re-enable one-off automations. */
export function autoCompletionKey(campaignId: string) { return createHash("sha256").update(`sms-automation-v1:${campaignId}`).digest("hex"); }
export function isOneOffAutomaticCampaign(campaignId: string) { return /^(?:auto-application|auto-booked|auto-absent):/.test(campaignId); }
export function autoCampaignExists(state: SmsState, campaignId: string) { return state.jobs.some(j => j.campaignId === campaignId) || (state.autoCompletionKeys || []).includes(autoCompletionKey(campaignId)); }
export function unitsReservedToday(state: SmsState, now = Date.now()) {
  return state.jobs.filter(j => !["failed", "skipped", "cancelled", "expired"].includes(j.status) && day(Date.parse(j.attemptedAt || j.scheduledAt || j.createdAt)) === day(now)).reduce((n, j) => n + j.segments, 0);
}
function link(db: DatabaseStore, campaignId: string, type: "application" | "workshop_rsvp") {
  const forms = db.customForms.filter(f => f.type === type && f.campaign_id === campaignId && !formAvailabilityProblem(f) && (type !== "application" || f.application_mode === "open"));
  if (forms.length !== 1) return "";
  const base = process.env.NEXT_PUBLIC_APP_URL || "";
  try { const url = new URL(base); if (!["https:", ...(process.env.NODE_ENV === "production" ? [] : ["http:"])].includes(url.protocol) || url.username || url.password) return ""; const form = forms[0], code = shortFormCode(form.id), long = new URL(`/form/${encodeURIComponent(form.slug)}`, url).href, short = new URL(`/s/${code}`, url).href; return formForShortCode(db.customForms, code)?.id === form.id && short.length < long.length ? short : long; } catch { return ""; }
}
export type SmsCandidate = { id: string; kind: SmsKind; registrationId: string; studentId: string; campaignId: string; bookingId?: string; workshopId?: string; workshopStart?: string; phone: string; district: string; registeredAt: string; values: Record<string, string> };
export function smsCandidates(db: DatabaseStore, kind: SmsKind, now = Date.now()): SmsCandidate[] {
  if (kind === "direct") return [];
  const base = reminderCohorts(db, now).candidates.filter(c => c.kind === kind);
  if (["workshop_tomorrow", "workshop_booked", "attendance_pending", "workshop_missed"].includes(kind)) {
    return db.workshopBookings.flatMap(b => {
      const w = db.workshops.find(x => x.id === b.workshop_id), s = db.students.find(x => x.id === b.student_id), reg = db.registrations.find(x => x.id === b.registration_id), campaign = db.campaigns.find(x => x.id === reg?.campaign_id && x.is_active);
      if (!w || !s || !reg || !campaign || b.status !== "confirmed" || reg.status === "cancelled" || !Number.isFinite(Date.parse(w.start_time)) || !Number.isFinite(Date.parse(w.end_time))) return [];
      const attendance = db.attendance.find(a => a.workshop_id === w.id && a.student_id === s.id);
      if (kind === "workshop_tomorrow" && (!w.is_active || day(Date.parse(w.start_time)) !== day(now + 86400000))) return [];
      if (kind === "attendance_pending" && (Date.parse(w.end_time) > now || attendance)) return [];
      if (kind === "workshop_missed" && (Date.parse(w.end_time) > now || attendance?.status !== "absent")) return [];
      const v = workshopValues(w);
      return [{ id: `${kind}:${b.id}`, kind, registrationId: reg.id, studentId: s.id, campaignId: reg.campaign_id, bookingId: b.id, workshopId: w.id, workshopStart: w.start_time, phone: normalizeSmsPhone(s.phone), district: s.district, registeredAt: reg.created_at, values: { name: s.full_name, reference: reg.reference_no, intake: campaign.title, application_link: "", workshop_booking_link: link(db, reg.campaign_id, "workshop_rsvp"), workshop_name: w.title, workshop_date: v.date, workshop_time: v.startTime, venue: w.venue, address: w.address || "", maps_link: w.google_maps_url || "" } }];
    });
  }
  const resolveEmail = kind === "workshop_unbooked" ? emailCandidateResolver(db) : undefined;
  const invited = new Set(kind === "workshop_unbooked" ? db.outbox.flatMap(job => {
    if (job.type !== "email" || job.status !== "sent" || job.payload.templateId !== "workshop_invitation" || job.payload.notificationEvent === "manual_test") return [];
    const candidate = resolveEmail?.(job);
    return candidate ? [`${candidate.campaignId}:${candidate.studentId}`] : [];
  }) : []);
  return base.flatMap(c => {
    if (kind === "workshop_unbooked" && !invited.has(`${c.campaignId}:${c.studentId}`)) return [];
    const s = db.students.find(x => x.id === c.studentId); if (!s) return [];
    return [{ id: c.id, kind, registrationId: c.registrationId, studentId: c.studentId, campaignId: c.campaignId, bookingId: c.bookingId, phone: normalizeSmsPhone(s.phone), district: s.district, registeredAt: c.registeredAt, values: { name: c.name, reference: c.reference, intake: c.intake, application_link: link(db, c.campaignId, "application"), workshop_booking_link: link(db, c.campaignId, "workshop_rsvp"), workshop_name: c.workshop, workshop_date: c.date, workshop_time: "", venue: c.venue, address: "", maps_link: "" } }];
  });
}
export function renderSms(body: string, c: SmsCandidate) {
  validateBody(body);
  return body.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, key: string) => { const value = c.values[key]; if (!value) throw new RequestError(`Missing value: ${key}.`); return value; });
}
export function available(db: DatabaseStore, candidate: SmsCandidate, now = Date.now()) {
  if (!candidate.phone) return "Invalid Sri Lankan mobile number";
  const existing = smsState(db).jobs.some(j => j.candidateId === candidate.id && (["queued", "sending", "uncertain"].includes(j.status) || j.status === "accepted" && now - Date.parse(j.completedAt || j.createdAt) < 86400000));
  return existing ? "Already queued or contacted within 24 hours" : "";
}
/** An advisory across reminder types; test SMS are deliberately excluded. */
export function recentPhoneContact(state: SmsState, phone: string, now = Date.now()) {
  const windowMs = (state.settings.duplicateHours ?? 24) * 3600000;
  if (!windowMs) return false;
  return state.jobs.some(j => !j.isTest && j.phone === phone && ["queued", "sending", "accepted", "uncertain"].includes(j.status) && now - Date.parse(j.attemptedAt || j.createdAt) < windowMs);
}
export function smsExpiry(job: Pick<SmsJob, "createdAt" | "expiresAt" | "kind">) {
  if (job.expiresAt) return Date.parse(job.expiresAt);
  const created = Date.parse(job.createdAt);
  // Legacy queued jobs also expire; workshop-tomorrow messages must leave on the reminder day.
  return job.kind === "workshop_tomorrow" ? Math.min(created + 86400000, Date.parse(`${day(created)}T00:00:00+05:30`) + 86400000) : created + 86400000;
}
export function previewToken(value: unknown) { return createHmac("sha256", appSecret()).update(JSON.stringify(value)).digest("hex"); }
export function queueSms(db: DatabaseStore, candidate: SmsCandidate, body: string, campaignId: string, now = Date.now(), scheduledAt?: number): SmsJob {
  const state = smsState(db), text = renderSms(body, candidate), segments = smsSegments(text).segments;
  if (segments > 6) throw new RequestError("A message exceeds the 6 segment limit.");
  const used = unitsReservedToday(state, scheduledAt || now);
  if (used + segments > state.settings.dailyLimit) throw new RequestError("The daily SMS unit limit would be exceeded.");
  const createdAt = new Date(now).toISOString();
  const scheduled = scheduledAt ? new Date(scheduledAt).toISOString() : undefined;
  const job: SmsJob = { id: randomUUID(), campaignId, kind: candidate.kind, candidateId: candidate.id, studentId: candidate.studentId || undefined, registrationId: candidate.registrationId || undefined, phone: candidate.phone, body: text, templateBody: body, contextHash: previewToken(candidate.values), sender: state.settings.sender, segments, createdAt, scheduledAt: scheduled, expiresAt: new Date(smsExpiry({ createdAt: scheduled || createdAt, kind: candidate.kind })).toISOString(), status: "queued" };
  state.jobs.push(job); return job;
}
/** Queue the exact previewed content as an independent test, without marking a candidate contacted. */
export function queueTestSms(db: DatabaseStore, phone: string, text: string, now = Date.now()): SmsJob {
  const state = smsState(db), segments = smsSegments(text).segments;
  if (!phone || !text || segments > 6) throw new RequestError("Review the test number and message.");
  if (unitsReservedToday(state, now) + segments > state.settings.dailyLimit) throw new RequestError("The daily SMS unit limit would be exceeded by the test.");
  const id = randomUUID();
  const job: SmsJob = { id, campaignId: `test:${id}`, kind: "direct", candidateId: `test:${id}`, phone, body: text, templateBody: text, sender: state.settings.sender, segments, createdAt: new Date(now).toISOString(), expiresAt: new Date(now + 86400000).toISOString(), status: "queued", isTest: true };
  state.jobs.push(job); return job;
}
