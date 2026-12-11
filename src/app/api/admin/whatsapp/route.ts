import { NextResponse } from "next/server";
import { RequestError, route } from "@/lib/http";
import { getDb } from "@/lib/data/store";
import { whatsAppState } from "@/lib/whatsapp/consent";

export const dynamic = "force-dynamic";

export const GET = route(async () => {
  const state = whatsAppState(getDb());
  // Receipt order keeps delayed webhooks visible as new activity.
  const conversations = state.contacts.flatMap(contact => {
    const incoming = state.incoming.filter(message => message.contactId === contact.id);
    const outbound = (state.outgoing || []).filter(message => message.contactId === contact.id);
    if (!incoming.length && !outbound.length) return [];
    const readIndex = incoming.findIndex(message => message.id === contact.readThroughMessageId);
    const messages = [
      ...incoming.map(message => ({ ...message, direction: "inbound" as const, orderAt: message.receivedAt || message.at })),
      ...outbound.map(message => {
        const delivery = message.providerId ? state.statuses.filter(status => status.messageId === message.providerId) : [];
        const rank = ["sent", "delivered", "read"];
        const best = delivery.reduce((result, event) => rank.indexOf(event.status) > rank.indexOf(result) ? event.status : result, "");
        const status = best === "read" || best === "delivered" ? best : delivery.some(event => event.status === "failed") ? "failed" : best || (message.status === "sending" && Date.now() - Date.parse(message.createdAt) > 30000 ? "uncertain" : message.status);
        return { id: message.requestId, at: message.createdAt, orderAt: message.createdAt, type: message.kind, text: message.text, mediaId: message.mediaId, direction: "outbound" as const, status };
      }),
    ].sort((a, b) => a.orderAt.localeCompare(b.orderAt) || a.id.localeCompare(b.id));
    const latest = messages[messages.length - 1];
    return [{ id: contact.id, phone: contact.phone, bsuid: contact.bsuid, displayName: contact.displayName,
      lastMessage: latest, lastInboundMessageId: incoming.at(-1)?.id, lastInboundAt: contact.lastInboundAt, unreadCount: incoming.length - readIndex - 1,
      messages: messages.slice(-100), order: latest.orderAt }];
  }).sort((a, b) => b.order.localeCompare(a.order)).map(({ order: _order, ...conversation }) => conversation);
  return NextResponse.json({ success: true, configured: Boolean(process.env.WHATSAPP_VERIFY_TOKEN && process.env.WHATSAPP_APP_SECRET && process.env.WHATSAPP_MESSAGING_ACCOUNT_ID && process.env.WHATSAPP_PHONE_NUMBER_ID), conversations, statuses: state.statuses.slice(-100).reverse() });
}, true);

export const POST = route(async req => {
  const body = await req.json();
  if (body.action !== "mark_read" || typeof body.contactId !== "string" || typeof body.messageId !== "string") throw new RequestError("Invalid read request.");
  const state = whatsAppState(getDb());
  const contact = state.contacts.find(item => item.id === body.contactId);
  const messages = state.incoming.filter(message => message.contactId === body.contactId);
  const requested = messages.findIndex(message => message.id === body.messageId);
  if (!contact || requested < 0) throw new RequestError("Conversation or message not found.", 404);
  const current = messages.findIndex(message => message.id === contact.readThroughMessageId);
  // A stale tab cannot mark a newer unseen message read or move the marker backwards.
  if (requested > current) contact.readThroughMessageId = messages[requested].id;
  return NextResponse.json({ success: true });
}, true, { bodyLimit: 4096 });
