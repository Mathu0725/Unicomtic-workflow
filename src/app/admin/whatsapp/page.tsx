"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowLeft, Headphones, MessageCircle, RefreshCw, Search, UserRound } from "lucide-react";
import { api } from "@/lib/client/api";
import { WhatsAppAudience, WhatsAppTemplates, WhatsAppAutomations } from "@/components/whatsapp-center-tools";
import WhatsAppConnectionStatus from "@/components/whatsapp-connection";
import { WhatsAppReply } from "@/components/whatsapp-send";
import WhatsAppCampaigns from "@/components/whatsapp-campaigns";

type Message = { id: string; at: string; type: string; text?: string; mediaId?: string; replyToMessageId?: string; direction?: "inbound" | "outbound"; status?: string };
type Conversation = { id: string; phone?: string; bsuid?: string; displayName?: string; lastMessage: Message; lastInboundMessageId?: string; lastInboundAt?: string; unreadCount: number; messages: Message[] };
type Inbox = { configured: boolean; conversations: Conversation[]; statuses: { key: string; messageId: string; status: string; at: string }[] };
const nameOf = (chat: Conversation) => chat.displayName || (chat.phone ? `+${chat.phone}` : chat.bsuid || "Unknown contact");
const description = (message: Message) => message.text || `[${message.type || "message"}]`;
const timeOf = (date: string) => new Date(date).toLocaleString("en-LK", { timeZone: "Asia/Colombo", hour: "numeric", minute: "2-digit" });
const dateOf = (date: string) => new Date(date).toLocaleDateString("en-LK", { timeZone: "Asia/Colombo", day: "numeric", month: "short", year: "numeric" });

