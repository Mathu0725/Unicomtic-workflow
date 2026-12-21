import { randomUUID } from "node:crypto";
import type { DatabaseStore, Registration, Student } from "../data/store";
import type { WorkshopBooking } from "../data/types";
import { normalizeSmsPhone } from "../sms/phone";
import { hasWhatsAppConsent, whatsAppState } from "./consent";
import type { WhatsAppAutomationConfig, WhatsAppAutomationField, WhatsAppAutomationJob, WhatsAppAutomationKind, WhatsAppState } from "./types";

export const AUTOMATION_KINDS: WhatsAppAutomationKind[] = ["registration_confirmation", "application_reminder", "workshop_confirmation", "workshop_reminder"];
export const AUTOMATION_FIELDS: WhatsAppAutomationField[] = ["name", "reference", "intake", "workshop", "workshop_date", "workshop_time", "venue"];
export function allowedFields(kind: WhatsAppAutomationKind) { return kind.startsWith("workshop_") ? AUTOMATION_FIELDS : AUTOMATION_FIELDS.slice(0, 3); }

/** Small projected timestamp lets an idle Supabase worker skip the full snapshot. */
export function updateAutomationNextRun(state: WhatsAppState) {
  const retry = Date.parse(state.automationRetryAt || "");
  const times = (state.automationJobs || []).flatMap(job => {
    if (job.status === "waiting_consent") return [Date.parse(job.expiresAt)];
    if (job.status === "queued") return [Math.max(Date.parse(job.dueAt), Number.isFinite(retry) ? retry : 0)];
    if (job.status === "sending") return [Date.parse(job.attemptedAt || job.createdAt) + 120000];
    return [];
  }).filter(Number.isFinite);
  if (times.length) state.automationNextRun = new Date(times.reduce((earliest, time) => Math.min(earliest, time), Infinity)).toISOString();
  else delete state.automationNextRun;
}

function confirmedForStudent(state: WhatsAppState, studentId: string, phone: string) {
  const contacts = state.contacts.filter(contact => contact.phone === phone);
  if (contacts.length !== 1) return false;
  const latest = state.consentEvents.findLast(event => event.phone === phone && event.scope === "updates" && event.action !== "requested");
  return latest?.action === "confirmed" && latest.studentId === studentId && hasWhatsAppConsent(state, phone, "updates", contacts[0].bsuid);
}

function enqueue(db: DatabaseStore, kind: WhatsAppAutomationKind, student: Student, reg: Registration, booking?: WorkshopBooking) {
  const state = db.whatsapp, config = state?.automationSettings?.[kind];
  if (!state || !config?.enabled) return;
  const createdAt = booking?.created_at || reg.created_at, created = Date.parse(createdAt), enabledAt = Date.parse(config.enabledAt);
  if (!Number.isFinite(created) || !Number.isFinite(enabledAt) || created < enabledAt) return;
  const phone = normalizeSmsPhone(student.whatsapp || "");
  if (!phone || db.students.filter(item => normalizeSmsPhone(item.whatsapp || "") === phone).length !== 1) return;
  const key = `${kind}:${booking?.id || reg.id}`;
  if ((state.automationJobs || []).some(job => job.key === key)) return;
  let due = created;
  let workshopStartAt: string | undefined;
  if (kind === "application_reminder") due += config.days * 86400000;
  if (kind === "workshop_reminder") {
    const workshop = db.workshops.find(item => item.id === booking?.workshop_id);
    workshopStartAt = workshop?.start_time;
    due = Date.parse(workshop?.start_time || "") - config.days * 86400000;
    if (!Number.isFinite(due) || due <= created) return;
  }
  const job: WhatsAppAutomationJob = { id: randomUUID(), key, kind, revision: config.revision, studentId: student.id, registrationId: reg.id, bookingId: booking?.id, phone, dueAt: new Date(due).toISOString(), expiresAt: new Date(due + 48 * 3600000).toISOString(), createdAt, workshopStartAt, status: confirmedForStudent(state, student.id, phone) ? "queued" : "waiting_consent" };
  (state.automationJobs ||= []).push(job);
  updateAutomationNextRun(state);
}

export function queueWhatsAppRegistration(db: DatabaseStore, student: Student, registration: Registration) {
  enqueue(db, "registration_confirmation", student, registration);
  enqueue(db, "application_reminder", student, registration);
}
export function queueWhatsAppBooking(db: DatabaseStore, student: Student, registration: Registration, booking: WorkshopBooking) {
  enqueue(db, "workshop_confirmation", student, registration, booking);
  enqueue(db, "workshop_reminder", student, registration, booking);
}

export function wakeWhatsAppConsentJobs(state: WhatsAppState, phone: string, now = Date.now()) {
  for (const job of state.automationJobs || []) {
    if (job.phone !== phone || job.status !== "waiting_consent") continue;
    if (Date.parse(job.expiresAt) <= now) { job.status = "skipped"; job.reason = "Consent was not confirmed before this message expired."; }
    else if (confirmedForStudent(state, job.studentId, phone)) job.status = "queued";
  }
  updateAutomationNextRun(state);
}

/** Rechecked before claim and immediately before the provider call. */
export function automationCandidate(db: DatabaseStore, job: WhatsAppAutomationJob, now = Date.now()): { config: WhatsAppAutomationConfig; values: Record<WhatsAppAutomationField, string> } | undefined {
  const state = whatsAppState(db), config = state.automationSettings?.[job.kind];
  const student = db.students.find(item => item.id === job.studentId), reg = db.registrations.find(item => item.id === job.registrationId && item.student_id === job.studentId);
  if (!config?.enabled || config.revision !== job.revision || !student || !reg || reg.status === "cancelled" || Date.parse(job.expiresAt) <= now || normalizeSmsPhone(student.whatsapp || "") !== job.phone || db.students.filter(item => normalizeSmsPhone(item.whatsapp || "") === job.phone).length !== 1 || !confirmedForStudent(state, student.id, job.phone)) return undefined;
  if (job.kind === "application_reminder" && (reg.status === "applied" || db.applications.some(item => item.registration_id === reg.id && !["invited", "started"].includes(item.status) || item.campaign_id === reg.campaign_id && ["submitted", "under_review", "approved"].includes(item.status) && db.students.some(candidate => candidate.id === item.student_id && candidate.email.trim().toLowerCase() === student.email.trim().toLowerCase())))) return undefined;
  const booking = job.bookingId ? db.workshopBookings.find(item => item.id === job.bookingId && item.registration_id === reg.id && item.student_id === student.id) : undefined;
  const workshop = booking ? db.workshops.find(item => item.id === booking.workshop_id) : undefined;
  if (job.kind.startsWith("workshop_") && (!booking || booking.status !== "confirmed" || !workshop?.is_active || !Number.isFinite(Date.parse(workshop.start_time)) || Date.parse(workshop.start_time) <= now)) return undefined;
  if (job.kind === "workshop_reminder" && workshop?.start_time !== job.workshopStartAt) return undefined;
  const intake = db.campaigns.find(item => item.id === reg.campaign_id);
  const format = (options: Intl.DateTimeFormatOptions) => workshop ? new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Colombo", ...options }).format(new Date(workshop.start_time)) : "";
  return { config, values: { name: student.full_name, reference: reg.reference_no, intake: intake?.title || "", workshop: workshop?.title || "", workshop_date: format({ dateStyle: "medium" }), workshop_time: format({ timeStyle: "short" }), venue: workshop?.venue || "" } };
}
