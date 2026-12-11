import { createHash, createHmac } from "node:crypto";
import type { DatabaseStore } from "../data/store";
import { appSecret } from "../security/secrets";
import { matchingAudience, type AudienceFilters } from "./audience";
import type { MetaTemplate } from "./templates";
import type { WhatsAppCampaignField, WhatsAppState } from "./types";

export const CAMPAIGN_LIMIT = 500;
export function campaignAudience(db: DatabaseStore, filters: AudienceFilters, template: MetaTemplate, fields: WhatsAppCampaignField[], dailyLimit: number, name: string, mediaId?: string, urlFields: WhatsAppCampaignField[] = []) {
  const result = matchingAudience(db, filters);
  const eligible = result.rows.filter(row => row.eligible);
  const hash = createHmac("sha256", appSecret()).update(JSON.stringify({ filters, template, fields, urlFields, dailyLimit, name, mediaId, recipients: eligible.map(row => [row.id, row.phone, row.reference, row.intake, campaignValues(db, row, fields), campaignValues(db, row, urlFields)]) })).digest("hex");
  return { ...result, eligible, hash };
}

export const templateFingerprint = (template: MetaTemplate) => createHash("sha256").update(JSON.stringify(template)).digest("hex");

export function campaignValues(db: DatabaseStore, row: ReturnType<typeof matchingAudience>["rows"][number], fields: WhatsAppCampaignField[]) {
  const intake = db.campaigns.find(item => item.id === row.intake)?.title || "";
  const values: Record<WhatsAppCampaignField, string> = { name: row.name, reference: row.reference, intake, district: row.district };
  return fields.map(field => values[field]);
}

export function updateCampaignNextRun(state: WhatsAppState) {
  const retry = Date.parse(state.campaignRetryAt || ""), times: number[] = [];
  for (const campaign of state.campaigns || []) {
    for (const item of campaign.recipients) if (item.status === "sending") times.push(Date.parse(item.attemptedAt || campaign.createdAt) + 120000);
    if (!["running", "scheduled"].includes(campaign.status)) continue;
    if (campaign.recipients.some(item => item.status === "queued")) { const deferred = Date.parse(campaign.deferredUntil || ""); times.push(Math.max(Date.parse(campaign.scheduledAt || campaign.createdAt), Number.isFinite(retry) ? retry : 0, Number.isFinite(deferred) ? deferred : 0)); }
  }
  const valid = times.filter(Number.isFinite);
  if (valid.length) state.campaignNextRun = new Date(valid.reduce((a, b) => Math.min(a, b), Infinity)).toISOString();
  else delete state.campaignNextRun;
}