function WhatsAppInbox() {
  const [data, setData] = useState<Inbox | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    try { setData(await api("/api/admin/whatsapp")); setError(""); }
    catch (err) { setError(err instanceof Error ? err.message : "Could not load WhatsApp activity."); }
  }, []);
  useEffect(() => {
    void load();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void load(); }, 15000);
    return () => window.clearInterval(timer);
  }, [load]);
  const selected = data?.conversations.find(chat => chat.id === selectedId);
  const lastId = selected?.lastInboundMessageId;
  const unread = selected?.unreadCount || 0;
  useEffect(() => {
    if (!selectedId || !lastId || !unread) return;
    let active = true;
    api("/api/admin/whatsapp", { action: "mark_read", contactId: selectedId, messageId: lastId })
      .then(() => { if (active) void load(); })
      .catch(err => { if (active) setError(err instanceof Error ? err.message : "Could not mark conversation as read."); });
    return () => { active = false; };
  }, [selectedId, lastId, unread, load]);
  const chats = useMemo(() => (data?.conversations || []).filter(chat => `${nameOf(chat)} ${chat.phone || ""} ${chat.bsuid || ""}`.toLowerCase().includes(query.toLowerCase().trim())), [data, query]);

  return <div className="mx-auto max-w-7xl space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><p className="text-xs font-bold uppercase tracking-widest text-emerald-700">Customer conversations</p><h1 className="mt-1 text-2xl font-bold text-slate-900">WhatsApp Center</h1><p className="mt-1 text-sm text-slate-500">Your incoming WhatsApp messages in one place.</p></div>
      <button onClick={() => void load()} type="button" className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"><RefreshCw className="h-4 w-4" /> Refresh</button>
    </div>
    {error && <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-700">{error}</p>}
    <div className="flex h-[min(700px,calc(100dvh-220px))] min-h-[440px] overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
      <section aria-label="Conversations" className={`${selectedId ? "hidden md:flex" : "flex"} w-full shrink-0 flex-col border-r border-slate-200 md:w-[340px] lg:w-[390px]`}>
        <div className="border-b border-slate-100 p-4"><div className="flex items-center justify-between"><h2 className="text-lg font-bold text-slate-900">Chats</h2><span className="rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700">{data?.conversations.length || 0}</span></div><div className="relative mt-4"><Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-slate-400" /><input aria-label="Search conversations" value={query} onChange={e => setQuery(e.target.value)} placeholder="Search name or number" className="w-full rounded-xl border-0 bg-slate-100 py-2.5 pl-9 pr-3 text-sm text-slate-800 outline-none focus:ring-2 focus:ring-emerald-500" /></div></div>
        <div className="min-h-0 flex-1 overflow-y-auto">{!data ? <p className="p-6 text-sm text-slate-500">Loading conversations…</p> : chats.length === 0 ? <div className="px-6 py-12 text-center"><MessageCircle className="mx-auto h-8 w-8 text-slate-300" /><p className="mt-3 text-sm font-semibold text-slate-600">{query ? "No matching conversations" : "No messages yet"}</p><p className="mt-1 text-xs leading-5 text-slate-400">{query ? "Try another name or number." : "New messages will appear here once the webhook is connected."}</p></div> : chats.map(chat => <button type="button" key={chat.id} onClick={() => setSelectedId(chat.id)} aria-pressed={selectedId === chat.id} className={`flex w-full items-center gap-3 border-b border-slate-50 px-4 py-4 text-left hover:bg-slate-50 ${selectedId === chat.id ? "bg-emerald-50" : ""}`}><span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-emerald-700"><UserRound className="h-5 w-5" /></span><span className="min-w-0 flex-1"><span className="flex items-center justify-between gap-2"><span className="truncate text-sm font-semibold text-slate-800">{nameOf(chat)}</span><span className="shrink-0 text-[11px] text-slate-400">{timeOf(chat.lastMessage.at)}</span></span><span className="mt-1 flex items-center justify-between gap-2"><span className="truncate text-xs text-slate-500">{description(chat.lastMessage)}</span>{chat.unreadCount > 0 && <span className="rounded-full bg-emerald-600 px-2 py-0.5 text-[10px] font-bold text-white">{chat.unreadCount}</span>}</span></span></button>)}</div>
        <div className="border-t border-slate-100 px-4 py-3 text-xs text-slate-400">New activity appears at the top · Refreshes every 15 seconds</div>
      </section>
      <section aria-label="Conversation" className={`${selectedId ? "flex" : "hidden md:flex"} min-w-0 flex-1 flex-col bg-[#f4f1eb]`}>
        {selected ? <><div className="flex items-center gap-3 border-b border-slate-200 bg-white px-4 py-3"><button type="button" aria-label="Back to chats" onClick={() => setSelectedId(null)} className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 md:hidden"><ArrowLeft className="h-5 w-5" /></button><span className="flex h-10 w-10 items-center justify-center rounded-full bg-emerald-100 text-emerald-700"><UserRound className="h-5 w-5" /></span><div className="min-w-0"><h2 className="truncate text-sm font-bold text-slate-900">{nameOf(selected)}</h2><p className="truncate text-xs text-slate-500">{selected.phone ? `+${selected.phone}` : "WhatsApp contact"}</p></div></div><div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4 sm:p-6"><p className="text-center text-xs text-slate-500">Showing the latest 100 messages</p>{selected.messages.map(message => <div key={message.id} className={`max-w-[90%] rounded-2xl px-4 py-3 shadow-sm sm:max-w-[75%] ${message.direction === "outbound" ? "ml-auto rounded-tr-sm bg-emerald-100" : "rounded-tl-sm bg-white"}`}>{message.replyToMessageId && <p className="mb-2 border-l-2 border-emerald-500 pl-2 text-xs text-emerald-700">Reply to a previous message</p>}{message.mediaId && <img src={`/api/admin/whatsapp/media?message=${encodeURIComponent(message.id)}`} alt="WhatsApp image (may expire)" loading="lazy" className="mb-2 max-h-72 max-w-full rounded-lg" />}{(message.text || !message.mediaId) && <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-slate-800">{description(message)}</p>}<p className="mt-2 text-right text-[10px] text-slate-400">{dateOf(message.at)} · {timeOf(message.at)}{message.direction === "outbound" && ` · ${message.status || "pending"}`}</p></div>)}</div><WhatsAppReply key={selected.id} contactId={selected.id} lastInboundAt={selected.lastInboundAt} onAccepted={() => void load()} /></> : <div className="m-auto px-6 text-center"><span className="mx-auto flex h-20 w-20 items-center justify-center rounded-full bg-emerald-100 text-emerald-600"><MessageCircle className="h-10 w-10" /></span><h2 className="mt-5 text-xl font-semibold text-slate-700">Your WhatsApp inbox</h2><p className="mx-auto mt-2 max-w-xs text-sm leading-6 text-slate-500">Choose a conversation to read incoming messages. New replies appear at the top of your chat list.</p><div className="mt-6 inline-flex items-center gap-2 rounded-full bg-white px-4 py-2 text-xs text-slate-500"><Headphones className="h-4 w-4 text-emerald-600" /> Support calls: +94 74 003 0977</div></div>}
      </section>
    </div>
    <details className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-600"><summary className="cursor-pointer font-semibold text-slate-700">Delivery events ({data?.statuses.length || 0})</summary>{!data?.statuses.length ? <p className="mt-3 text-slate-400">No delivery events received yet.</p> : <ul className="mt-3 divide-y divide-slate-100">{data.statuses.map(status => <li key={status.key} className="break-all py-2"><strong>{status.status}</strong> · {status.messageId} <span className="text-xs text-slate-400"> · {dateOf(status.at)} {timeOf(status.at)}</span></li>)}</ul>}</details>
  </div>;
}

export default function WhatsAppPage() {
  const [tab, setTab] = useState<"inbox" | "templates" | "audience" | "campaigns" | "automations">("inbox");
  return <div className="space-y-4"><WhatsAppConnectionStatus /><nav aria-label="WhatsApp Center sections" className="flex flex-wrap gap-2">{([ ["inbox", "Inbox"], ["templates", "Templates"], ["audience", "Audience"], ["campaigns", "Campaigns"], ["automations", "Automations"] ] as const).map(([id, label]) => <button key={id} type="button" aria-pressed={tab === id} onClick={() => setTab(id)} className={`rounded-lg px-4 py-2 text-sm font-semibold ${tab === id ? "bg-emerald-700 text-white" : "border border-slate-200 bg-white text-slate-600 hover:bg-slate-50"}`}>{label}</button>)}</nav>{tab === "inbox" ? <WhatsAppInbox /> : tab === "templates" ? <WhatsAppTemplates /> : tab === "audience" ? <WhatsAppAudience /> : tab === "campaigns" ? <WhatsAppCampaigns /> : <WhatsAppAutomations />}</div>;
}
