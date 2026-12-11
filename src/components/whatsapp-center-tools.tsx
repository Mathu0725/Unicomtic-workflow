"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/client/api";
import type { MetaTemplate } from "@/lib/whatsapp/templates";
import { WhatsAppTestMessage } from "@/components/whatsapp-send";
import WhatsAppAutomationsPanel from "@/components/whatsapp-automations";
import { WhatsAppImageUpload } from "@/components/whatsapp-image-upload";

const selectClass = "mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700";
const panelClass = "rounded-2xl border border-slate-200 bg-white p-5 shadow-sm";

export function WhatsAppTemplates() {
  const [data, setData] = useState<{ configured: boolean; templates: MetaTemplate[]; truncated: boolean } | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const load = useCallback(async () => {
    setLoading(true);
    try { setData(await api("/api/admin/whatsapp/templates")); setError(""); }
    catch (e) { setError(e instanceof Error ? e.message : "Could not load templates."); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  return <div className="space-y-4"><div className="flex flex-wrap items-center justify-between gap-3"><div><h1 className="text-2xl font-bold text-slate-900">Message templates</h1><p className="mt-1 text-sm text-slate-500">Templates and approval status from your Meta account.</p></div><button onClick={() => void load()} disabled={loading} className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-semibold disabled:opacity-50">{loading ? "Loading…" : "Refresh from Meta"}</button></div>
    {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
    {data && !data.configured && <p className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">Add the WhatsApp access token and messaging account ID to the server environment to view Meta templates. The token is never displayed here.</p>}
    <TemplateForm configured={!!data?.configured} onSubmitted={() => void load()} />
    {data?.configured && <WhatsAppTestMessage templates={data.templates} />}
    {data?.truncated && <p className="text-sm text-amber-800">Showing the first 500 templates. Some templates may not be listed.</p>}
    {data?.configured && data.templates.length === 0 && <p className={`${panelClass} text-sm text-slate-500`}>No templates found in this Meta account.</p>}
    <div className="grid gap-4 lg:grid-cols-2">{data?.templates.map(template => <article key={template.id} className={panelClass}><div className="flex flex-wrap items-start justify-between gap-2"><div><h2 className="break-all font-bold text-slate-800">{template.name}</h2><p className="mt-1 text-xs text-slate-500">{template.language} · {template.category}</p></div><span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${template.status === "APPROVED" ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-600"}`}>{template.status || "Unknown"}</span></div><div className="mt-4 rounded-xl bg-[#f4f1eb] p-4">{template.components.map((component, index) => <div key={index}>{component.type.toUpperCase() === "HEADER" && component.format === "IMAGE" && <p className="mb-2 rounded bg-white p-3 text-xs text-slate-500">Image header</p>}{component.text && <p className="mb-2 whitespace-pre-wrap break-words text-sm text-slate-700">{component.text}</p>}{component.buttons?.map((button, buttonIndex) => <p key={buttonIndex} className="mt-1 rounded bg-white px-3 py-2 text-center text-xs font-semibold text-blue-700">{button.text} <span className="font-normal text-slate-400">({button.type})</span></p>)}</div>)}</div></article>)}</div>
  </div>;
}

function TemplateForm({ configured, onSubmitted }: { configured: boolean; onSubmitted: () => void }) {
  const [name, setName] = useState("");
  const [language, setLanguage] = useState("en_US");
  const [category, setCategory] = useState("UTILITY");
  const [body, setBody] = useState("");
  const [examples, setExamples] = useState("");
  const [buttonType, setButtonType] = useState("");
  const [buttonText, setButtonText] = useState("");
  const [buttonValue, setButtonValue] = useState("");
  const [buttonExample, setButtonExample] = useState("");
  const [imageId, setImageId] = useState("");
  const [includeImage, setIncludeImage] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [failure, setFailure] = useState("");
  const submit = async (event: React.FormEvent) => {
    event.preventDefault(); setBusy(true); setFailure(""); setNotice("");
    const buttons = buttonType ? [{ type: buttonType, text: buttonText, ...(buttonType === "URL" ? { url: buttonValue, ...(buttonValue.endsWith("{{1}}") ? { example: [buttonExample] } : {}) } : buttonType === "PHONE_NUMBER" ? { phone_number: buttonValue } : {}) }] : [];
    try {
      const result = await api("/api/admin/whatsapp/templates", { requestId: crypto.randomUUID(), name, language, category, body, examples: examples.trim() ? examples.split("\n").map(value => value.trim()) : [], buttons, ...(includeImage ? { exampleImageId: imageId } : {}) });
      if (result.status === "submitted") { setNotice("Submitted to Meta. Approval is not guaranteed; refresh to see the review status."); onSubmitted(); }
      else if (result.status === "rejected") setFailure("Meta rejected the request. Check the template and account permissions before trying again.");
      else setFailure("Submission could not be confirmed. Refresh Meta templates and review before trying again; do not submit the same template repeatedly.");
    } catch (e) { setFailure(e instanceof Error ? e.message : "Submission could not be confirmed. Refresh Meta before trying again."); }
    finally { setBusy(false); }
  };
  return <details className={panelClass}><summary className="cursor-pointer font-semibold text-slate-800">Create a template</summary><p className="mt-3 text-xs leading-5 text-slate-500">Submit a template with an optional image and button for Meta review. Image templates require a configured Meta App ID and eligible user token. Submission does not send a message.</p><form onSubmit={submit} className="mt-4 grid gap-3 sm:grid-cols-2"><label className="text-xs font-semibold text-slate-600">Template name (lowercase, numbers, underscores)<input required maxLength={128} pattern="[a-z0-9_]+" className={selectClass} value={name} onChange={e => setName(e.target.value)} /></label><label className="text-xs font-semibold text-slate-600">Meta language code<input required maxLength={6} pattern="[a-z]{2,3}(_[A-Z]{2})?" className={selectClass} value={language} onChange={e => setLanguage(e.target.value)} /></label><label className="text-xs font-semibold text-slate-600">Category<select className={selectClass} value={category} onChange={e => setCategory(e.target.value)}><option value="UTILITY">Utility</option><option value="MARKETING">Marketing</option></select></label><label className="text-xs font-semibold text-slate-600">Button type<select className={selectClass} value={buttonType} onChange={e => setButtonType(e.target.value)}><option value="">No button</option><option value="QUICK_REPLY">Quick reply</option><option value="URL">Website</option><option value="PHONE_NUMBER">Call number</option></select></label><label className="text-xs font-semibold text-slate-600 sm:col-span-2">Message<textarea required maxLength={1024} rows={4} className={selectClass} value={body} onChange={e => setBody(e.target.value)} placeholder="Hello {{1}}, your registration is confirmed." /></label><label className="text-xs font-semibold text-slate-600 sm:col-span-2">Example values for variables (one per line, in order)<textarea maxLength={1000} rows={2} className={selectClass} value={examples} onChange={e => setExamples(e.target.value)} placeholder="Example: Nila" /></label>{buttonType && <label className="text-xs font-semibold text-slate-600">Button label<input required maxLength={25} className={selectClass} value={buttonText} onChange={e => setButtonText(e.target.value)} /></label>}{buttonType === "URL" && <label className="text-xs font-semibold text-slate-600">{`Website URL (HTTPS; optional {{1}} at the end)`}<input required type="text" className={selectClass} value={buttonValue} onChange={e => setButtonValue(e.target.value)} /></label>}{buttonType === "PHONE_NUMBER" && <label className="text-xs font-semibold text-slate-600">Phone number (with country code)<input required type="tel" className={selectClass} value={buttonValue} onChange={e => setButtonValue(e.target.value)} placeholder="+94740030977" /></label>}{buttonType === "URL" && buttonValue.endsWith("{{1}}") && <label className="text-xs font-semibold text-slate-600 sm:col-span-2">Example complete website URL<input required type="url" className={selectClass} value={buttonExample} onChange={e => setButtonExample(e.target.value)} placeholder="https://example.com/student/R123" /></label>}<label className="flex items-center gap-2 text-sm text-slate-700 sm:col-span-2"><input type="checkbox" checked={includeImage} onChange={e => { setIncludeImage(e.target.checked); setImageId(""); }} />Include an image header</label>{includeImage && <div className="sm:col-span-2"><WhatsAppImageUpload example onChange={setImageId} onBusyChange={setUploading} disabled={busy} /></div>}<div className="sm:col-span-2 rounded-xl bg-[#f4f1eb] p-4"><p className="text-xs font-semibold text-slate-500">Preview</p><p className="mt-2 whitespace-pre-wrap break-words text-sm text-slate-700">{body || "Your message will appear here."}</p>{buttonType && buttonText && <p className="mt-3 rounded bg-white p-2 text-center text-xs font-semibold text-blue-700">{buttonText}</p>}</div>{notice && <p role="status" className="sm:col-span-2 text-sm text-emerald-700">{notice}</p>}{failure && <p role="alert" className="sm:col-span-2 text-sm text-red-700">{failure}</p>}<button disabled={!configured || busy || uploading || (includeImage && !imageId)} className="rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{busy ? "Submitting…" : "Submit to Meta for review"}</button></form></details>;
}

type Filters = { scope: string; intake: string; district: string; registrationStatus: string; applicationStatus: string; workshop: string; bookingStatus: string; attendance: string };
type Audience = { total: number; eligible: number; excluded: number; page: number; pageSize: number; pageCount: number; rows: { id: string; name: string; phone: string; reference: string; district: string; eligible: boolean; reason: string }[]; options: { intakes: { id: string; title: string }[]; districts: string[]; workshops: { id: string; title: string }[] } };
const emptyFilters: Filters = { scope: "updates", intake: "", district: "", registrationStatus: "", applicationStatus: "", workshop: "", bookingStatus: "", attendance: "" };

export function WhatsAppAudience() {
  const [filters, setFilters] = useState<Filters>(emptyFilters);
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Audience | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    const params = new URLSearchParams({ ...filters, page: String(page) });
    api(`/api/admin/whatsapp/audience?${params}`, undefined, "GET", controller.signal).then(result => { if (!controller.signal.aborted) { setData(result); setError(""); } }).catch(e => { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "Could not load audience."); }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [filters, page]);
  const change = (name: keyof Filters, value: string) => { setPage(1); setFilters(current => ({ ...current, [name]: value })); };
  return <div className="space-y-4"><div><h1 className="text-2xl font-bold text-slate-900">Audience preview</h1><p className="mt-1 text-sm text-slate-500">Find students and review WhatsApp permission before a future campaign.</p></div><div className={`${panelClass} grid gap-4 sm:grid-cols-2 lg:grid-cols-3`}>
    <label className="text-xs font-semibold text-slate-600">Message purpose<select className={selectClass} value={filters.scope} onChange={e => change("scope", e.target.value)}><option value="updates">Admissions updates</option><option value="marketing">Marketing announcements</option></select></label>
    <label className="text-xs font-semibold text-slate-600">Intake<select className={selectClass} value={filters.intake} onChange={e => change("intake", e.target.value)}><option value="">All intakes</option>{data?.options.intakes.map(x => <option key={x.id} value={x.id}>{x.title}</option>)}</select></label>
    <label className="text-xs font-semibold text-slate-600">District<select className={selectClass} value={filters.district} onChange={e => change("district", e.target.value)}><option value="">All districts</option>{data?.options.districts.map(x => <option key={x} value={x}>{x}</option>)}</select></label>
    <label className="text-xs font-semibold text-slate-600">Registration status<select className={selectClass} value={filters.registrationStatus} onChange={e => change("registrationStatus", e.target.value)}><option value="">Any status</option>{["registered", "invited", "applied", "cancelled"].map(x => <option key={x} value={x}>{x}</option>)}</select></label>
    <label className="text-xs font-semibold text-slate-600">Application status<select className={selectClass} value={filters.applicationStatus} onChange={e => change("applicationStatus", e.target.value)}><option value="">Any status</option>{["none", "invited", "started", "submitted", "under_review", "approved", "rejected", "withdrawn"].map(x => <option key={x} value={x}>{x.replaceAll("_", " ")}</option>)}</select></label>
    <label className="text-xs font-semibold text-slate-600">Workshop<select className={selectClass} value={filters.workshop} onChange={e => change("workshop", e.target.value)}><option value="">Any workshop in intake</option>{data?.options.workshops.map(x => <option key={x.id} value={x.id}>{x.title}</option>)}</select></label>
    <label className="text-xs font-semibold text-slate-600">Booking status<select className={selectClass} value={filters.bookingStatus} onChange={e => change("bookingStatus", e.target.value)}><option value="">Any booking status</option><option value="booked">Booked</option><option value="unbooked">Not booked</option></select></label>
    <label className="text-xs font-semibold text-slate-600">Attendance<select className={selectClass} value={filters.attendance} onChange={e => change("attendance", e.target.value)}><option value="">Any attendance</option>{["attended", "absent", "late", "excused"].map(x => <option key={x} value={x}>{x}</option>)}</select></label>
    </div>{error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}<div className="grid grid-cols-3 gap-2 text-center text-sm">{[["Matched", data?.total], ["Eligible", data?.eligible], ["Excluded", data?.excluded]].map(([label, value]) => <div key={label} className="rounded-xl bg-white p-3"><strong className="block text-lg text-slate-800">{loading || error ? "…" : value ?? "–"}</strong><span className="text-xs text-slate-500">{label}</span></div>)}</div><div className={panelClass}><p className="mb-3 text-xs text-slate-500">Preview only · Newest registrations first · Eligibility must be checked again before sending.</p>{loading ? <p role="status" className="p-4 text-sm text-slate-500">Loading students…</p> : !error && data && <><div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead className="text-xs text-slate-500"><tr><th className="p-2">Student</th><th className="p-2">Reference</th><th className="p-2">WhatsApp</th><th className="p-2">Status</th></tr></thead><tbody>{data.rows.map(row => <tr key={row.id} className="border-t border-slate-100"><td className="p-2">{row.name}</td><td className="p-2">{row.reference}</td><td className="p-2">{row.phone || "—"}</td><td className="p-2 text-xs">{row.eligible ? <span className="text-emerald-700">Eligible</span> : <span className="text-amber-700">{row.reason}</span>}</td></tr>)}</tbody></table>{data.rows.length === 0 && <p className="p-4 text-sm text-slate-500">No matching students.</p>}</div><nav aria-label="Audience pages" className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4 text-sm text-slate-600"><span aria-live="polite">{data.total ? `Showing ${(data.page - 1) * data.pageSize + 1}–${Math.min(data.page * data.pageSize, data.total)} of ${data.total}` : "No records"}</span><div className="flex items-center gap-2"><button type="button" disabled={data.page <= 1} onClick={() => setPage(data.page - 1)} className="rounded-lg border border-slate-300 px-3 py-2 font-semibold disabled:opacity-40">Previous</button><span>Page {data.page} of {data.pageCount}</span><button type="button" disabled={data.page >= data.pageCount} onClick={() => setPage(data.page + 1)} className="rounded-lg border border-slate-300 px-3 py-2 font-semibold disabled:opacity-40">Next</button></div></nav></>}</div></div>;
}

export function WhatsAppAutomations() {
  return <WhatsAppAutomationsPanel />;
}
