import { NextResponse } from "next/server";
import { route } from "@/lib/http";
import { getDb } from "@/lib/data/store";
import { whatsAppState } from "@/lib/whatsapp/consent";

export const dynamic = "force-dynamic";

/** Read-only inbox; outbound messaging is disabled until the send pipeline exists. */
export const GET = route(async () => {
  const state = whatsAppState(getDb());
  const contactById = new Map(state.contacts.map(c => [c.id, c]));
  return NextResponse.json({
    success: true,
    configured: Boolean(process.env.WHATSAPP_VERIFY_TOKEN && process.env.WHATSAPP_APP_SECRET && process.env.WHATSAPP_MESSAGING_ACCOUNT_ID && process.env.WHATSAPP_PHONE_NUMBER_ID),
    messages: [...state.incoming].reverse().slice(0, 100).map(message => {
      const contact = contactById.get(message.contactId);
      return { ...message, phone: contact?.phone, bsuid: contact?.bsuid, lastInboundAt: contact?.lastInboundAt };
    }),
    statuses: [...state.statuses].reverse().slice(0, 100),
  });
}, true);
