export type WhatsAppConsentScope = "updates" | "marketing";
export type WhatsAppConsentEvent = {
  id: string;
  phone: string;
  bsuid?: string;
  studentId?: string;
  scope: WhatsAppConsentScope;
  action: "requested" | "confirmed" | "revoked";
  at: string;
  source: string;
  textVersion?: string;
  submissionId?: string;
};

export type WhatsAppContact = {
  id: string;
  phone?: string;
  bsuid?: string;
  lastInboundAt?: string;
  displayName?: string;
  readThroughMessageId?: string;
};

export type WhatsAppInboundMessage = {
  id: string;
  contactId: string;
  at: string;
  type: string;
  text?: string;
  replyToMessageId?: string;
  receivedAt?: string;
};

export type WhatsAppOutboundMessage = {
  requestId: string;
  requestHash: string;
  actor: string;
  contactId: string;
  phone: string;
  kind: "reply" | "template_test";
  text: string;
  createdAt: string;
  status: "sending" | "accepted" | "rejected" | "uncertain";
  providerId?: string;
  consentAttested?: boolean;
};

export type WhatsAppStatusEvent = {
  key: string;
  messageId: string;
  status: string;
  at: string;
};

export type WhatsAppState = {
  contacts: WhatsAppContact[];
  consentEvents: WhatsAppConsentEvent[];
  incoming: WhatsAppInboundMessage[];
  statuses: WhatsAppStatusEvent[];
  outgoing?: WhatsAppOutboundMessage[];
  lastVerifiedWebhook?: { fingerprint: string; at: string };
  templateRequests?: { requestId: string; hash: string; account: string; name: string; language: string; actor: string; status: "submitting" | "submitted" | "rejected" | "uncertain"; createdAt: string; providerId?: string }[];
};
