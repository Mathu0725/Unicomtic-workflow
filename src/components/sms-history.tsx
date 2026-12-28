"use client";
import { useState } from "react";
import { inputClass, Notice, useLiveData } from "@/components/live-data";

type Props = { busy: boolean; run: (body: unknown) => Promise<unknown>; studentId?: string; campaignId?: string; clearScope: () => void };
export function SmsHistory({ busy, run, studentId = "", campaignId = "", clearScope }: Props) {
  const [page, setPage] = useState(1), [search, setSearch] = useState(""), [status, setStatus] = useState(""), [kind, setKind] = useState(""), [from, setFrom] = useState(""), [to, setTo] = useState("");
  const params = new URLSearchParams({ page: String(page), search, status, kind, from, to, studentId, campaign: campaignId });
  const { data, error, reload } = useLiveData(`/api/admin/sms/history?${params}`, 15000);
  const update = (setter: (value: string) => void, value: string) => { setPage(1); setter(value); };
  const resolve = async (id: string, outcome: "accepted" | "failed") => {
    if (!window.confirm(`Have you checked Text.lk and confirmed this message was ${outcome === "accepted" ? "accepted" : "not accepted"}?`)) return;
    const result = await run({ action: "resolve", id, outcome });
    if (result) await reload();
  };
  return <div className="space-y-3">
    <p className="text-xs text-slate-500">History refreshes every 15 seconds while open. Accepted means the provider accepted the request; handset delivery is not verified. Check uncertain messages with Text.lk before resolving them. SMS history, including unresolved entries, is automatically removed after 90 days.</p>
    <button type="button" className="text-sm font-semibold text-blue-700 underline" onClick={() => void reload()}>Refresh history</button>
    {(studentId || campaignId) && <p className="rounded bg-blue-50 p-2 text-sm">{studentId ? "Showing linked messages for this student. Direct-number messages are not linked to students." : "Showing messages for the selected campaign."} <button type="button" className="font-semibold text-blue-700 underline" onClick={clearScope}>Show all messages</button></p>}
    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
      <label className="text-xs font-semibold">Name, number or campaign<input className={inputClass} value={search} onChange={e => update(setSearch, e.target.value)} /></label>
      <label className="text-xs font-semibold">Status<select className={inputClass} value={status} onChange={e => update(setStatus, e.target.value)}><option value="">All</option>{["queued", "sending", "accepted", "failed", "uncertain", "skipped", "cancelled", "expired"].map(s => <option key={s}>{s}</option>)}</select></label>
      <label className="text-xs font-semibold">Reminder type<select className={inputClass} value={kind} onChange={e => update(setKind, e.target.value)}><option value="">All</option>{["application_pending", "workshop_unbooked", "workshop_booked", "attendance_pending", "workshop_missed", "workshop_tomorrow", "direct"].map(s => <option key={s} value={s}>{s.replaceAll("_", " ")}</option>)}</select></label>
      <label className="text-xs font-semibold">From (Sri Lanka)<input type="date" className={inputClass} value={from} onChange={e => update(setFrom, e.target.value)} /></label>
      <label className="text-xs font-semibold">To (Sri Lanka)<input type="date" className={inputClass} value={to} onChange={e => update(setTo, e.target.value)} /></label>
    </div>
    <Notice error>{error}</Notice>
    <div className="flex flex-wrap gap-3 text-sm"><span>{data?.total ?? 0} matching messages</span><a href={`/api/admin/sms/history?${new URLSearchParams({ search, status, kind, from, to, studentId, campaign: campaignId, export: "csv" })}`} className="font-semibold text-blue-700 underline">Download CSV</a>{data?.total > 5000 && <span className="text-amber-800">Export is limited to the first 5,000 matches; narrow the filters for the rest.</span>}</div>
    <div className="overflow-auto rounded-lg border"><table className="w-full text-left text-sm"><thead className="bg-slate-50"><tr><th className="p-2">Created</th><th className="p-2">Student / phone</th><th className="p-2">Type</th><th className="p-2">Status</th><th className="p-2">Units</th><th className="p-2">Details</th></tr></thead><tbody>{data?.rows.map((j: any) => <tr key={j.id} className="border-t"><td className="p-2">{new Date(j.createdAt).toLocaleString("en-GB", { timeZone: "Asia/Colombo" })}</td><td className="p-2">{j.name}<br />{j.phone}</td><td className="p-2">{j.kind.replaceAll("_", " ")}</td><td className="p-2">{j.status}</td><td className="p-2">{j.segments}</td><td className="p-2">{j.error || j.providerId || "—"}{j.status === "uncertain" && <div className="flex gap-2"><button type="button" disabled={busy} className="font-semibold text-blue-700" onClick={() => void resolve(j.id, "accepted")}>Mark accepted</button><button type="button" disabled={busy} className="font-semibold text-red-700" onClick={() => void resolve(j.id, "failed")}>Mark not accepted</button></div>}</td></tr>)}</tbody></table></div>
    <div className="flex items-center gap-3 text-sm"><button type="button" disabled={page <= 1} onClick={() => setPage(page - 1)} className="font-semibold text-blue-700 disabled:opacity-40">Previous</button><span>Page {page}</span><button type="button" disabled={!data || page * data.pageSize >= data.total} onClick={() => setPage(page + 1)} className="font-semibold text-blue-700 disabled:opacity-40">Next</button></div>
  </div>;
}
