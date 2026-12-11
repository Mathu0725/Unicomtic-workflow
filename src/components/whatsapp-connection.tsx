"use client";

import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, CircleAlert, RefreshCw, ShieldCheck } from "lucide-react";
import { api } from "@/lib/client/api";
import type { WhatsAppConnection } from "@/lib/whatsapp/connection";

const label = { connected: "Connected", not_configured: "Not configured", needs_attention: "Needs attention", not_verified: "Not verified", received: "Received" } as const;
const color = { connected: "bg-emerald-50 text-emerald-700", not_configured: "bg-amber-50 text-amber-800", needs_attention: "bg-rose-50 text-rose-700", not_verified: "bg-slate-100 text-slate-600", received: "bg-emerald-50 text-emerald-700" } as const;

export default function WhatsAppConnectionStatus() {
  const [data, setData] = useState<WhatsAppConnection | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const check = useCallback(async () => {
    setBusy(true); setError("");
    try { setData(await api("/api/admin/whatsapp/connection")); }
    catch (err) { setData(null); setError(err instanceof Error ? err.message : "Could not check connection."); }
    finally { setBusy(false); }
  }, []);
  useEffect(() => { void check(); }, [check]);
  return <section aria-label="WhatsApp connection status" className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
    <div className="flex flex-wrap items-start justify-between gap-3"><div className="flex gap-3"><span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700"><ShieldCheck className="h-5 w-5" aria-hidden="true" /></span><div><h2 className="font-bold text-slate-900">Connection status</h2><p className="mt-1 text-xs text-slate-500">Meta account access, phone number and webhook setup</p></div></div><button type="button" onClick={() => void check()} disabled={busy} className="inline-flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"><RefreshCw className={`h-4 w-4 ${busy ? "animate-spin" : ""}`} aria-hidden="true" />{busy ? "Checking…" : "Check connection"}</button></div>
    {error && <p role="alert" className="mt-4 rounded-lg bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}
    {!data && !error && <p role="status" className="mt-4 text-sm text-slate-500">Checking connection…</p>}
    {data && <><div className="mt-4 grid gap-3 lg:grid-cols-3">{([
      ["Meta API access", data.api], ["Business phone number", data.phone], ["Webhook delivery", data.webhook],
    ] as const).map(([title, item]) => <div key={title} className="rounded-xl border border-slate-100 bg-slate-50/70 p-3"><div className="flex flex-wrap items-center justify-between gap-2"><span className="text-sm font-semibold text-slate-700">{title}</span><span className={`rounded-full px-2 py-1 text-[11px] font-semibold ${color[item.status]}`}>{label[item.status]}</span></div><p className="mt-2 text-xs leading-5 text-slate-500">{item.message}</p>{"lastReceivedAt" in item && item.lastReceivedAt && <p className="mt-1 text-xs text-slate-500">Last received: {new Date(item.lastReceivedAt).toLocaleString("en-LK", { timeZone: "Asia/Colombo" })}</p>}</div>)}</div>
      <details className="mt-3 rounded-xl border border-slate-100 px-3 py-2"><summary className="cursor-pointer text-xs font-semibold text-slate-600">Server configuration checklist</summary><p className="mt-2 text-xs text-slate-500">Only presence is checked. Values and webhook verification are not shown.</p><ul className="mt-2 grid gap-2 sm:grid-cols-2">{data.credentials.map(item => <li key={item.key} className="flex items-center gap-2 text-xs text-slate-600">{item.configured ? <CheckCircle2 className="h-4 w-4 text-emerald-600" aria-hidden="true" /> : <CircleAlert className="h-4 w-4 text-amber-600" aria-hidden="true" />}<span>{item.label}: <strong>{item.configured ? "Configured" : "Missing"}</strong></span></li>)}</ul></details>
      <p className="mt-3 text-xs leading-5 text-slate-500">Last checked {new Date(data.checkedAt).toLocaleString("en-LK", { timeZone: "Asia/Colombo" })} · API access does not confirm that messages can be received or sent.</p></>}
  </section>;
}
