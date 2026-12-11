import { AppError } from "../errors/app-error";

// Pin the API and never accept an arbitrary provider URL or paging link.
const API_VERSION = "v27.0";
export type MetaTemplate = { id: string; name: string; language: string; category: string; status: string; components: { type: string; format?: string; text?: string; buttons?: { type: string; text: string; url?: string }[] }[] };
const shortString = (value: unknown, max: number) => typeof value === "string" ? value.slice(0, max) : "";

export async function listMetaTemplates(): Promise<{ configured: boolean; templates: MetaTemplate[]; truncated: boolean }> {
  const account = process.env.WHATSAPP_MESSAGING_ACCOUNT_ID || "", token = process.env.WHATSAPP_ACCESS_TOKEN || "";
  if (!account || !token) return { configured: false, templates: [], truncated: false };
  if (!/^\d{1,32}$/.test(account)) throw new AppError("WHATSAPP_CONFIG_INVALID", "The WhatsApp account ID is invalid. Review the server configuration.", 503);
  const templates: MetaTemplate[] = [];
  let after = "";
  for (let page = 0; page < 5; page++) {
    const url = new URL(`https://graph.facebook.com/${API_VERSION}/${account}/message_templates`);
    url.searchParams.set("fields", "id,name,language,category,status,components");
    url.searchParams.set("limit", "100");
    if (after) url.searchParams.set("after", after);
    let response: Response;
    try { response = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(12000) }); }
    catch { throw new AppError("WHATSAPP_META_UNAVAILABLE", "Could not reach Meta. Check the connection and try again.", 503, {}, true, "retry"); }
    if (!response.ok) throw new AppError("WHATSAPP_META_REJECTED", "Meta could not load templates. Check the account ID, token and permissions.", 502);
    let payload: any;
    try { payload = await response.json(); } catch { throw new AppError("WHATSAPP_META_RESPONSE", "Meta returned an invalid response.", 502); }
    if (!Array.isArray(payload?.data)) throw new AppError("WHATSAPP_META_RESPONSE", "Meta returned an invalid response.", 502);
    for (const item of payload.data) {
      if (!item || typeof item !== "object" || typeof item.id !== "string" || typeof item.name !== "string") continue;
      templates.push({ id: shortString(item.id, 128), name: shortString(item.name, 512), language: shortString(item.language, 40), category: shortString(item.category, 40), status: shortString(item.status, 40), components: Array.isArray(item.components) ? item.components.slice(0, 12).map((component: any) => ({ type: shortString(component?.type, 40), format: shortString(component?.format, 40), text: shortString(component?.text, 2048), buttons: Array.isArray(component?.buttons) ? component.buttons.slice(0, 10).map((button: any) => ({ type: shortString(button?.type, 40), text: shortString(button?.text, 80), ...(typeof button?.url === "string" ? { url: shortString(button.url, 2048) } : {}) })) : undefined })) : [] });
    }
    const next = payload.paging?.next, cursor = payload.paging?.cursors?.after;
    if (!next) return { configured: true, templates, truncated: false };
    if (typeof cursor !== "string" || !/^[A-Za-z0-9._~%+\/=\-]{1,512}$/.test(cursor) || cursor === after) throw new AppError("WHATSAPP_META_RESPONSE", "Meta returned an invalid pagination cursor.", 502);
    after = cursor;
  }
  return { configured: true, templates, truncated: true };
}
