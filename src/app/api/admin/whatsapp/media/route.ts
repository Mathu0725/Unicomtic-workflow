import { NextResponse } from "next/server";
import { route } from "@/lib/http";
import { AppError } from "@/lib/errors/app-error";
import { readDatabase, transaction } from "@/lib/data/repository";
import { getSession } from "@/lib/security/session";
import { whatsAppState } from "@/lib/whatsapp/consent";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const GET = route(async req => {
  const messageId = req.nextUrl.searchParams.get("message") || "";
  if (!messageId || messageId.length > 256) throw new AppError("WHATSAPP_MEDIA_INVALID", "Image not found.", 404);
  const state = whatsAppState(await readDatabase()), incoming = state.incoming.find(item => item.id === messageId), outgoing = state.outgoing?.find(item => item.requestId === messageId);
  const mediaId = incoming?.mediaId || outgoing?.mediaId;
  const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID || "", token = process.env.WHATSAPP_ACCESS_TOKEN || "";
  if (!mediaId || !/^\d{1,32}$/.test(mediaId) || !/^\d{1,32}$/.test(phoneId) || !token) throw new AppError("WHATSAPP_MEDIA_INVALID", "Image not found or expired.", 404);
  let metadata: any, downloaded: Response;
  try {
    const response = await fetch(`https://graph.facebook.com/v27.0/${mediaId}?phone_number_id=${phoneId}`, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error(); metadata = await response.json();
    const url = new URL(metadata.url);
    if (url.protocol !== "https:" || url.hostname !== "lookaside.fbsbx.com" || url.username || url.password || url.port || !["image/jpeg", "image/png"].includes(metadata.mime_type)) throw new Error();
    downloaded = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(15000) });
  } catch { throw new AppError("WHATSAPP_MEDIA_UNAVAILABLE", "This image is unavailable or has expired.", 502); }
  if (!downloaded.ok || Number(downloaded.headers.get("content-length")) > 5 * 1024 * 1024 || !downloaded.body) throw new AppError("WHATSAPP_MEDIA_UNAVAILABLE", "This image is unavailable or too large.", 502);
  const reader = downloaded.body.getReader(), chunks: Uint8Array[] = []; let size = 0;
  try { while (true) { const item = await reader.read(); if (item.done) break; size += item.value.byteLength; if (size > 5 * 1024 * 1024) { await reader.cancel(); throw new Error(); } chunks.push(item.value); } }
  catch { throw new AppError("WHATSAPP_MEDIA_UNAVAILABLE", "This image is unavailable or too large.", 502); }
  finally { reader.releaseLock(); }
  const bytes = Buffer.concat(chunks), jpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff, png = [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value);
  if ((metadata.mime_type === "image/jpeg" && !jpeg) || (metadata.mime_type === "image/png" && !png)) throw new AppError("WHATSAPP_MEDIA_UNAVAILABLE", "This image has invalid contents.", 502);
  return new Response(bytes, { headers: { "Content-Type": metadata.mime_type, "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'", "Cache-Control": "private, no-store" } });
}, true, { database: false });

export const POST = route(async req => {
  const actor = getSession(req)!.email, phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID || "", token = process.env.WHATSAPP_ACCESS_TOKEN || "";
  if (!/^\d{1,32}$/.test(phoneId) || !token) throw new AppError("WHATSAPP_CONFIG_INVALID", "Configure the WhatsApp account first.", 503);
  const recent = whatsAppState(await readDatabase()).mediaUploads?.filter(item => item.actor === actor && Date.parse(item.createdAt) > Date.now() - 86400000).length || 0;
  if (recent >= 50) throw new AppError("WHATSAPP_MEDIA_LIMIT", "The daily image upload limit has been reached.", 429);
  const form = await req.formData(), file = form.get("file");
  if (!(file instanceof File) || file.size < 1 || file.size > 2 * 1024 * 1024 || !["image/jpeg", "image/png"].includes(file.type)) throw new AppError("WHATSAPP_MEDIA_INVALID", "Choose a JPEG or PNG image up to 2 MB.", 400);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const valid = file.type === "image/jpeg" ? bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff : [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value);
  if (!valid) throw new AppError("WHATSAPP_MEDIA_INVALID", "The image contents do not match its file type.", 400);
  const upload = new FormData(); upload.set("messaging_product", "whatsapp"); upload.set("type", file.type); upload.set("file", new Blob([bytes], { type: file.type }), file.type === "image/png" ? "image.png" : "image.jpg");
  let response: Response;
  try { response = await fetch(`https://graph.facebook.com/v27.0/${phoneId}/media`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: upload, redirect: "error", signal: AbortSignal.timeout(15000) }); }
  catch { throw new AppError("WHATSAPP_MEDIA_UNAVAILABLE", "Image upload could not be confirmed. Try again.", 503); }
  if (!response.ok) throw new AppError("WHATSAPP_MEDIA_REJECTED", "Meta could not accept this image.", 502);
  const data = await response.json();
  if (typeof data?.id !== "string" || !/^\d{1,32}$/.test(data.id)) throw new AppError("WHATSAPP_MEDIA_RESPONSE", "Meta returned an invalid image reference.", 502);
  await transaction(db => { const state = whatsAppState(db); state.mediaUploads = (state.mediaUploads || []).filter(item => Date.parse(item.createdAt) > Date.now() - 30 * 86400000).slice(-999); state.mediaUploads.push({ id: data.id, actor, phoneId, mime: file.type, createdAt: new Date().toISOString() }); }, { maxConflictRetries: 8 });
  return NextResponse.json({ success: true, mediaId: data.id });
}, true, { database: false, bodyLimit: 2 * 1024 * 1024 + 65536 });
