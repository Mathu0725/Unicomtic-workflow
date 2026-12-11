import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { route } from "@/lib/http";
import { AppError } from "@/lib/errors/app-error";
import { readDatabase, transaction } from "@/lib/data/repository";
import { getSession } from "@/lib/security/session";
import { whatsAppState } from "@/lib/whatsapp/consent";

export const runtime = "nodejs";
export const POST = route(async req => {
  const actor = getSession(req)!.email, appId = process.env.WHATSAPP_APP_ID || "", account = process.env.WHATSAPP_MESSAGING_ACCOUNT_ID || "", token = process.env.WHATSAPP_TEMPLATE_UPLOAD_TOKEN || process.env.WHATSAPP_ACCESS_TOKEN || "";
  if (!/^\d{1,32}$/.test(appId) || !/^\d{1,32}$/.test(account) || !token) throw new AppError("WHATSAPP_TEMPLATE_IMAGE_CONFIG", "Configure the Meta app ID, WhatsApp account ID and an eligible user access token before uploading a template image.", 503);
  const uploads = whatsAppState(await readDatabase()).templateImageExamples || [];
  if (uploads.filter(item => item.actor === actor && Date.parse(item.createdAt) > Date.now() - 86400000).length >= 50) throw new AppError("WHATSAPP_MEDIA_LIMIT", "The daily image upload limit has been reached.", 429);
  const form = await req.formData(), file = form.get("file");
  if (!(file instanceof File) || file.size < 8 || file.size > 2 * 1024 * 1024 || !["image/jpeg", "image/png"].includes(file.type)) throw new AppError("WHATSAPP_MEDIA_INVALID", "Choose a JPEG or PNG image up to 2 MB.", 400);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const valid = file.type === "image/jpeg" ? bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff : [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value);
  if (!valid) throw new AppError("WHATSAPP_MEDIA_INVALID", "The image contents do not match its file type.", 400);
  const url = new URL(`https://graph.facebook.com/v27.0/${appId}/uploads`);
  url.searchParams.set("file_name", file.type === "image/png" ? "example.png" : "example.jpg"); url.searchParams.set("file_length", String(bytes.length)); url.searchParams.set("file_type", file.type);
  let handle: string;
  try {
    const sessionResponse = await fetch(url, { method: "POST", headers: { Authorization: `Bearer ${token}` }, redirect: "error", signal: AbortSignal.timeout(15000) });
    if (!sessionResponse.ok) throw new Error();
    const session = await sessionResponse.json();
    if (typeof session?.id !== "string" || session.id.length > 1000 || !/^upload:[A-Za-z0-9._~%+\-=]+(?:\?[A-Za-z0-9._~%+\-=&]+)?$/.test(session.id)) throw new Error();
    const response = await fetch(`https://graph.facebook.com/v27.0/${session.id}`, { method: "POST", headers: { Authorization: `OAuth ${token}`, file_offset: "0", "Content-Type": "application/octet-stream" }, body: bytes, redirect: "error", signal: AbortSignal.timeout(20000) });
    if (!response.ok) throw new Error();
    const result = await response.json();
    if (typeof result?.h !== "string" || !result.h || result.h.length > 4096 || /[\r\n]/.test(result.h)) throw new Error();
    handle = result.h;
  } catch { throw new AppError("WHATSAPP_TEMPLATE_IMAGE_UPLOAD", "Meta could not upload the example image. Check the app ID and user access token permissions.", 502); }
  const id = randomUUID();
  await transaction(db => { const state = whatsAppState(db); state.templateImageExamples = (state.templateImageExamples || []).filter(item => Date.parse(item.createdAt) > Date.now() - 7 * 86400000).slice(-999); state.templateImageExamples.push({ id, actor, account, appId, handle, createdAt: new Date().toISOString() }); }, { maxConflictRetries: 8 });
  return NextResponse.json({ success: true, exampleImageId: id });
}, true, { database: false, bodyLimit: 2 * 1024 * 1024 + 65536 });
