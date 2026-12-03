import type { SmsState } from "./types";

/** Derive summaries from the durable jobs so legacy campaigns remain visible. */
export function smsCampaignSummaries(state: SmsState) {
  const campaigns = new Map<string, { id: string; kind: string; createdAt: string; scheduledAt?: string; paused: boolean; counts: Record<string, number>; total: number; units: number }>();
  for (const job of state.jobs) {
    let campaign = campaigns.get(job.campaignId);
    if (!campaign) {
      campaign = { id: job.campaignId, kind: job.kind, createdAt: job.createdAt, scheduledAt: job.scheduledAt, paused: (state.pausedCampaignIds || []).includes(job.campaignId), counts: {}, total: 0, units: 0 };
      campaigns.set(job.campaignId, campaign);
    }
    campaign.total++;
    campaign.units += job.segments;
    campaign.counts[job.status] = (campaign.counts[job.status] || 0) + 1;
  }
  return [...campaigns.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
