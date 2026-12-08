import { NextResponse } from "next/server";
import { RequestError, route } from "@/lib/http";
import { getDb } from "@/lib/data/store";
import { whatsAppState } from "@/lib/whatsapp/consent";

export const dynamic = "force-dynamic";

export const GET = route(async () => {
  const state = whatsAppState(getDb());
  // Receipt order keeps delayed webhooks visible as new activity.
  const conversations = state.contacts.flatMap(contact => {
    const messages = state.incoming.filter(message => message.contactId === contact.id);
    if (!messages.length) return [];
    const readIndex = messages.findIndex(message => message.id === contact.readThroughMessageId);
    const latest = messages[messages.length - 1];
    return [{ id: contact.id, phone: contact.phone, bsuid: contact.bsuid, displayName: contact.displayName,
      lastMessage: latest, unreadCount: messages.length - readIndex - 1,
      messages: messages.slice(-100), order: state.incoming.lastIndexOf(latest) }];
  }).sort((a, b) => b.order - a.order).map(({ order: _order, ...conversation }) => conversation);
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
