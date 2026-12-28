import { NextResponse } from "next/server";
import { decisionJobIsCurrent } from "@/lib/admissions/decision-notifications";
import { route, RequestError } from "@/lib/http";
import { getDb } from "@/lib/data/store";
import { queueEmail } from "@/lib/jobs/outbox";
import { z } from "zod";
import { sheetTargetChanged } from "@/lib/google/job-target";
import { reminderCohorts, reminderMatches } from "@/lib/reminders/eligibility";
import {
  emailBudget,
  emailSender,
  settleEmailDispatch,
} from "@/lib/email/sending-budget";
import {
  defaultEmailAccountId,
  emailAccountOptions,
} from "@/lib/email/accounts";
import { getSession } from "@/lib/security/session";
import { emailCandidateResolver } from "@/lib/email/candidates";
import { emailJobStatus } from "@/lib/email/job-status";
import { renderNotification } from "@/lib/email/notification-templates";
import { findPublicForm } from "@/lib/forms/public-links";
export const dynamic = "force-dynamic";
const noRetryCodes = ["DECISION_SUPERSEDED", "CANDIDATE_CONTACT_CHANGED", "TEMPLATE_INVALID", "FORM_CAMPAIGN_CONTACT_CHANGED", "CANDIDATE_EXPORT_CHANGED", "REMINDER_SUPERSEDED"];
export const GET = route(async (req) => {
  const db = getDb(),
    lastSeen = db.queueControl.last_worker_at || 0,
    budget = emailBudget(db),
    resolveCandidate = emailCandidateResolver(db),
    params = req.nextUrl.searchParams;
  const accounts = emailAccountOptions(db),
    accountBudgets = new Map<string, ReturnType<typeof emailBudget>>();
  const search = (params.get("search") || "").trim().toLowerCase(),
    page = Math.max(1, Math.min(100000, Number(params.get("page")) || 1)),
    pageSize = 50;
  const jobs = [...db.outbox]
    .reverse()
    .map((job) => {
      const candidate = resolveCandidate(job);
      const workshop=job.payload.workshopId&&db.workshops.find(item=>item.id===job.payload.workshopId);
      const submission =
        job.payload.sourceId &&
        db.formSubmissions.find(
          (submission) => submission.id === job.payload.sourceId,
        );
      const destination = job.payload.candidateAccess?.destination;
      const source =
        db.customForms.find(
          (form) =>
            form.id ===
            (job.payload.formId ||
              submission?.form_id ||
              (String(job.payload.templateId || "").startsWith("form:")
                ? job.payload.templateId.split(":")[1]
                : "")),
        ) ||
        (typeof destination === "string" && destination.startsWith("/form/")
          ? findPublicForm(db, destination.slice(6))
          : undefined);
      const event =
        job.payload.notificationEvent ||
        (job.payload.candidateAccess
          ? "candidate_access"
          : job.key.endsWith(":applicant")
            ? "submission_confirmation"
            : job.key.includes(":admin:")
              ? "staff_alert"
              : "other");
      const emailKind =
        (
          {
            candidate_access: "Secure access link",
            submission_confirmation: "Applicant confirmation",
            staff_alert: "Admissions staff alert",
          } as Record<string, string>
        )[event] ||
        String(job.payload.templateId || event).replaceAll("_", " ");
      const accountId = job.email_account_id || defaultEmailAccountId(db);
      if (!accountBudgets.has(accountId))
        accountBudgets.set(
          accountId,
          emailBudget(db, Date.now(), emailSender(db, accountId), accountId),
        );
      const currentBudget = accountBudgets.get(accountId)!;
      const deferred =
        job.type === "email" &&
        job.status === "queued" &&
        !currentBudget.canSend;
      return {
        ...job,
        formTitle: source?.title,
        workshopTitle: workshop?.title,
        emailKind,
        purpose: workshop?"workshop_bookings_export":event === "other" ? job.payload.templateId || "other" : event,
        formId: source?.id,
        intakeId: source?.campaign_id || candidate?.campaignId || workshop?.campaign_id,
        accountId,
        accountName:
          accounts.find((account) => account.id === accountId)?.name ||
          accountId,
        manual: Boolean(job.initiated_by || job.payload.candidateMessage),
        ...(deferred
          ? {
              deferred_until: currentBudget.nextAvailableAt || undefined,
              deferred_reason: currentBudget.paused
                ? "EMAIL_PROVIDER_DAILY_LIMIT"
                : "EMAIL_DAILY_LIMIT",
            }
          : {}),
        candidate,
      };
    })
    .filter(
      (job) =>
        (!params.get("from") ||
          job.created_at.slice(0, 10) >= params.get("from")!) &&
        (!params.get("until") ||
          job.created_at.slice(0, 10) <= params.get("until")!) &&
        (!params.get("form") || job.formId === params.get("form")) &&
        (!params.get("intake") || job.intakeId === params.get("intake")) &&
        (!params.get("purpose") || job.purpose === params.get("purpose")) &&
        (!params.get("account") || job.accountId === params.get("account")) &&
        (!params.get("origin") ||
          (params.get("origin") === "manual" ? job.manual : !job.manual)) &&
        (!params.get("type") ||
          params.get("type") === "all" ||
          job.type === params.get("type")) &&
        (!params.get("stage") ||
          params.get("stage") === "all" ||
          job.candidate?.stage === params.get("stage")) &&
        (!params.get("candidate") ||
          job.candidate?.id === params.get("candidate")) &&
        (!params.get("status") ||
          params.get("status") === "all" ||
          emailJobStatus(job).filter === params.get("status") ||
          job.status === params.get("status")) &&
        (!search ||
          [
            job.payload.to,
            job.payload.subject,
            job.candidate?.name,
            job.candidate?.reference,
            job.candidate?.registrationReference,
            job.provider_id,
            job.id,
            job.payload.manualBatchId,
            job.payload.workshopId,
            job.workshopTitle,
            job.payload.sheetName,
          ].some(
            (value) =>
              typeof value === "string" && value.toLowerCase().includes(search),
          )),
    );
  return NextResponse.json({
    success: true,
    retryEmailIds: db.outbox.filter(job => job.type === "email" && ["failed", "blocked", "uncertain"].includes(job.status) && !noRetryCodes.includes(job.error_code || "")).slice(0, 500).map(job => job.id),
    retryEmailTotal: db.outbox.filter(job => job.type === "email" && ["failed", "blocked", "uncertain"].includes(job.status) && !noRetryCodes.includes(job.error_code || "")).length,
    jobs: jobs.slice((page - 1) * pageSize, page * pageSize),
    total: jobs.length,
    page,
    pageSize,
    budget,
    filters: {
      accounts: emailAccountOptions(db),
      forms: db.customForms.map((form) => ({ id: form.id, title: form.title })),
      intakes: db.campaigns.map((item) => ({ id: item.id, title: item.title })),
      purposes: [
        ...new Set(
          db.outbox
            .filter((job) => job.type === "email")
            .map(
              (job) =>
                job.payload.notificationEvent ||
                job.payload.templateId ||
                "other",
            ),
        ),
      ],
    },
    worker: {
      lastSeen: lastSeen ? new Date(lastSeen).toISOString() : null,
      stale: Date.now() - lastSeen > 120000,
    },
    pending: db.outbox.filter((j) => j.status === "queued").length,
  });
}, true, { readFields: ["queueControl", "integrations", "emailAccounts", "students", "registrations", "applications", "formSubmissions", "workshopBookings", "workshops", "customForms", "campaigns", "outbox"] });
export const POST = route(
  async (req) => {
    const body = await req.json();
    if (body.action === "test_email") {
      if (!z.string().email().safeParse(body.to).success)
        throw new RequestError("Enter a valid test recipient.");
      const db = getDb();
      queueEmail(
        {
          to: body.to,
          ...renderNotification(db, "test_notification", {
            institution: db.settings.institutionName || "Unicom TIC",
          }),
        },
        `test:${crypto.randomUUID()}`,
      );
    } else if (body.action === "reconcile_accepted") {
      const db = getDb(),
        job = db.outbox.find(
          (job) => job.id === body.jobId && job.type === "email",
        );
      if (
        !job ||
        job.status !== "uncertain" ||
        body.confirmProviderChecked !== true
      )
        throw new RequestError(
          "Select an uncertain email and verify acceptance in the provider's Sent folder or SMTP logs first.",
        );
      const providerId = z
        .string()
        .trim()
        .min(1)
        .max(250)
        .regex(
          /^[\w@.<>:+/=-]+$/,
          "Enter the provider message ID without spaces or control characters.",
        )
        .parse(body.providerId);
      settleEmailDispatch(db, job, "accepted", Date.now());
      Object.assign(job, {
        status: "sent",
        provider_id: providerId,
        provider_response:
          "Acceptance verified by an administrator in provider records",
        completed_at: new Date().toISOString(),
        error: undefined,
        error_code: undefined,
        repair_action: undefined,
        next_attempt_at: undefined,
        deferred_until: undefined,
        deferred_reason: undefined,
      });
      job.delivery_attempts ||= [];
      job.delivery_attempts.push({
        account_id: job.email_account_id || defaultEmailAccountId(db),
        at: new Date().toISOString(),
        outcome: "accepted_after_verification",
        provider_id: providerId,
      });
      const sub = db.formSubmissions.find(
        (item) => item.id === job.payload.sourceId,
      );
      if (
        sub &&
        job.payload.notificationEvent !== "staff_alert" &&
        !job.key.includes(":admin:")
      )
        sub.email_sent = true;
      const decision = db.selectionDecisions.find(
        (item) => item.id === job.payload.decisionId,
      );
      if (decision && decisionJobIsCurrent(db, job)) {
        decision.notification_status = "sent";
        decision.notified_at = job.completed_at;
      }
      db.auditLogs.push({
        id: crypto.randomUUID(),
        user_email: getSession(req)!.email,
        action: "EMAIL_ACCEPTANCE_VERIFIED",
        entity_name: "outbox",
        entity_id: job.id,
        changes: { providerId, accountId: job.email_account_id },
        created_at: new Date().toISOString(),
      });
    } else if (body.action === "retry") {
      const job = getDb().outbox.find((j) => j.id === body.jobId);
      if (!job || !["failed", "uncertain", "blocked"].includes(job.status))
        throw new RequestError("Select a failed, uncertain or blocked job.");
      if (job.error_code === "DECISION_SUPERSEDED")
        throw new RequestError(
          "This notification belongs to an older decision and cannot be resent.",
          409,
        );
      if (job.error_code === "CANDIDATE_CONTACT_CHANGED")
        throw new RequestError(
          "The candidate's contact details changed. Review the candidate and compose a new email.",
          409,
        );
      if (job.error_code === "TEMPLATE_INVALID")
        throw new RequestError(
          "This queued message has invalid template content. Fix the template and create a new message; this snapshot cannot be retried.",
          409,
        );
      if (job.error_code === "FORM_CAMPAIGN_CONTACT_CHANGED")
        throw new RequestError(
          "This form response or email changed. Review recipients and create a new campaign.",
          409,
        );
      if (job.error_code === "CANDIDATE_EXPORT_CHANGED")
        throw new RequestError(
          "The candidate's contact details changed. Queue a fresh export from form responses or Sheets Synchronization.",
          409,
        );
      if (
        job.error_code === "REMINDER_SUPERSEDED" ||
        !reminderMatches(
          job,
          new Map(reminderCohorts(getDb()).candidates.map((c) => [c.id, c])),
        )
      )
        throw new RequestError(
          "This reminder no longer applies. Review recipients in Reminders.",
          409,
        );
      if (sheetTargetChanged(getDb(), job))
        throw new RequestError(
          "This export has an older destination. Queue records to the current destination from the form responses or Sheets Synchronization page.",
          409,
          { code: "SHEET_DESTINATION_CHANGED" },
        );
      if (
        !decisionJobIsCurrent(getDb(), job)
      )
        throw new RequestError(
          "This job does not match the current decision. Queue the current decision notification instead.",
          409,
        );
      if (job.status === "uncertain" && body.confirmProviderChecked !== true)
        throw new RequestError(
          "Check Gmail Sent or your SMTP provider before retrying an uncertain send.",
        );
      job.status = "queued";
      job.next_attempt_at = undefined;
      job.attempts = 0;
      job.error = undefined;
      job.error_code = undefined;
      job.repair_action = undefined;
      getDb().auditLogs.push({
        id: crypto.randomUUID(),
        user_email: getSession(req)!.email,
        action: "DELIVERY_RETRY_REQUESTED",
        entity_name: "outbox",
        entity_id: job.id,
        changes: {
          providerChecked: body.confirmProviderChecked === true,
          accountId: job.email_account_id,
        },
        created_at: new Date().toISOString(),
      });
    } else if (body.action === "retry_email_batch") {
      const input = z.object({ jobIds: z.array(z.string().min(1).max(200)).min(1).max(500), confirmProviderChecked: z.literal(true) }).parse(body);
      const db = getDb(), ids = new Set(input.jobIds);
      const candidates = new Map(reminderCohorts(db).candidates.map(c => [c.id, c]));
      let retried = 0;
      for (const job of db.outbox) {
        if (!ids.has(job.id) || job.type !== "email" || !["failed", "blocked", "uncertain"].includes(job.status)) continue;
        if (noRetryCodes.includes(job.error_code || "") || !reminderMatches(job, candidates) || !decisionJobIsCurrent(db, job) || sheetTargetChanged(db, job)) continue;
        job.status = "queued"; job.next_attempt_at = undefined; job.attempts = 0; job.error = undefined; job.error_code = undefined; job.repair_action = undefined;
        retried++;
      }
      db.auditLogs.push({ id: crypto.randomUUID(), user_email: getSession(req)!.email, action: "EMAIL_BATCH_RETRY_REQUESTED", entity_name: "outbox", entity_id: "batch", changes: { requested: ids.size, retried, providerChecked: true }, created_at: new Date().toISOString() });
      return NextResponse.json({ success: true, message: `${retried} emails queued for retry; ${ids.size - retried} skipped because their status or eligibility changed.`, retried, skipped: ids.size - retried });
    } else if (body.action === "release_blocked") {
      let released = 0;
      for (const job of getDb().outbox.filter((j) => j.status === "blocked")) {
        if (
          [
            "REMINDER_SUPERSEDED",
            "CANDIDATE_CONTACT_CHANGED",
            "CANDIDATE_EXPORT_CHANGED",
            "TEMPLATE_INVALID",
            "FORM_CAMPAIGN_CONTACT_CHANGED",
          ].includes(job.error_code || "")
        )
          continue;
        if (sheetTargetChanged(getDb(), job)) continue;
        job.status = "queued";
        job.attempts = 0;
        job.next_attempt_at = undefined;
        job.error = undefined;
        job.error_code = undefined;
        job.repair_action = undefined;
        released++;
      }
      getDb().auditLogs.push({
        id: crypto.randomUUID(),
        user_email: getSession(req)!.email,
        action: "BLOCKED_DELIVERIES_RELEASED",
        entity_name: "outbox",
        entity_id: "batch",
        changes: { count: released },
        created_at: new Date().toISOString(),
      });
    } else if (body.action !== "process")
      throw new RequestError("Unknown action.");
    return NextResponse.json({
      success: true,
      message:
        "Queue action saved. Refresh to see the confirmed provider status.",
    });
  },
  true,
  { processJobs: true },
);
