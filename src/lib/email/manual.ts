import { z } from "zod";
import { createHash } from "node:crypto";
import { emailWorkflowValues, emailWorkflowVariables } from "./workflow-settings";
import { emailAttachmentsSchema } from "./attachments";
import type { DatabaseStore } from "../data/store";
import { RequestError } from "../http";
import { candidateEmailSchema } from "../validations/email";
import { emailCandidates } from "./candidates";
import { validateEmailAccount } from "./accounts";
import { formAvailabilityProblem } from "../forms/field-rules";
import {
  personalizeTemplate,
  plainEmailHtml,
  templateProblem,
} from "./template-catalog";
export const manualTemplateIds = [
  "candidate_message",
  "registration_confirmation",
  "application_confirmation",
  "application_invitation",
  "form_confirmation",
  "workshop_invitation",
] as const;
export const manualVariables = [
  ...emailWorkflowVariables,
  "name",
  "email",
  "reference",
  "reference_no",
  "intake",
  "institution",
  "formTitle",
  "district",
  "phone",
  "applicationUrl",
];

function applicationUrlForRegistration(db: DatabaseStore, campaignId?: string) {
  const matching = db.customForms.filter(
    (form) =>
      form.type === "application" &&
      form.application_mode === "open" &&
      form.campaign_id === campaignId &&
      !formAvailabilityProblem(form),
  );
  if (matching.length !== 1) return;
  const base = (process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000").replace(/\/$/, "");
  return `${base}/form/${matching[0].slug}`;
}
export const manualMessageSchema = z
  .object({
    candidates: z
      .array(
        z
          .object({
            stage: z.enum(["registration", "application"]),
            recordId: z.string().min(1).max(128),
            expectedEmail: candidateEmailSchema,
          })
          .strict(),
      )
      .max(500),
    directRecipients: z.array(candidateEmailSchema).max(500),
    attachments: emailAttachmentsSchema.default([]),
    subject: z.string().trim().min(1).max(250),
    body: z.string().trim().min(1).max(10000),
    accountId: z.string().max(128).default(""),
    templateId: z.enum(manualTemplateIds).optional(),
    confirmRecipientCount: z.number().int().min(1).max(500).optional(),
    testRecipient: candidateEmailSchema.optional(),
    clientAttemptId: z.string().uuid(),
    historyAcknowledgement: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  })
  .strict();
export function prepareManualEmail(db: DatabaseStore, raw: unknown) {
  const parsed = manualMessageSchema.safeParse(raw);
  if (!parsed.success)
    throw new RequestError(
      parsed.error.issues
        .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
        .join(" "),
    );
  const input = parsed.data;
  validateEmailAccount(db, input.accountId);
  const problem = templateProblem(input, manualVariables, {
    subject: 250,
    body: 10000,
  });
  if (problem) throw new RequestError(problem);
  const directories = {
    registration: emailCandidates(db, "registration"),
    application: emailCandidates(db, "application"),
  };
  const recipients = new Map<
    string,
    {
      to: string;
      toName: string;
      reference: string;
      candidateMessage?: Record<string, string | undefined>;
      variables: Record<string, string>;
    }
  >();
  const institution = db.settings.institutionName || "Unicom TIC";
  for (const selection of input.candidates) {
    const candidate = directories[selection.stage].find(
      (candidate) => candidate.id === selection.recordId,
    );
    if (
      !candidate ||
      candidate.email.toLowerCase() !== selection.expectedEmail.toLowerCase()
    )
      throw new RequestError(
        "A selected candidate or email changed. Refresh and review recipients.",
        409,
      );
    const student = db.students.find(
      (student) => student.id === candidate.studentId,
    )!;
    const intake =
      db.campaigns.find((item) => item.id === candidate.campaignId)?.title ||
      "Unicom TIC";
    const formTitle =
      db.customForms.find((form) => candidate.formIds?.includes(form.id))
        ?.title ||
      (candidate.stage === "application" ? "Application" : "Registration");
    const applicationUrl =
      input.templateId === "application_invitation" &&
      candidate.stage === "registration"
        ? applicationUrlForRegistration(db, candidate.campaignId)
        : undefined;
    if (input.templateId === "application_invitation" && !applicationUrl)
      throw new RequestError(
        "This registration\'s intake needs exactly one published open application form before you can send an application invitation.",
      );
    const to = candidate.email.trim().toLowerCase();
    if (!recipients.has(to))
      recipients.set(to, {
        to,
        toName: candidate.name,
        reference: candidate.reference,
        candidateMessage: {
          stage: candidate.stage,
          recordId: candidate.id,
          studentId: candidate.studentId,
          registrationId: candidate.registrationId,
          applicationId: candidate.applicationId,
          reference: candidate.reference,
        },
        variables: {
          ...emailWorkflowValues(db.settings),
          utNumber: student.ut_number || candidate.reference,
          name: candidate.name,
          email: to,
          reference: candidate.reference,
          reference_no: candidate.reference,
          intake,
          institution,
          formTitle,
          district: candidate.district,
          phone: student.phone || "",
          ...(applicationUrl ? { applicationUrl } : {}),
        },
      });
  }
  for (const recipient of input.directRecipients) {
    const to = recipient.trim().toLowerCase();
    if (!recipients.has(to))
      recipients.set(to, {
        to,
        toName: "",
        reference: "",
        variables: { ...emailWorkflowValues(db.settings), utNumber: "Applicant", email: to, name: "Applicant", institution },
      });
  }
  if (!recipients.size || recipients.size > 500)
    throw new RequestError("Select between 1 and 500 unique recipients.");
  const messages = [...recipients.values()].map((recipient) => {
    const unresolved = [
      ...(input.subject + input.body).matchAll(
        /\{\{\s*([a-zA-Z][\w-]*)\s*\}\}/g,
      ),
    ]
      .map((match) => match[1])
      .filter((key) => !recipient.variables[key]);
    if (unresolved.length)
      throw new RequestError(
        `A recipient has no value for: ${[...new Set(unresolved)].join(", ")}. Remove those variables or select candidate records with the required details.`,
      );
    const text = personalizeTemplate(input.body, recipient.variables);
    return {
      to: recipient.to,
      toName: recipient.toName,
      reference: recipient.reference,
      candidateMessage: recipient.candidateMessage,
      subject: personalizeTemplate(input.subject, recipient.variables).replace(
        /[\r\n]+/g,
        " ",
      ),
      text,
      html: plainEmailHtml(text),
      attachments: input.attachments,
    };
  });
  return {
    input,
    messages,
    duplicateCount:
      input.candidates.length + input.directRecipients.length - messages.length,
  };
}

/** Email history is a warning about an address, not proof of candidate identity. */
export function manualEmailHistory(db: DatabaseStore, input: ReturnType<typeof prepareManualEmail>["input"], messages: ReturnType<typeof prepareManualEmail>["messages"]) {
  const wanted = new Map(messages.map(message => [message.to, message]));
  const matches = new Map<string, Set<string>>();
  for (const job of db.outbox) {
    if (job.type !== "email" || !["sent", "queued", "sending", "uncertain"].includes(job.status)) continue;
    if (["staff_alert", "manual_test", "test_notification"].includes(String(job.payload.notificationEvent || ""))) continue;
    const to = String(job.payload.to || "").trim().toLowerCase();
    const message = wanted.get(to);
    if (!message) continue;
    const template = String(job.payload.templateId || "manual_custom");
    if (input.templateId ? template !== input.templateId : template !== "manual_custom" || job.payload.subject !== message.subject || job.payload.text !== message.text) continue;
    if (!matches.has(to)) matches.set(to, new Set());
    matches.get(to)!.add(job.status === "sent" ? "sent" : job.status === "uncertain" ? "uncertain" : "pending");
  }
  const recipients = [...matches].sort(([a], [b]) => a.localeCompare(b)).map(([to, statuses]) => ({ to, statuses: [...statuses].sort() }));
  return { recipients, acknowledgement: createHash("sha256").update(JSON.stringify(recipients)).digest("hex") };
}
