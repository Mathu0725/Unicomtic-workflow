import { emailAttachmentsSchema } from "../email/attachments";
import { ProviderError } from "../errors/provider-error";
import { createHash, randomUUID } from "node:crypto";
import { DatabaseStore, databaseContext, getDb } from "../data/store";
import { readDatabase, transaction } from "../data/repository";
import { sendEmail, SendEmailPayload, SendEmailResult } from "../email/smtp-client";
import { googleSheetsService } from "../google/sheets-service";
import type { OutboxJob } from "../data/types";
import { providerFailure } from "../errors/provider-error";
import { requestContext, recordEvent, recoverIncident } from "../observability/logger";
import { sheetTargetChanged } from "../google/job-target";
import { reminderCohorts, reminderMatches } from "../reminders/eligibility";
import { EMAIL_DAY_MS, emailBudget, emailSender, reserveEmailDispatch, settleEmailDispatch } from "../email/sending-budget";
import { emailCandidates } from "../email/candidates";
import { secureCandidateEmail } from "../security/candidate-access";
import { defaultEmailAccountId, GMAIL_ACCOUNT } from "../email/accounts";
import { sanitizeEmailHtml } from "../email/sanitize";
import { workshopBookingSheetRow } from "../workshops/booking-sheet-row";
import { workshopEmailProblem } from "../workshops/email-policy";
import { submissionSheetIdentity } from "../google/submission-row";
import { decisionJobIsCurrent } from "../admissions/decision-notifications";
import { syncFormResponses } from "../google/form-response-sync";
import { syncProvinceView } from "../google/province-view";
import { syncResponseCounts } from "../google/response-counts";
import { importEmailReadyAt } from "./import-pacing";
export function enqueue(db: DatabaseStore, type: OutboxJob["type"], key: string, payload: Record<string, any>) {
    const existing = db.outbox.find(j => j.key === key);
    if (existing)
        return existing;
    const job: OutboxJob = { id: randomUUID(), key, type, payload, status: "queued", attempts: 0, created_at: new Date().toISOString(), request_id: requestContext.getStore()?.requestId, initiated_by: payload.initiatedBy };
    if (type === "email") {
        job.email_account_id = payload.smtpAccountId || defaultEmailAccountId(db);
        job.fallback_email_account_id = payload.fallbackSmtpAccountId || undefined;
        job.initiated_by = payload.initiatedBy;
        const files = emailAttachmentsSchema.parse(payload.attachments || []);
        const attachmentIds = files.map(file => {
            const id = createHash("sha256").update(JSON.stringify(file)).digest("hex");
            (db.emailAttachmentFiles ||= {})[id] = file;
            return id;
        });
        const { attachments: _attachments, ...savedPayload } = payload;
        job.payload = { ...savedPayload, ...(attachmentIds.length ? { attachmentIds } : {}), html: sanitizeEmailHtml(String(payload.html || "")) };
    }
    const blocker = db.outbox.find(j => j.status === "blocked" && !["CANDIDATE_EXPORT_CHANGED","SHEET_DESTINATION_CHANGED","WORKSHOP_BOOKING_MISSING"].includes(j.error_code || "") && (type === "sheet" ? j.type === "sheet" && (j.payload.sheetId === payload.sheetId && j.payload.sheetName === payload.sheetName || ["GOOGLE_AUTH_REVOKED", "GOOGLE_NOT_CONNECTED", "GOOGLE_NOT_CONFIGURED", "GOOGLE_TOKEN_UNREADABLE"].includes(j.error_code || "")) : j.type === "email" && (j.email_account_id || defaultEmailAccountId(db)) === job.email_account_id && !job.fallback_email_account_id && j.error_code?.startsWith(job.email_account_id === GMAIL_ACCOUNT ? "GOOGLE_" : "SMTP_")));
    if (blocker) { job.status = "blocked"; job.error = blocker.error; job.error_code = blocker.error_code; job.repair_action = blocker.repair_action; }
    db.outbox.push(job);
    return job;
}
export function queueEmail(payload: SendEmailPayload & {
    sourceId?: string;
    decisionId?: string;
    templateId?: string;
    templateVersion?: number;
}, key?: string) {
    return enqueue(getDb(), "email", key || `mail:${payload.to}:${payload.subject}`, payload);
}
export function queueSheet(db: DatabaseStore, sheetId: string, sheetName: string, row: Record<string, any>, sourceId?: string) {
    const legacyKey = `sheet:${sheetId}:${sheetName}:${row.referenceNo}:${JSON.stringify(row)}`;
    const sub = sourceId ? db.formSubmissions.find(item => item.id === sourceId) : undefined;
    const form = sub ? db.customForms.find(item => item.id === sub.form_id) : undefined;
    const cleanExport = Boolean(form?.google_sheets_config?.enabled && form.google_sheets_config.clean_export);
    const key = `sheet:${createHash("sha256").update(cleanExport ? `${legacyKey}:clean-v1` : legacyKey).digest("hex")}`;
    return (!cleanExport && db.outbox.find(job => job.key === legacyKey)) || enqueue(db, "sheet", key, { sheetId, sheetName, rows: [row], sourceId, ...(cleanExport ? { cleanExport: true } : {}) });
}
async function commit<T>(fn: (db: DatabaseStore) => Promise<T> | T): Promise<T> {
    return transaction(fn, { maxConflictRetries: 8 });
}
export async function processOutbox(limit = 120, timeBudgetMs = 45000, onlyJobId?: string) {
    let sent = 0, failed = 0, processed = 0, batches = 0;
    const deadline = Date.now() + Math.min(45000, timeBudgetMs);
    while (processed < limit) {
        if (Date.now() >= deadline)
            break;
        const claim = await commit(db => {
            const now = Date.now();
            for (const item of db.outbox.filter(j => j.type === "email" && j.status === "queued" && !decisionJobIsCurrent(db, j))) {
                item.status = "failed"; item.error_code = "DECISION_SUPERSEDED"; item.error = "The decision changed before this notification was sent.";
            }
            for (const item of db.outbox.filter(j => j.type === "email" && j.status === "queued")) {
                const problem = workshopEmailProblem(db, item, now);
                if (problem) { item.status = "blocked"; item.error_code = "WORKSHOP_MESSAGE_SUPERSEDED"; item.error = problem; item.repair_action = "review_workshop"; }
            }
            if (!db.queueControl.last_worker_at || now - db.queueControl.last_worker_at > 30000) db.queueControl.last_worker_at = now;
            if (db.outbox.some(j => j.status === "queued" && j.payload.admissionsReminder)) {
                const candidates = new Map(reminderCohorts(db, now).candidates.map(c => [c.id, c]));
                for (const item of db.outbox.filter(j => j.status === "queued" && j.payload.admissionsReminder)) {
                    if (reminderMatches(item, candidates)) continue;
                    item.status = "blocked"; item.error_code = "REMINDER_SUPERSEDED";
                    item.error = "This reminder no longer matches the student's current progress or email address. Review recipients in Reminders.";
                    item.repair_action = "review_reminders";
                }
            }
            for (const item of db.outbox.filter(j => j.status === "queued" && j.type === "sheet")) if (sheetTargetChanged(db, item)) {
                item.status = "blocked"; item.error_code = "SHEET_DESTINATION_CHANGED"; item.error = "The export destination changed. Queue a new export from the form responses or Sheets Synchronization page. This original export remains paused."; item.repair_action = "repair_configuration";
            }
            for (const item of db.outbox)
                if (item.status === "sending" && Date.parse(item.lease_until || "") < now) {
                    if (item.type === "email") {
                        item.last_attempt_at ||= new Date(Date.parse(item.lease_until!) - 120000).toISOString();
                        settleEmailDispatch(db, item, "uncertain", Math.min(now, Date.parse(item.lease_until!)));
                        item.error_code = "SEND_UNCERTAIN";
                        item.delivery_attempts ||= [];
                        item.delivery_attempts.push({account_id:item.email_account_id || defaultEmailAccountId(db),at:new Date(now).toISOString(),outcome:"uncertain",code:"WORKER_INTERRUPTED"});
                    }
                    item.status = item.type === "email" ? "uncertain" : "queued";
                    item.error = item.type === "email" ? "Worker interrupted. Check provider before retrying this email." : "Worker interrupted. Spreadsheet references will be reconciled on retry.";
                }
            // Recovered sheet jobs need the same destination and version check
            // before they can be claimed again.
            for (const item of db.outbox.filter(j => j.status === "queued" && j.type === "sheet")) if (sheetTargetChanged(db, item)) {
                item.status = "blocked"; item.error_code = "SHEET_DESTINATION_CHANGED"; item.error = "The export destination or format changed. Queue a new export from Sheets Synchronization."; item.repair_action = "repair_configuration";
            }
            for (const item of db.outbox.filter(j=>j.status==="queued"&&j.type==="sheet"&&j.payload.workshopId)) {
                const row=workshopBookingSheetRow(db,item.payload.bookingId);
                if(row&&row.workshopId===item.payload.workshopId)item.payload.rows=[row];
                else {item.status="blocked";item.error_code="WORKSHOP_BOOKING_MISSING";item.error="This booking or its linked student no longer exists. Review workshop bookings before exporting.";}
            }
            // Upgrade unsent legacy response jobs too; otherwise old queued keys
            // can still overwrite another form's response after this release.
            for (const item of db.outbox.filter(j => j.status === "queued" && j.type === "sheet" && !j.payload.workshopId && j.payload.sourceId)) {
                const sub = db.formSubmissions.find(s => s.id === item.payload.sourceId);
                if (sub && Array.isArray(item.payload.rows)) item.payload.rows = item.payload.rows.map((row: Record<string, unknown>) => ({ ...row, ...submissionSheetIdentity(sub) }));
            }
            const busySheets = db.outbox.some(j => j.type === "sheet" && j.status === "sending");
            const budgets = new Map<string, ReturnType<typeof emailBudget>>();
            const jobBudget = (job: OutboxJob) => { const id = job.email_account_id || defaultEmailAccountId(db); if (!budgets.has(id)) budgets.set(id, emailBudget(db,now,emailSender(db,id),id)); return budgets.get(id)!; };
            const due = (job: OutboxJob) => (!onlyJobId || job.id === onlyJobId) && job.status === "queued" && (!job.next_attempt_at || Date.parse(job.next_attempt_at) <= now);
            for (const item of db.outbox.filter(job => job.type === "email" && due(job))) {
                item.email_account_id ||= defaultEmailAccountId(db);
                const budget = jobBudget(item);
                if (budget.canSend) continue;
                item.deferred_reason = budget.paused ? "EMAIL_PROVIDER_DAILY_LIMIT" : "EMAIL_DAILY_LIMIT";
                item.deferred_until = budget.nextAvailableAt || undefined;
            }
            const eligible = (job: OutboxJob) => due(job) && (job.type === "sheet"
                ? !busySheets && (db.queueControl.sheets_next_dispatch_at || 0) <= now
                : jobBudget(job).canSend && (db.queueControl.email_next_dispatch_at || 0) <= now && importEmailReadyAt(db.outbox, job, now) <= now);
            // Flush a waiting sheet batch first so a large email backlog cannot starve exports.
            const next = db.outbox.find(j => j.type === "sheet" && eligible(j)) || db.outbox.find(eligible);
            if (!next) {
                const readyTimes = db.outbox.filter(j => (!onlyJobId || j.id === onlyJobId) && j.status === "queued" && !(j.type === "sheet" && busySheets)).map(j => Math.max(
                    j.next_attempt_at ? Date.parse(j.next_attempt_at) : now,
                    j.type === "sheet" ? db.queueControl.sheets_next_dispatch_at || now : db.queueControl.email_next_dispatch_at || now,
                    j.type === "email" && !jobBudget(j).canSend ? Date.parse(jobBudget(j).nextAvailableAt || "") || now + EMAIL_DAY_MS : now,
                    j.type === "email" ? importEmailReadyAt(db.outbox, j, now) : now,
                ));
                return { jobs: [] as OutboxJob[], waitMs: readyTimes.length ? readyTimes.reduce((min, value) => Math.min(min, value), Infinity) - now : 0 };
            }
            const responseGroup = (job: OutboxJob) => job.payload.provinceView ? `province:${job.payload.provinceFormId}:${job.payload.provinceSourceTab}:${job.payload.province}` : job.payload.cleanExport && job.payload.sourceId ? db.formSubmissions.find(sub => sub.id === job.payload.sourceId)?.form_id || `missing:${job.payload.sourceId}` : "";
            const candidates = next.type === "sheet" ? db.outbox.filter(j => due(j) && j.type === "sheet" && j.payload.sheetId === next.payload.sheetId && j.payload.sheetName === next.payload.sheetName && j.payload.workshopId === next.payload.workshopId && responseGroup(j) === responseGroup(next)).slice(0, Math.min(100, limit - processed)) : [next];
            const batch: OutboxJob[] = [];
            let bytes = 0;
            for (const candidate of candidates) {
                if (candidate.type === "sheet" && (!Array.isArray(candidate.payload.rows) || !candidate.payload.rows.length || Buffer.byteLength(JSON.stringify(candidate.payload.rows)) > 1024 * 1024 || candidate.payload.rows.some((row: any) => !row || typeof row.referenceNo !== "string" || !row.referenceNo.trim()))) {
                    candidate.status = "failed"; candidate.error_code = "INVALID_JOB_DATA"; candidate.error = "The export job has invalid row data. Contact admissions support.";
                    continue;
                }
                const size = Buffer.byteLength(JSON.stringify(candidate.payload.rows || []));
                if (batch.length && bytes + size > 1024 * 1024) break;
                batch.push(candidate);
                bytes += size;
            }
            for (const job of batch) {
                if (job.type === "email" && !reserveEmailDispatch(db, job, now)) return { jobs: [] as OutboxJob[], waitMs: EMAIL_DAY_MS };
                job.status = "sending";
                job.attempts++;
                job.last_attempt_at = new Date(now).toISOString();
                job.deferred_reason = undefined;
                job.deferred_until = undefined;
                job.lease_until = new Date(now + 120000).toISOString();
            }
            // Persist account-wide pacing so overlapping workers share the same limits.
            if (next.type === "sheet") db.queueControl.sheets_next_dispatch_at = now + 3000;
            else db.queueControl.email_next_dispatch_at = now + 1500;
            return { jobs: structuredClone(batch), waitMs: batch.length ? 0 : 1 };
        });
        const { jobs } = claim;
        if (!jobs.length) {
            if (claim.waitMs > 0 && claim.waitMs <= 3000 && Date.now() + claim.waitMs < deadline) {
                await new Promise(resolve => setTimeout(resolve, Math.ceil(claim.waitMs)));
                continue;
            }
            break;
        }
        const job = jobs[0];
        let result: SendEmailResult;
        try {
            const db = await readDatabase();
            result = await databaseContext.run(db, async () => {
            if (!decisionJobIsCurrent(db, job)) return { success: false, error: "This notification belongs to an older decision.", errorCode: "DECISION_SUPERSEDED", failureKind: "permanent" as const };
            const workshopProblem = workshopEmailProblem(db, job);
            if (workshopProblem) return { success: false, error: workshopProblem, errorCode: "WORKSHOP_MESSAGE_SUPERSEDED", failureKind: "permanent" as const };
            if (job.type === "email" && job.sender_identity !== emailSender(db, job.email_account_id)) return { success: false, error: "The sending account changed. This email will retry using the selected account's allowance.", errorCode: "EMAIL_SENDER_CHANGED", failureKind: "temporary" as const };
            if (job.type === "email" && job.payload.candidateMessage) {
                const context = job.payload.candidateMessage;
                const current = emailCandidates(db, context.stage).find(candidate => candidate.id === context.recordId);
                if (!current || current.email.toLowerCase() !== String(job.payload.to).toLowerCase()) return { success: false, error: "The candidate record or email address changed after this message was queued. Select the candidate again and compose a new message.", errorCode: "CANDIDATE_CONTACT_CHANGED", failureKind: "permanent" as const };
            }
            if (job.type === "email" && job.payload.notificationEvent === "form_campaign") {
                const response = db.formSubmissions.find(item => item.id === job.payload.sourceId && item.form_id === job.payload.formId);
                const student = db.students.find(item => item.id === response?.student_id);
                const currentEmail = student?.email || response?.data?.email;
                if (!response || String(currentEmail || "").trim().toLowerCase() !== String(job.payload.to).trim().toLowerCase()) return { success: false, error: "The form response or registered email changed after scheduling. Review recipients and create a new campaign.", errorCode: "FORM_CAMPAIGN_CONTACT_CHANGED", failureKind: "permanent" as const };
            }
            if (job.type === "email") {
                const attachments = (job.payload.attachmentIds || []).map((id: string) => {
                    const file = db.emailAttachmentFiles?.[id];
                    if (!file) throw new ProviderError("EMAIL_ATTACHMENT_MISSING", "An email attachment is missing. Review the saved message before retrying.", "permanent");
                    return file;
                });
                return sendEmail({ ...secureCandidateEmail(db, job.payload), ...(attachments.length ? { attachments } : {}), smtpAccountId: job.email_account_id, messageId: `<${job.id}@unicom-tic.local>` } as SendEmailPayload);
            }
            const rows = jobs.flatMap(item => item.payload.rows);
            let res;
            if (job.payload.provinceView) {
                res = await syncProvinceView(job.payload.sheetId, job.payload.provinceSourceTab, job.payload.sheetName, job.payload.province);
                if (res.success) res = await syncResponseCounts(job.payload.sheetId, job.payload.provinceSourceTab);
            }
            else if (job.payload.workshopId) res = await googleSheetsService.syncWorkshopBookings(job.payload.sheetId,job.payload.sheetName,job.payload.workshopId,rows);
            else if (job.payload.cleanExport && job.payload.sourceId) {
                const submissions = jobs.map(item => db.formSubmissions.find(sub => sub.id === item.payload.sourceId));
                const form = db.customForms.find(item => item.id === submissions[0]?.form_id);
                if (!form || submissions.some(sub => !sub || sub.form_id !== form.id)) throw new ProviderError("FORM_RESPONSE_MISSING", "The form or a response is unavailable. Review the form before exporting.", "blocked", 0, "repair_configuration");
                res = await syncFormResponses(db, form, submissions.filter((sub): sub is NonNullable<typeof sub> => Boolean(sub)), job.payload.sheetId, job.payload.sheetName);
            } else res = await googleSheetsService.syncRecords(job.payload.sheetId, "registrations", rows, job.payload.sheetName);
            return { success: res.success, error: res.error, provider: "google_sheets", messageId: job.payload.sheetId, uncertain: false, retryAfterMs: res.retryAfterMs, errorCode: res.errorCode, failureKind: res.failureKind, action: res.action };
            });
        } catch (error: any) {
            const failure = providerFailure(error, job.type === "email");
            result = { success: false, error: failure.message, uncertain: failure.kind === "uncertain", retryAfterMs: failure.retryAfterMs, errorCode: failure.code, failureKind: failure.kind, action: failure.action };
        }
        await commit(state => {
          for (const job of jobs) {
            const saved = state.outbox.find(j => j.id === job.id);
            if (!saved || saved.status !== "sending" || saved.attempts !== job.attempts)
                continue;
            saved.lease_until = undefined;
            if (job.type === "email") {
                saved.delivery_attempts ||= [];
                saved.delivery_attempts.push({ account_id: job.email_account_id!, at: new Date().toISOString(), outcome: result.success ? "accepted" : result.uncertain || result.failureKind === "uncertain" ? "uncertain" : "rejected", code: result.errorCode, provider_id: result.messageId });
            }
            if (job.type === "email") settleEmailDispatch(state, saved, result.success ? "accepted" : result.uncertain || result.failureKind === "uncertain" ? "uncertain" : "rejected", Date.now());
            if (job.type === "email" && result.errorCode === "EMAIL_PROVIDER_DAILY_LIMIT") {
                state.queueControl.email_cooldowns ||= {};
                state.queueControl.email_cooldowns[job.sender_identity!] = { until: Date.now() + Math.max(EMAIL_DAY_MS, result.retryAfterMs || 0), message: result.error || "The email provider's daily limit has been reached." };
            }
            if (result.success) {
                recoverIncident(job.id);
                saved.status = "sent";
                saved.completed_at = new Date().toISOString();
                saved.error = undefined;
                saved.error_code = undefined;
                saved.repair_action = undefined;
                saved.next_attempt_at = undefined;
                saved.provider = result.provider;
                saved.provider_id = result.messageId;
                saved.provider_response = result.providerResponse;
                const sub = state.formSubmissions.find(s => s.id === job.payload.sourceId);
                if (sub) {
                    if (job.type === "sheet")
                        sub.synced_to_sheet = true;
                    else if (job.payload.notificationEvent === "submission_confirmation" || !job.payload.notificationEvent && !job.key.includes(":admin:"))
                        sub.email_sent = true;
                }
                const decision = state.selectionDecisions.find(d => d.id === job.payload.decisionId);
                if (job.payload.workshopMessage?.kind === "confirmation") {
                    const booking = state.workshopBookings.find(b => b.id === job.payload.workshopMessage.bookingId);
                    if (booking) for (const response of state.formSubmissions) {
                        if (booking.source_submission_ids?.includes(response.id) && state.customForms.some(f => f.id === response.form_id && f.type === "workshop_rsvp")) response.email_sent = true;
                    }
                }
                if (decision && decisionJobIsCurrent(state, job)) {
                    decision.notification_status = "sent";
                    decision.notified_at = saved.completed_at;
                }
            }
            else {
                saved.status = result.uncertain || result.failureKind === "uncertain" ? "uncertain" : result.failureKind === "blocked" ? "blocked" : result.failureKind === "permanent" || saved.attempts >= 8 ? "failed" : "queued";
                saved.error = result.error || "Provider request failed. Saved records remain safe.";
                saved.error_code = result.errorCode || "PROVIDER_UNAVAILABLE";
                saved.repair_action = result.action;
                const delay = Math.max(result.retryAfterMs || 0, Math.min(3600000, 60000 * 2 ** (saved.attempts - 1)));
                saved.next_attempt_at = saved.status === "queued" ? new Date(Date.now() + delay + Math.random() * 1000).toISOString() : undefined;
                if (!result.uncertain && ["temporary", "blocked"].includes(result.failureKind || "") && result.errorCode !== "EMAIL_PROVIDER_DAILY_LIMIT" && saved.fallback_email_account_id && !saved.fallback_used && saved.attempts < 8) {
                    saved.email_account_id = saved.fallback_email_account_id;
                    saved.fallback_used = true;
                    saved.status = "queued";
                    saved.next_attempt_at = new Date(Date.now() + 60000).toISOString();
                }
                const decision = state.selectionDecisions.find(d => d.id === job.payload.decisionId);
                if (decision && decisionJobIsCurrent(state, job))
                    decision.notification_status = "failed";
            }
          }
          if (result.failureKind === "blocked") {
            // A broken account/destination should not consume attempts on every queued record.
            for (const pending of state.outbox.filter(j => j.status === "queued")) {
                const accountFailure = ["GOOGLE_NOT_CONNECTED", "GOOGLE_NOT_CONFIGURED", "GOOGLE_AUTH_REVOKED", "GOOGLE_TOKEN_FAILED", "GOOGLE_TOKEN_UNREADABLE"].includes(result.errorCode || "");
                const affected = pending.type === "email" ? (pending.email_account_id || defaultEmailAccountId(state)) === job.email_account_id && !pending.fallback_email_account_id : accountFailure && job.email_account_id === GMAIL_ACCOUNT || pending.type === job.type && pending.payload.sheetId === job.payload.sheetId && pending.payload.sheetName === job.payload.sheetName;
                if (affected) { pending.status = "blocked"; pending.error = result.error; pending.error_code = result.errorCode; pending.repair_action = result.action; pending.next_attempt_at = undefined; }
            }
          }
        });
        if (!result.success) recordEvent(result.errorCode || "PROVIDER_UNAVAILABLE", { status: 503, jobId: job.id, attempt: job.attempts });
        processed += jobs.length;
        batches++;
        if (result.success)
            sent += jobs.length;
        else
            failed += jobs.length;
    }
    return { sent, failed, processed, batches };
}



