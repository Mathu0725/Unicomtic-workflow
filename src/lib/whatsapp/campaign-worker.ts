import { randomUUID } from "node:crypto";
import { readDatabase, transaction } from "../data/repository";
import type { DatabaseStore } from "../data/store";
import { matchingAudience } from "./audience";
import { campaignValues, templateFingerprint, updateCampaignNextRun } from "./campaigns";
import { whatsAppState } from "./consent";
import { templatePayload } from "./send";
import { listMetaTemplates } from "./templates";
import type { WhatsAppCampaign, WhatsAppCampaignRecipient, WhatsAppState } from "./types";
import { whatsappWebhookFingerprint } from "./webhook";

function verified(state: WhatsAppState, secret: string, account: string, phoneId: string) {
  return Boolean(secret && account && phoneId && state.lastVerifiedWebhook?.fingerprint === whatsappWebhookFingerprint(secret, account, phoneId));
}
function eligible(db: DatabaseStore, campaign: WhatsAppCampaign, recipient: WhatsAppCampaignRecipient) {
  const row = matchingAudience(db, campaign.filters).rows.find(item => item.id === recipient.studentId);
  const contacts = whatsAppState(db).contacts.filter(item => item.phone === recipient.phone);
  return Boolean(row?.eligible && row.phone.replace(/^\+/, "") === recipient.phone && row.reference === recipient.reference && contacts.length === 1 && JSON.stringify(campaignValues(db, row, campaign.fields)) === JSON.stringify(recipient.values) && JSON.stringify(campaignValues(db, row, campaign.urlFields || [])) === JSON.stringify(recipient.urlValues || []));
}
function finish(campaign: WhatsAppCampaign) {
  if (["running", "scheduled"].includes(campaign.status) && !campaign.recipients.some(item => item.status === "queued" || item.status === "sending")) campaign.status = "completed";
}

