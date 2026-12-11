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
  kind: "reply" | "template_test" | "automation";
  text: string;
  createdAt: string;
  status: "sending" | "accepted" | "rejected" | "uncertain";
  providerId?: string;
  consentAttested?: boolean;
};

export type WhatsAppAutomationKind = "registration_confirmation" | "application_reminder" | "workshop_confirmation" | "workshop_reminder";
export type WhatsAppAutomationField = "name" | "reference" | "intake" | "workshop" | "workshop_date" | "workshop_time" | "venue";
export type WhatsAppAutomationConfig = { enabled: boolean; templateId: string; fields: WhatsAppAutomationField[]; days: number; revision: string; enabledAt: string };
export type WhatsAppAutomationJob = {
  id: string; key: string; kind: WhatsAppAutomationKind; revision: string; studentId: string; registrationId: string; bookingId?: string; phone: string;
  dueAt: string; expiresAt: string; createdAt: string; workshopStartAt?: string; status: "waiting_consent" | "queued" | "sending" | "accepted" | "rejected" | "uncertain" | "skipped" | "cancelled"; reason?: string; attemptedAt?: string; providerId?: string;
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
  automationSettings?: Partial<Record<WhatsAppAutomationKind, WhatsAppAutomationConfig>>;
  automationJobs?: WhatsAppAutomationJob[];
  automationNextRun?: string;
  automationRetryAt?: string;
  lastVerifiedWebhook?: { fingerprint: string; at: string };
  templateRequests?: { requestId: string; hash: string; account: string; name: string; language: string; actor: string; status: "submitting" | "submitted" | "rejected" | "uncertain"; createdAt: string; providerId?: string }[];
};
