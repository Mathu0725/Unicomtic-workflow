import { randomUUID } from "node:crypto";
import { readDatabase, storageMode, transaction } from "../data/repository";
import { createAdminClient } from "../supabase/admin";
import { automationCandidate, updateAutomationNextRun } from "./automation";
import { whatsAppState } from "./consent";
import { templatePayload } from "./send";
import { listMetaTemplates } from "./templates";
import { whatsappWebhookFingerprint } from "./webhook";
import { AppError } from "../errors/app-error";

export async function whatsAppWorkDue(now = Date.now()) {
  const isDue = (due?: string) => !!due && (!Number.isFinite(Date.parse(due)) || Date.parse(due) <= now);
  try {
    if (storageMode() === "supabase") {
      const { data, error } = await createAdminClient().from("platform_state").select("due:data->whatsapp->automationNextRun,campaignDue:data->whatsapp->campaignNextRun").eq("id", "admissions").maybeSingle();
      if (error || !data) throw new Error("WhatsApp queue read failed");
      const result = data as unknown as { due?: string; campaignDue?: string };
      return { automation: isDue(result.due), campaign: isDue(result.campaignDue) };
    }
    const state = (await readDatabase()).whatsapp;
    return { automation: isDue(state?.automationNextRun), campaign: isDue(state?.campaignNextRun) };
  } catch { throw new AppError("DATABASE_UNAVAILABLE", "Could not check the WhatsApp queue. The scheduler will retry.", 503, {}, true, "retry"); }
}
export async function whatsAppWorkerHasWork(now = Date.now()) { return (await whatsAppWorkDue(now)).automation; }

