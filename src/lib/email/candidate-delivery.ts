import type { DatabaseStore } from "../data/store";
import type { OutboxJob } from "../data/types";
import { inDateRange } from "../client/date-filter";
import { RequestError } from "../http";
import { emailCandidateResolver, type EmailCandidate } from "./candidates";
import { notificationTemplates } from "./template-catalog";

export type CandidateDeliveryFilter = "all" | "sent" | "not_sent" | "pending" | "needs_review";
export type CandidateDelivery = {
  sentCount: number;
  sentWithoutDate: number;
  lastSentAt: string | null;
  lastSentTo: string | null;
  pendingCount: number;
  reviewCount: number;
};

export function candidateDeliveryFilters(params: URLSearchParams) {
  const from = params.get("emailFrom") || "", to = params.get("emailTo") || "";
  for (const day of [from, to].filter(Boolean)) {
    const parsed = new Date(`${day}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== day)
      throw new RequestError("Choose valid email history dates.");
  }
  if (from && to && from > to) throw new RequestError("Email history From date must be before or equal to To date.");
  const status = params.get("emailStatus") || "all";
  if (!["all", "sent", "not_sent", "pending", "needs_review"].includes(status)) throw new RequestError("Choose a valid email delivery filter.");
  const template = params.get("emailTemplate") || "";
  if (template.length > 200) throw new RequestError("Choose a valid email template.");
  return { from, to, template, status: status as CandidateDeliveryFilter };
}

function isCandidateEmail(job: OutboxJob) {
  const event = String(job.payload.notificationEvent || "");
  return job.type === "email" && !["staff_alert", "manual_test", "test_notification"].includes(event)
    && !["admin_submission", "test_notification"].includes(job.payload.templateId)
    && !String(job.payload.templateId || "").endsWith(":admin") && !job.key.includes(":admin:");
}

export function candidateDeliveryOptions(db: DatabaseStore) {
  const options = new Map(notificationTemplates.filter(item => !["admin_submission", "test_notification"].includes(item.id)).map(item => [String(item.id), item.title]));
  options.set("manual_custom", "Custom message");
  for (const template of db.customEmailTemplates) options.set(`custom:${template.id}`, `${template.title}${template.is_active ? "" : " (archived)"}`);
  for (const form of db.customForms) options.set(`form:${form.id}:applicant`, `${form.title} — confirmation`);
  for (const job of db.outbox) {
    const id = job.payload.templateId;
    if (isCandidateEmail(job) && typeof id === "string" && !options.has(id)) options.set(id, id.replaceAll("_", " "));
  }
  return [...options].map(([id, title]) => ({ id, title }));
}

/** Only persisted provider acceptance counts as sent; queue creation is not a send date. */
export function candidateDeliveries(db: DatabaseStore, candidates: EmailCandidate[], filters: ReturnType<typeof candidateDeliveryFilters>) {
  const resolve = emailCandidateResolver(db);
  const byRegistration = new Map<string, OutboxJob[]>(), byAddress = new Map<string, OutboxJob[]>();
  for (const job of db.outbox) {
    if (!isCandidateEmail(job) || filters.template && job.payload.templateId !== filters.template) continue;
    const candidate = resolve(job);
    const address = String(job.payload.to || "").trim().toLowerCase();
    // A deleted or unresolved record must not be attributed to somebody else by email.
    const hasRecord = job.payload.candidateMessage || job.payload.candidateContext || job.payload.admissionsReminder || job.payload.sourceId || job.payload.bookingId || job.key.startsWith("submission:");
    const index = candidate ? byRegistration : byAddress;
    const key = candidate?.registrationId || (!hasRecord ? address : "");
    if (!key) continue;
    if (!index.has(key)) index.set(key, []);
    index.get(key)!.push(job);
  }
  return candidates.map(candidate => {
    const jobs = [...(byRegistration.get(candidate.registrationId) || []), ...(byAddress.get(candidate.email.trim().toLowerCase()) || [])];
    const delivery: CandidateDelivery = { sentCount: 0, sentWithoutDate: 0, lastSentAt: null, lastSentTo: null, pendingCount: 0, reviewCount: 0 };
    for (const job of jobs) {
      if (job.status === "sent") {
        const at = job.completed_at && Number.isFinite(Date.parse(job.completed_at)) ? job.completed_at : null;
        if (!at) delivery.sentWithoutDate++;
        if (inDateRange(at, filters.from, filters.to)) delivery.sentCount++;
        if (at && (!delivery.lastSentAt || Date.parse(at) > Date.parse(delivery.lastSentAt))) {
          delivery.lastSentAt = at;
          delivery.lastSentTo = String(job.payload.to || "");
        }
      } else if (job.status === "queued" || job.status === "sending") {
        delivery.pendingCount++;
        if (job.error) delivery.reviewCount++;
      }
      else delivery.reviewCount++;
    }
    return { ...candidate, delivery };
  });
}

export function matchesCandidateDelivery(delivery: CandidateDelivery, status: CandidateDeliveryFilter) {
  if (status === "sent") return delivery.sentCount > 0;
  if (status === "not_sent") return delivery.sentCount === 0 && delivery.sentWithoutDate === 0;
  if (status === "pending") return delivery.pendingCount > 0;
  if (status === "needs_review") return delivery.reviewCount > 0 || delivery.sentWithoutDate > 0;
  return true;
}
