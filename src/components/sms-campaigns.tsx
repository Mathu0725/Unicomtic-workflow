"use client";

type Campaign = { id: string; kind: string; createdAt: string; scheduledAt?: string; paused: boolean; counts: Record<string, number>; total: number; units: number };
type Worker = { lastProcessedAt: string | null; lastErrorAt: string | null; providerRetryAt: string | null; pending: number; oldestPendingAt: string | null; stale: boolean };
type Props = { campaigns: Campaign[]; worker?: Worker; unitPrice?: number; busy: boolean; run: (body: unknown) => Promise<unknown>; reload: () => unknown };

export function SmsCampaigns({ campaigns, worker, unitPrice, busy, run, reload }: Props) {
  return <div className="space-y-4">
    <div className="rounded-lg border bg-slate-50 p-3 text-sm" aria-live="polite">
      <p><strong>SMS worker:</strong> {worker?.lastProcessedAt ? `Last processed ${new Date(worker.lastProcessedAt).toLocaleString("en-GB", { timeZone: "Asia/Colombo" })}` : "No SMS processing recorded yet"} · {worker?.pending || 0} ready to send</p>
      {worker?.stale && <p className="font-semibold text-red-700">SMS are waiting and the worker has not processed them recently. Check the protected scheduler and server logs.</p>}
      {worker?.providerRetryAt && <p className="font-semibold text-amber-800">Sending is temporarily paused after a provider error. The worker will check again after {new Date(worker.providerRetryAt).toLocaleString("en-GB", { timeZone: "Asia/Colombo" })}. Review uncertain messages before retrying them.</p>}
      {worker?.lastErrorAt && (!worker.lastProcessedAt || worker.lastErrorAt > worker.lastProcessedAt) && <p className="font-semibold text-red-700">The SMS worker reported an error. Check the server logs and Text.lk configuration.</p>}
      <button type="button" className="font-semibold text-blue-700 underline" onClick={() => void reload()}>Refresh status</button>
      <p className="mt-1 text-xs text-slate-600">Updates every 15 seconds while Campaigns is open. Accepted means Text.lk accepted the request; handset delivery is not verified.</p>
    </div>
    {!campaigns.length && <p className="text-sm text-slate-500">No SMS campaigns yet.</p>}
    {campaigns.map(campaign => <article key={campaign.id} className="space-y-2 rounded-lg border p-3 text-sm">
      <p><strong>{campaign.kind.replaceAll("_", " ")}</strong> · {new Date(campaign.createdAt).toLocaleString("en-GB", { timeZone: "Asia/Colombo" })} · {campaign.total} messages · {campaign.units} estimated units {campaign.paused && <span className="font-bold text-amber-700">· Paused</span>}</p>
      {unitPrice != null && <p className="text-xs text-slate-600">Estimated campaign total LKR {(campaign.units * unitPrice).toFixed(2)} at the current unit price, including cancelled messages. Actual provider charges may differ.</p>}
      {campaign.scheduledAt && <p>Scheduled: {new Date(campaign.scheduledAt).toLocaleString("en-GB", { timeZone: "Asia/Colombo" })} Sri Lanka time</p>}
      <p className="text-xs text-slate-600">{Object.entries(campaign.counts).map(([status, count]) => `${status}: ${count}`).join(" · ")}</p>
      <a className="font-semibold text-blue-700 underline" href={`/admin/sms?campaignId=${encodeURIComponent(campaign.id)}`}>View campaign history</a>
      {(campaign.counts.queued || 0) > 0 && <div className="flex flex-wrap gap-3">
        <button type="button" disabled={busy} className="font-semibold text-blue-700 disabled:opacity-50" onClick={() => void run({ action: campaign.paused ? "resume_campaign" : "pause_campaign", campaignId: campaign.id })}>{campaign.paused ? "Resume campaign" : "Pause campaign"}</button>
        <button type="button" disabled={busy} className="font-semibold text-red-700 disabled:opacity-50" onClick={() => { if (window.confirm("Cancel all queued messages in this campaign? Messages already being sent cannot be recalled.")) void run({ action: "cancel_campaign", campaignId: campaign.id }); }}>Cancel remaining</button>
      </div>}
    </article>)}
  </div>;
}