/** One provider request at most per scheduler invocation. A lost response is never retried. */
export async function runWhatsAppCampaign() {
  const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID || "", token = process.env.WHATSAPP_ACCESS_TOKEN || "", account = process.env.WHATSAPP_MESSAGING_ACCOUNT_ID || "", secret = process.env.WHATSAPP_APP_SECRET || "";
  const prepared = await transaction(db => {
    const state = whatsAppState(db), now = Date.now();
    for (const campaign of state.campaigns || []) {
      for (const recipient of campaign.recipients) if (recipient.status === "sending" && Date.parse(recipient.attemptedAt || campaign.createdAt) + 120000 <= now) {
        recipient.status = "uncertain"; recipient.reason = "Worker interrupted; check Meta before sending again.";
        const outgoing = state.outgoing?.find(item => item.requestId === recipient.id);
        if (outgoing?.status === "sending") outgoing.status = "uncertain";
      }
      finish(campaign);
    }
    if (!verified(state, secret, account, phoneId)) state.campaignRetryAt = new Date(now + 300000).toISOString();
    else if (state.campaignRetryAt && Date.parse(state.campaignRetryAt) <= now) delete state.campaignRetryAt;
    updateCampaignNextRun(state);
    return !!state.campaignNextRun && Date.parse(state.campaignNextRun) <= now && verified(state, secret, account, phoneId);
  }, { maxConflictRetries: 8 });
  if (!prepared) return { processed: 0 };
  let templates: Awaited<ReturnType<typeof listMetaTemplates>>["templates"];
  try {
    if (!/^\d{1,32}$/.test(phoneId) || !token) throw new Error("Not configured");
    templates = (await listMetaTemplates()).templates;
  } catch {
    await transaction(db => { const state = whatsAppState(db); state.campaignRetryAt = new Date(Date.now() + 300000).toISOString(); updateCampaignNextRun(state); }, { maxConflictRetries: 8 });
    return { processed: 0, delayed: true };
  }
  const claim = await transaction(db => {
    const state = whatsAppState(db), now = Date.now();
    if (!verified(state, secret, account, phoneId) || (state.campaignRetryAt && Date.parse(state.campaignRetryAt) > now)) { updateCampaignNextRun(state); return undefined; }
    const attempted = (state.campaigns || []).flatMap(item => item.recipients).filter(item => item.attemptedAt && Date.parse(item.attemptedAt) > now - 86400000);
    if (attempted.length >= 50) { state.campaignRetryAt = new Date(Math.min(...attempted.map(item => Date.parse(item.attemptedAt!))) + 86400000).toISOString(); updateCampaignNextRun(state); return undefined; }
    const campaign = (state.campaigns || []).find(item => ["running", "scheduled"].includes(item.status) && Date.parse(item.scheduledAt || item.createdAt) <= now && (!item.deferredUntil || Date.parse(item.deferredUntil) <= now) && item.recipients.some(recipient => recipient.status === "queued"));
    if (!campaign) { updateCampaignNextRun(state); return undefined; }
    const recent = campaign.recipients.filter(item => item.attemptedAt && Date.parse(item.attemptedAt) > now - 86400000);
    if (recent.length >= campaign.dailyLimit) { campaign.deferredUntil = new Date(Math.min(...recent.map(item => Date.parse(item.attemptedAt!))) + 86400000).toISOString(); updateCampaignNextRun(state); return undefined; }
    const template = templates.find(item => item.id === campaign.templateId);
    if (!template || templateFingerprint(template) !== campaign.templateHash || template.category !== (campaign.scope === "marketing" ? "MARKETING" : "UTILITY") || template.status !== "APPROVED" || (campaign.mediaId && !state.mediaUploads?.some(item => item.id === campaign.mediaId && item.actor === campaign.creator && item.phoneId === phoneId && Date.parse(item.createdAt) > now - 29 * 86400000))) {
      campaign.status = "paused"; campaign.pauseReason = "Template changed or is no longer approved. Review the campaign."; updateCampaignNextRun(state); return undefined;
    }
    const recipient = campaign.recipients.find(item => item.status === "queued")!;
    if (!eligible(db, campaign, recipient)) { recipient.status = "skipped"; recipient.reason = "Consent, contact, audience or message values changed."; finish(campaign); updateCampaignNextRun(state); return undefined; }
    let payload: ReturnType<typeof templatePayload>;
    try { payload = templatePayload(template, recipient.values, campaign.mediaId, recipient.urlValues || []); } catch { campaign.status = "paused"; campaign.pauseReason = "Template settings need review."; updateCampaignNextRun(state); return undefined; }
    campaign.status = "running"; recipient.status = "sending"; recipient.attemptedAt = new Date(now).toISOString();
    const contact = state.contacts.find(item => item.phone === recipient.phone)!;
    (state.outgoing ||= []).push({ requestId: recipient.id, requestHash: campaign.id, actor: "system:whatsapp-campaign", contactId: contact.id, phone: recipient.phone, kind: "campaign", text: payload.text, mediaId: campaign.mediaId, createdAt: recipient.attemptedAt, status: "sending" });
    db.auditLogs.push({ id: randomUUID(), user_email: "system:whatsapp-campaign", action: "WHATSAPP_CAMPAIGN_ATTEMPTED", entity_name: "whatsapp_campaign", entity_id: campaign.id, changes: { templateId: campaign.templateId }, created_at: recipient.attemptedAt });
    updateCampaignNextRun(state);
    return { campaignId: campaign.id, recipient: { ...recipient }, payload: payload.template };
  }, { maxConflictRetries: 8 });
  if (!claim) return { processed: 0 };
  let canSend = false;
  try {
    const db = await readDatabase(), state = whatsAppState(db), campaign = state.campaigns?.find(item => item.id === claim.campaignId && item.status === "running"), recipient = campaign?.recipients.find(item => item.id === claim.recipient.id && item.status === "sending");
    canSend = Boolean(campaign && recipient && verified(state, secret, account, phoneId) && eligible(db, campaign, recipient));
  } catch { /* Fail closed when current consent cannot be checked. */ }
  let status: "accepted" | "rejected" | "uncertain" = canSend ? "uncertain" : "rejected", providerId: string | undefined, stop = false;
  if (canSend) try {
    const response = await fetch(`https://graph.facebook.com/v27.0/${phoneId}/messages`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", to: claim.recipient.phone, type: "template", template: claim.payload }), redirect: "error", signal: AbortSignal.timeout(8000) });
    stop = [401, 403, 429].includes(response.status) || response.status >= 500;
    if (response.ok) { const data = await response.json(); if (typeof data?.messages?.[0]?.id === "string" && data.messages[0].id.length > 0 && data.messages[0].id.length <= 256) { status = "accepted"; providerId = data.messages[0].id; } }
    else if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) status = "rejected";
  } catch { /* An unconfirmed send may have reached Meta. */ }
  await transaction(db => {
    const state = whatsAppState(db), campaign = state.campaigns?.find(item => item.id === claim.campaignId), recipient = campaign?.recipients.find(item => item.id === claim.recipient.id), outgoing = state.outgoing?.find(item => item.requestId === claim.recipient.id);
    if (recipient?.status === "sending") { recipient.status = status; recipient.providerId = providerId; recipient.reason = status === "accepted" ? undefined : status === "uncertain" ? "Check Meta before sending again." : "Send was blocked or rejected."; }
    if (outgoing?.status === "sending") { outgoing.status = status; outgoing.providerId = providerId; }
    if (campaign) finish(campaign);
    if (status === "uncertain" || stop) state.campaignRetryAt = new Date(Date.now() + 900000).toISOString();
    updateCampaignNextRun(state);
  }, { maxConflictRetries: 8 });
  return { processed: 1, status };
}
