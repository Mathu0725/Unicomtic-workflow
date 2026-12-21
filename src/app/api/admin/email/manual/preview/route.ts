import { attachmentSummary, EMAIL_REQUEST_LIMIT } from "@/lib/email/attachments";
import { NextResponse } from "next/server";
import { route } from "@/lib/http";
import { getDb } from "@/lib/data/store";
import { manualEmailHistory, prepareManualEmail } from "@/lib/email/manual";
export const dynamic = "force-dynamic";
export const POST = route(
  async (req) => {
    const db = getDb();
    const { input, messages, duplicateCount } = prepareManualEmail(
      db,
      await req.json(),
    );
    return NextResponse.json({
      success: true,
      recipientCount: messages.length,
      duplicateCount,
      history: manualEmailHistory(db, input, messages),
      attachments: attachmentSummary(messages[0]?.attachments),
      previews: messages
        .slice(0, 10)
        .map((message) => ({
          to: message.to,
          name: message.toName,
          subject: message.subject,
          text: message.text,
        })),
    });
  },
  true,
  { readOnly: true, bodyLimit: EMAIL_REQUEST_LIMIT },
);
