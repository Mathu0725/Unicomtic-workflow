"use client";

import { useState } from "react";
import { apiResponse, readJson } from "@/lib/client/api";

export function WhatsAppImageUpload({ onChange, onBusyChange, disabled, example = false }: { onChange: (mediaId: string) => void; onBusyChange?: (busy: boolean) => void; disabled?: boolean; example?: boolean }) {
  const [busy, setBusy] = useState(false), [message, setMessage] = useState("");
  const upload = async (file?: File) => {
    onChange(""); setMessage("");
    if (!file) return;
    if (!["image/jpeg", "image/png"].includes(file.type) || file.size > 2 * 1024 * 1024) { setMessage("Choose a JPEG or PNG image up to 2 MB."); return; }
    setBusy(true); onBusyChange?.(true);
    try { const form = new FormData(); form.set("file", file); const response = await apiResponse(example ? "/api/admin/whatsapp/template-image" : "/api/admin/whatsapp/media", { method: "POST", body: form }); const data = await readJson(response); onChange(example ? data.exampleImageId : data.mediaId); setMessage(example ? "Example image uploaded for template review." : "Image uploaded to WhatsApp."); }
    catch (cause) { setMessage(cause instanceof Error ? cause.message : "Could not upload image."); }
    finally { setBusy(false); onBusyChange?.(false); }
  };
  return <label className="block text-xs font-semibold text-slate-600">Image (JPEG or PNG, up to 2 MB)<input type="file" accept="image/jpeg,image/png" disabled={disabled || busy} onChange={event => void upload(event.target.files?.[0])} className="mt-1 block w-full text-xs font-normal text-slate-600" /><span role="status" className="mt-1 block font-normal">{busy ? "Uploading image…" : message}</span></label>;
}
