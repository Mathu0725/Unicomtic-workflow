"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/client/api";
import type { MetaTemplate } from "@/lib/whatsapp/templates";
import type { WhatsAppAutomationConfig, WhatsAppAutomationField, WhatsAppAutomationKind } from "@/lib/whatsapp/types";

const definitions: { kind: WhatsAppAutomationKind; title: string; description: string }[] = [
  { kind: "registration_confirmation", title: "Registration confirmation", description: "After a new registration is saved." },
  { kind: "application_reminder", title: "Application reminder", description: "After a new registration if the application remains incomplete." },
  { kind: "workshop_confirmation", title: "Workshop confirmation", description: "After a new workshop booking is confirmed." },
  { kind: "workshop_reminder", title: "Workshop reminder", description: "Before a newly booked workshop begins." },
];
const labels: Record<WhatsAppAutomationField, string> = { name: "Student name", reference: "Registration reference", intake: "Intake name", workshop: "Workshop name", workshop_date: "Workshop date", workshop_time: "Workshop time", venue: "Workshop venue" };
type Data = { settings: Partial<Record<WhatsAppAutomationKind, WhatsAppAutomationConfig>>; workerReady: boolean; webhookReady: boolean; retryAt?: string; counts: Record<WhatsAppAutomationKind, { waiting: number; queued: number; accepted: number; review: number }>; recent: { id: string; kind: WhatsAppAutomationKind; status: string; dueAt: string; reason?: string }[] };
const input = "mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700";