/** Runs at most one provider call per existing worker invocation. */
export async function runWhatsAppAutomation() {
  const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID || "", token = process.env.WHATSAPP_ACCESS_TOKEN || "", account = process.env.WHATSAPP_MESSAGING_ACCOUNT_ID || "", secret = process.env.WHATSAPP_APP_SECRET || "";
  const prep = await transaction(db => {
    const state = whatsAppState(db), now = Date.now();
    for (const job of state.automationJobs || []) {
      if (["waiting_consent", "queued"].includes(job.status) && Date.parse(job.expiresAt) <= now) { job.status = "skipped"; job.reason = "Message expired before it could be sent."; }
      if (job.status === "sending" && Date.parse(job.attemptedAt || job.createdAt) + 120000 <= now) { job.status = "uncertain"; job.reason = "Worker interrupted; check Meta before sending again."; }
    }
    const attempted = (state.automationJobs || []).filter(job => job.attemptedAt && Date.parse(job.attemptedAt) > now - 86400000);
    if (attempted.length >= 50) {
      const oldest = Math.min(...attempted.map(job => Date.parse(job.attemptedAt!)));
      state.automationRetryAt = new Date(oldest + 86400000).toISOString();
    } else if (state.automationRetryAt && Date.parse(state.automationRetryAt) <= now) delete state.automationRetryAt;
    const verified = Boolean(secret && account && phoneId && state.lastVerifiedWebhook?.fingerprint === whatsappWebhookFingerprint(secret, account, phoneId));
    if (!verified && (state.automationJobs || []).some(job => job.status === "queued" && Date.parse(job.dueAt) <= now)) state.automationRetryAt = new Date(now + 5 * 60000).toISOString();
    updateAutomationNextRun(state);
    return (state.automationJobs || []).some(job => job.status === "queued" && Date.parse(job.dueAt) <= now) && !(state.automationRetryAt && Date.parse(state.automationRetryAt) > now);
  }, { maxConflictRetries: 8 });
  if (!prep) return { processed: 0 };
  let templates: Awaited<ReturnType<typeof listMetaTemplates>>["templates"];
  try {
    if (!/^\d{1,32}$/.test(phoneId) || !token) throw new Error("Not configured");
    templates = (await listMetaTemplates()).templates;
  } catch {
    await transaction(db => { const state = whatsAppState(db); state.automationRetryAt = new Date(Date.now() + 5 * 60000).toISOString(); updateAutomationNextRun(state); }, { maxConflictRetries: 8 });
    return { processed: 0, delayed: true };
  }
  const claim = await transaction(db => {
    const state = whatsAppState(db), now = Date.now();
    const recent = (state.automationJobs || []).filter(item => item.attemptedAt && Date.parse(item.attemptedAt) > now - 86400000);
    if (recent.length >= 50) { state.automationRetryAt = new Date(Math.min(...recent.map(item => Date.parse(item.attemptedAt!))) + 86400000).toISOString(); updateAutomationNextRun(state); return undefined; }
    if (state.automationRetryAt && Date.parse(state.automationRetryAt) > now) { updateAutomationNextRun(state); return undefined; }
    const job = (state.automationJobs || []).find(item => item.status === "queued" && Date.parse(item.dueAt) <= now);
    if (!job) { updateAutomationNextRun(state); return undefined; }
    const candidate = automationCandidate(db, job, now);
    const template = candidate && templates.find(item => item.id === candidate.config.templateId && item.category === "UTILITY");
    let prepared: ReturnType<typeof templatePayload> | undefined;
    const values = candidate?.config.fields.map(field => candidate.values[field]);
    try { if (template && values && values.every(value => typeof value === "string" && value.trim() && value.length <= 256)) prepared = templatePayload(template, values); } catch { /* Template was changed, paused or no longer supported. */ }
    if (!candidate || !prepared || !values) { job.status = "skipped"; job.reason = "Consent, registration, booking, template or message values need review."; updateAutomationNextRun(state); return undefined; }
    const contact = state.contacts.find(item => item.phone === job.phone)!;
    job.status = "sending"; job.attemptedAt = new Date(now).toISOString();
    (state.outgoing ||= []).push({ requestId: job.id, requestHash: job.key, actor: "system:whatsapp-automation", contactId: contact.id, phone: job.phone, kind: "automation", text: prepared.text, createdAt: job.attemptedAt, status: "sending" });
    db.auditLogs.push({ id: randomUUID(), user_email: "system:whatsapp-automation", action: "WHATSAPP_AUTOMATION_ATTEMPTED", entity_name: "whatsapp_message", entity_id: job.id, changes: { kind: job.kind, templateId: candidate.config.templateId }, created_at: job.attemptedAt });
    updateAutomationNextRun(state);
    return { job: { ...job }, values, payload: prepared.template };
  }, { maxConflictRetries: 8 });
  if (!claim) return { processed: 0 };
  let canSend = false;
  try {
    const db = await readDatabase(), current = db.whatsapp?.automationJobs?.find(item => item.id === claim.job.id && item.status === "sending");
    const candidate = current && automationCandidate(db, current);
    const verified = Boolean(secret && account && phoneId && db.whatsapp?.lastVerifiedWebhook?.fingerprint === whatsappWebhookFingerprint(secret, account, phoneId));
    canSend = Boolean(verified && candidate && JSON.stringify(candidate.config.fields.map(field => candidate.values[field])) === JSON.stringify(claim.values));
  } catch { /* Fail closed when current consent and settings cannot be read. */ }
  let status: "accepted" | "rejected" | "uncertain" = canSend ? "uncertain" : "rejected", providerId: string | undefined, stopDispatch = false;
  if (canSend) try {
    const response = await fetch(`https://graph.facebook.com/v27.0/${phoneId}/messages`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", to: claim.job.phone, type: "template", template: claim.payload }), redirect: "error", signal: AbortSignal.timeout(8000) });
    stopDispatch = [401, 403, 429].includes(response.status) || response.status >= 500;
    if (response.ok) { const data = await response.json(); if (typeof data?.messages?.[0]?.id === "string" && data.messages[0].id.length > 0 && data.messages[0].id.length <= 256) { status = "accepted"; providerId = data.messages[0].id; } }
    else if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) status = "rejected";
  } catch { /* A lost response may still mean the provider accepted the send. */ }
  await transaction(db => {
    const state = whatsAppState(db), job = state.automationJobs?.find(item => item.id === claim.job.id), outgoing = state.outgoing?.find(item => item.requestId === claim.job.id);
    if (job?.status === "sending") { job.status = status; job.providerId = providerId; job.reason = status === "accepted" ? undefined : status === "uncertain" ? "Check Meta before sending again." : "Send was blocked or rejected; review the automation."; }
    if (outgoing?.status === "sending") { outgoing.status = status; outgoing.providerId = providerId; }
    if (status === "uncertain" || stopDispatch) state.automationRetryAt = new Date(Date.now() + 15 * 60000).toISOString();
    updateAutomationNextRun(state);
  }, { maxConflictRetries: 8 });
  return { processed: 1, status };
}
