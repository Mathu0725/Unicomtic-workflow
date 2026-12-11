"use client";

import { useEffect, useRef, useState } from "react";
import { api, ApiError } from "@/lib/client/api";
import type { MetaTemplate } from "@/lib/whatsapp/templates";
import { WhatsAppImageUpload } from "@/components/whatsapp-image-upload";
import { dynamicUrlButtons } from "@/lib/whatsapp/template-buttons";

const inputClass = "mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800";

function useSend(storageKey: string, onAccepted?: () => void) {
  const [pending, setPending] = useState("");
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [notice, setNotice] = useState("");
  useEffect(() => { try { setPending(sessionStorage.getItem(storageKey) || ""); } catch { setPending(""); } }, [storageKey]);
  const clear = () => { try { sessionStorage.removeItem(storageKey); } catch {} setPending(""); };
  const show = (status: string) => {
    if (status === "accepted") { clear(); setNotice("Accepted by Meta. Delivery is confirmed separately by the webhook."); onAccepted?.(); }
    else if (status === "rejected") { clear(); setNotice("Not accepted for sending. Check the number, permissions, opt-out and template before trying again."); }
    else setNotice("This send is not confirmed. Check its status before trying again; it may already have reached Meta.");
  };
  const send = async (body: Record<string, unknown>) => {
    if (inFlight.current || busy || pending) return;
    inFlight.current = true;
    try { const saved = sessionStorage.getItem(storageKey); if (saved) { setPending(saved); inFlight.current = false; setNotice("Check the previous send status before starting another."); return; } } catch { inFlight.current = false; setNotice("This browser cannot read the send reference."); return; }
    const requestId = crypto.randomUUID();
    try { sessionStorage.setItem(storageKey, requestId); } catch { inFlight.current = false; setNotice("This browser cannot save the send reference. Enable session storage and try again."); return; }
    setPending(requestId); setBusy(true); setNotice("");
    try { const result = await api("/api/admin/whatsapp/messages", { ...body, requestId }); show(result.status); }
    catch (error) {
      if (error instanceof ApiError && ([400, 401, 403].includes(error.status) || error.status === 429 && error.code === "WHATSAPP_MANUAL_LIMIT" || error.status === 409 && error.code === "WHATSAPP_IDENTITY_CONFLICT")) { clear(); setNotice(error.message); }
      else setNotice("The result is unknown. Check status below before trying again; the message may have been sent.");
    }
    finally { inFlight.current = false; setBusy(false); }
  };
  const check = async () => {
    if (!pending || busy || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try { const result = await api(`/api/admin/whatsapp/messages?requestId=${encodeURIComponent(pending)}`); show(result.status); }
    catch { setNotice("The result is still unavailable. Wait and check again; do not repeat the send yet."); }
    finally { inFlight.current = false; setBusy(false); }
  };
  const dismiss = () => {
    if (busy || !pending || !window.confirm("Have you checked this attempt in WhatsApp and Meta? Starting another send may produce a duplicate if this one was delivered.")) return;
    clear(); setNotice("Previous attempt remains in the conversation history. You can start a new message.");
  };
  return { send, check, dismiss, pending, busy, notice };
}

export function WhatsAppReply({ contactId, lastInboundAt, onAccepted }: { contactId: string; lastInboundAt?: string; onAccepted: () => void }) {
  const [text, setText] = useState("");
  const [mediaId, setMediaId] = useState("");
  const [uploading, setUploading] = useState(false);
  const [uploadKey, setUploadKey] = useState(0);
  const sender = useSend(`whatsapp-reply:${contactId}`, () => { setText(""); setMediaId(""); setUploadKey(current => current + 1); onAccepted(); });
  const last = lastInboundAt ? Date.parse(lastInboundAt) : NaN;
  const open = Number.isFinite(last) && last <= Date.now() && Date.now() - last < 86400000;
  return <div className="space-y-2 border-t border-slate-200 bg-white p-4">
    <p className="text-xs text-slate-500">{open ? "Reply window open · Messages are sent manually." : "The 24-hour reply window is closed. Use an approved template for a new message."}</p>
    <WhatsAppImageUpload key={uploadKey} disabled={!open || sender.busy || !!sender.pending} onChange={setMediaId} onBusyChange={setUploading} />
    <form className="flex gap-2" onSubmit={event => { event.preventDefault(); if (!uploading) void sender.send(mediaId ? { kind: "reply_image", contactId, mediaId, text } : { kind: "reply", contactId, text }); }}><textarea aria-label="Reply message" rows={2} maxLength={mediaId ? 1024 : 4096} className={`${inputClass} mt-0 flex-1`} placeholder={mediaId ? "Add an optional caption" : "Type a reply"} value={text} onChange={event => setText(event.target.value)} disabled={!open || sender.busy || !!sender.pending} /><button className="rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50" disabled={!open || uploading || (!text.trim() && !mediaId) || sender.busy || !!sender.pending}>Send</button></form>
    {sender.notice && <p role="status" className="text-xs text-slate-600">{sender.notice}</p>}
    {sender.pending && <button type="button" disabled={sender.busy} onClick={() => void sender.check()} className="text-xs font-semibold text-emerald-700 underline">Check send status</button>}
    {sender.pending && <button type="button" disabled={sender.busy} onClick={sender.dismiss} className="ml-3 text-xs font-semibold text-slate-600 underline">I checked; start a new message</button>}
  </div>;
}

export function WhatsAppTestMessage({ templates }: { templates: MetaTemplate[] }) {
  const [templateId, setTemplateId] = useState("");
  const [phone, setPhone] = useState("");
  const [parameters, setParameters] = useState<string[]>([]);
  const [urlParameters, setUrlParameters] = useState<string[]>([]);
  const [mediaId, setMediaId] = useState("");
  const [consentAttested, setConsentAttested] = useState(false);
  const sender = useSend("whatsapp-template-test");
  const approved = templates.filter(template => template.status === "APPROVED" && ["UTILITY", "MARKETING"].includes(template.category));
  const selected = approved.find(template => template.id === templateId);
  const body = selected?.components.find(component => component.type.toUpperCase() === "BODY")?.text || "";
  const variableNumbers = [...new Set([...body.matchAll(/\{\{(\d+)\}\}/g)].map(match => Number(match[1])))].sort((a, b) => a - b);
  const urlButtons = selected ? dynamicUrlButtons(selected) : [];
  const needsImage = selected?.components.some(item => item.type.toUpperCase() === "HEADER" && item.format === "IMAGE");
  return <details className="rounded-2xl border border-emerald-200 bg-white p-5 shadow-sm"><summary className="cursor-pointer font-bold text-slate-800">Send a test to one number</summary><p className="mt-3 text-xs leading-5 text-slate-500">A test is a real message and Meta charges may apply. Up to 20 test attempts are allowed in 24 hours. Approved image headers, quick-reply, phone and website buttons are supported.</p>
    <form className="mt-4 grid gap-3 sm:grid-cols-2" onSubmit={event => { event.preventDefault(); void sender.send({ kind: "template_test", phone, templateId, parameters, urlParameters, ...(needsImage ? { mediaId } : {}), consentAttested }); }}>
      <label className="text-xs font-semibold text-slate-600">Recipient WhatsApp number<input required type="tel" className={inputClass} placeholder="+94771234567" value={phone} onChange={event => setPhone(event.target.value)} /></label>
      <label className="text-xs font-semibold text-slate-600">Approved template<select required className={inputClass} value={templateId} onChange={event => { setTemplateId(event.target.value); setParameters([]); setUrlParameters([]); }}><option value="">Select an approved template</option>{approved.map(template => <option key={template.id} value={template.id}>{template.name} · {template.language} · {template.category}</option>)}</select></label>
      {selected && <div className="rounded-xl bg-[#f4f1eb] p-3 text-sm text-slate-700 sm:col-span-2"><span className="mb-1 block text-xs font-semibold text-slate-500">Template preview</span><p className="whitespace-pre-wrap break-words">{body.replace(/\{\{(\d+)\}\}/g, (match, number) => parameters[Number(number) - 1] || match)}</p></div>}
      {needsImage && <div className="sm:col-span-2"><WhatsAppImageUpload onChange={setMediaId} disabled={sender.busy || !!sender.pending} /></div>}
      {variableNumbers.map(number => <label key={number} className="text-xs font-semibold text-slate-600">Value for {`{{${number}}}`}<input required maxLength={256} className={inputClass} value={parameters[number - 1] || ""} onChange={event => setParameters(current => { const next = [...current]; next[number - 1] = event.target.value; return next; })} /></label>)}
      {urlButtons.map((button, index) => <label key={button.index} className="text-xs font-semibold text-slate-600">Value for website button: {button.text}<input required maxLength={256} className={inputClass} value={urlParameters[index] || ""} onChange={event => setUrlParameters(current => { const next = [...current]; next[index] = event.target.value; return next; })} /><span className="mt-1 block font-normal">Added to {button.url?.replace(/\{\{1\}\}$/, "")} as a URL-encoded value.</span></label>)}
      <label className="flex items-start gap-2 text-sm text-slate-700 sm:col-span-2"><input type="checkbox" className="mt-1" checked={consentAttested} onChange={event => setConsentAttested(event.target.checked)} /><span>I confirm the recipient agreed to receive this type of WhatsApp message, or this is my own number.</span></label>
      <div className="sm:col-span-2"><button disabled={!selected || !consentAttested || (needsImage && !mediaId) || sender.busy || !!sender.pending} className="rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{sender.busy ? "Sending…" : "Send one test message"}</button></div>
      {sender.notice && <p role="status" className="text-xs text-slate-600 sm:col-span-2">{sender.notice}</p>}{sender.pending && <div className="flex flex-wrap gap-4 sm:col-span-2"><button type="button" disabled={sender.busy} onClick={() => void sender.check()} className="text-left text-xs font-semibold text-emerald-700 underline">Check send status</button><button type="button" disabled={sender.busy} onClick={sender.dismiss} className="text-left text-xs font-semibold text-slate-600 underline">I checked; start a new message</button></div>}
    </form>
  </details>;
}