export default function WhatsAppAutomationsPanel() {
  const [data, setData] = useState<Data | null>(null);
  const [templates, setTemplates] = useState<MetaTemplate[]>([]);
  const [error, setError] = useState("");
  const [templateError, setTemplateError] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try { const settings = await api("/api/admin/whatsapp/automations"); setData(settings); setError(""); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not load automations."); return; }
    try { const result = await api("/api/admin/whatsapp/templates"); setTemplates(result.templates || []); setTemplateError(""); }
    catch { setTemplates([]); setTemplateError("Meta templates could not be loaded. You can still turn an enabled automation off."); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const save = async (body: Record<string, unknown>) => {
    setBusy(true); setError("");
    try { await api("/api/admin/whatsapp/automations", body); await load(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not save automation settings."); }
    finally { setBusy(false); }
  };
  return <div className="space-y-4"><div className="flex flex-wrap items-center justify-between gap-3"><div><h1 className="text-2xl font-bold text-slate-900">Automations</h1><p className="mt-1 text-sm text-slate-500">Control each automatic WhatsApp message separately.</p></div><button type="button" onClick={() => void load()} className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700">Refresh</button></div>
    <div className="rounded-xl border border-slate-200 bg-white p-4 text-sm leading-6 text-slate-600"><p>All automations start OFF. Only new registrations or bookings made after enabling are included. Each recipient must confirm WhatsApp updates consent; unsent jobs are cancelled when switched off.</p><p className="mt-1">Maximum 50 automatic attempts per rolling 24 hours. Meta charges may apply. Messages already in progress cannot be recalled. Use approved text utility templates with quick-reply, phone or fixed website buttons.</p><p className={`mt-1 font-semibold ${data?.workerReady ? "text-emerald-700" : "text-amber-700"}`}>Scheduler: {data ? data.workerReady ? "recently active" : "not recently active" : "checking…"} · Webhook: {data ? data.webhookReady ? "previously verified" : "not verified" : "checking…"}</p>{data?.retryAt && Date.parse(data.retryAt) > Date.now() && <p className="text-xs text-amber-800">Sending is paused until approximately {new Date(data.retryAt).toLocaleString("en-GB", { timeZone: "Asia/Colombo" })} Sri Lanka time.</p>}</div>
    {error && <p role="alert" className="rounded-xl bg-red-50 p-4 text-sm text-red-800">{error}</p>}
    {templateError && <p role="status" className="rounded-xl bg-amber-50 p-4 text-sm text-amber-800">{templateError}</p>}
    {!data ? <p className="text-sm text-slate-500">Loading automation settings…</p> : <div className="grid gap-4 lg:grid-cols-2">{definitions.map(definition => <AutomationCard key={`${definition.kind}:${data.settings[definition.kind]?.revision || "new"}`} definition={definition} config={data.settings[definition.kind]} count={data.counts[definition.kind]} templates={templates} busy={busy} onSave={save} />)}</div>}
    <div className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-500"><strong className="text-slate-700">Intake announcements</strong> · Use Campaigns to prepare and explicitly launch an announcement.</div>
    {data && <details className="rounded-xl border border-slate-200 bg-white p-4 text-sm"><summary className="cursor-pointer font-semibold text-slate-700">Recent automation activity</summary>{data.recent.length ? <ul className="mt-3 divide-y divide-slate-100">{data.recent.map(job => <li key={job.id} className="py-2 text-xs text-slate-600"><strong>{definitions.find(item => item.kind === job.kind)?.title}</strong> · {job.status} · {new Date(job.dueAt).toLocaleString("en-GB", { timeZone: "Asia/Colombo" })}{job.reason && <span> · {job.reason}</span>}</li>)}</ul> : <p className="mt-3 text-xs text-slate-500">No automation activity yet.</p>}</details>}
  </div>;
}

function AutomationCard({ definition, config, count, templates, busy, onSave }: { definition: typeof definitions[number]; config?: WhatsAppAutomationConfig; count?: Data["counts"][WhatsAppAutomationKind]; templates: MetaTemplate[]; busy: boolean; onSave: (body: Record<string, unknown>) => Promise<void> }) {
  const [templateId, setTemplateId] = useState(config?.templateId || "");
  const [fields, setFields] = useState<WhatsAppAutomationField[]>(config?.fields || []);
  const [days, setDays] = useState(config?.days || (definition.kind === "application_reminder" ? 7 : 1));
  const options = templates.filter(template => template.status === "APPROVED" && template.category === "UTILITY");
  const selected = options.find(template => template.id === templateId);
  const body = selected?.components.find(component => component.type.toUpperCase() === "BODY")?.text || "";
  const numbers = [...new Set([...body.matchAll(/\{\{(\d+)\}\}/g)].map(match => Number(match[1])))].sort((a, b) => a - b);
  const allowed = (Object.keys(labels) as WhatsAppAutomationField[]).filter(field => definition.kind.startsWith("workshop_") || ["name", "reference", "intake"].includes(field));
  const mappingValid = fields.length === numbers.length && numbers.every((number, index) => number === index + 1 && Boolean(fields[number - 1]));
  const enabled = Boolean(config?.enabled);
  return <article className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"><div className="flex items-start justify-between gap-3"><div><h2 className="font-bold text-slate-800">{definition.title}</h2><p className="mt-1 text-xs text-slate-500">{definition.description}</p></div><span className={`rounded-full px-3 py-1 text-xs font-bold ${enabled ? "bg-emerald-100 text-emerald-800" : "bg-slate-100 text-slate-600"}`}>{enabled ? "ON" : "OFF"}</span></div>
    <p className="text-xs text-slate-500">Waiting for consent: {count?.waiting || 0} · Queued: {count?.queued || 0} · Accepted: {count?.accepted || 0} · Review: {count?.review || 0}</p>
    <label className="block text-xs font-semibold text-slate-600">Approved utility template<select className={input} value={templateId} disabled={enabled || busy} onChange={event => { setTemplateId(event.target.value); setFields([]); }}><option value="">Select a template</option>{options.map(template => <option key={template.id} value={template.id}>{template.name} · {template.language}</option>)}</select></label>
    {selected && <p className="rounded-lg bg-slate-50 p-3 text-xs leading-5 text-slate-600">{body}</p>}
    {numbers.map(number => <label key={number} className="block text-xs font-semibold text-slate-600">Value for {`{{${number}}}`}<select className={input} value={fields[number - 1] || ""} disabled={enabled || busy} onChange={event => setFields(current => { const next = [...current]; next[number - 1] = event.target.value as WhatsAppAutomationField; return next; })}><option value="">Select data</option>{allowed.map(field => <option key={field} value={field}>{labels[field]}</option>)}</select></label>)}
    {(definition.kind === "application_reminder" || definition.kind === "workshop_reminder") && <label className="block text-xs font-semibold text-slate-600">{definition.kind === "application_reminder" ? "Days after registration" : "Days before workshop"}<input type="number" min={1} max={30} className={input} value={days} disabled={enabled || busy} onChange={event => setDays(Number(event.target.value))} /></label>}
    {enabled ? <button type="button" disabled={busy} onClick={() => void onSave({ action: "disable", kind: definition.kind, expectedRevision: config?.revision || null })} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 disabled:opacity-50">Turn off</button> : <button type="button" disabled={busy || !selected || !mappingValid || days < 1 || days > 30} onClick={() => void onSave({ action: "enable", kind: definition.kind, expectedRevision: config?.revision || null, templateId, fields, days })} className="rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">Turn on</button>}
  </article>;
}
