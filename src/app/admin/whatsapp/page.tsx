"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/client/api";

type Message = { id: string; phone?: string; bsuid?: string; at: string; type: string; text?: string };
type Status = { key: string; messageId: string; status: string; at: string };
type Inbox = { configured: boolean; messages: Message[]; statuses: Status[] };

export default function WhatsAppPage() {
  const [data, setData] = useState<Inbox | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    try { setData(await api("/api/admin/whatsapp")); setError(""); }
    catch (err) { setError(err instanceof Error ? err.message : "Could not load WhatsApp activity."); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  return <main className="mx-auto max-w-6xl space-y-6 p-4 sm:p-6">
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div><h1 className="text-2xl font-bold text-slate-900">WhatsApp Center</h1><p className="mt-1 text-sm text-slate-600">Incoming messages and delivery events from your Meta webhook.</p></div>
      <button type="button" onClick={() => void load()} className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700">Refresh</button>
    </div>
    <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">Setup in progress. Incoming activity is available here; sending, staff replies, automation and campaigns are not yet available.</div>
    {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
    {!data ? <p className="text-sm text-slate-600">Loading…</p> : <>
      <p className="text-sm text-slate-600">Webhook credentials: <strong>{data.configured ? "configured" : "not configured"}</strong>. This does not confirm that Meta is connected.</p>
      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <h2 className="text-lg font-semibold text-slate-900">Incoming messages</h2>
        <p className="mt-1 text-xs text-slate-500">Latest 100 messages. Unknown contacts are not linked to student records.</p>
        {data.messages.length === 0 ? <p className="mt-4 text-sm text-slate-500">No messages received yet.</p> :
          <ul className="mt-4 divide-y divide-slate-100">{data.messages.map(message => <li key={message.id} className="py-3">
            <div className="flex flex-wrap justify-between gap-2 text-xs text-slate-500"><span>{message.phone || message.bsuid || "Unknown contact"}</span><time dateTime={message.at}>{new Date(message.at).toLocaleString("en-LK", { timeZone: "Asia/Colombo" })}</time></div>
            <p className="mt-2 whitespace-pre-wrap break-words text-sm text-slate-800">{message.text || `[${message.type}]`}</p>
          </li>)}</ul>}
      </section>
      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <h2 className="text-lg font-semibold text-slate-900">Delivery events</h2>
        {data.statuses.length === 0 ? <p className="mt-4 text-sm text-slate-500">No delivery events received yet.</p> :
          <ul className="mt-4 divide-y divide-slate-100">{data.statuses.map(status => <li key={status.key} className="py-3 text-sm"><strong>{status.status}</strong> <span className="break-all text-slate-500">{status.messageId}</span> <time className="text-xs text-slate-500" dateTime={status.at}>{new Date(status.at).toLocaleString("en-LK", { timeZone: "Asia/Colombo" })}</time></li>)}</ul>}
      </section>
    </>}
  </main>;
}
