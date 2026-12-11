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
  mediaId?: string;
};

export type WhatsAppOutboundMessage = {
  requestId: string;
  requestHash: string;
  actor: string;
  contactId: string;
  phone: string;
  kind: "reply" | "template_test" | "automation" | "campaign";
  text: string;
  createdAt: string;
  status: "sending" | "accepted" | "rejected" | "uncertain";
  providerId?: string;
  consentAttested?: boolean;
  mediaId?: string;
};

export type WhatsAppAutomationKind = "registration_confirmation" | "application_reminder" | "workshop_confirmation" | "workshop_reminder";
export type WhatsAppAutomationField = "name" | "reference" | "intake" | "workshop" | "workshop_date" | "workshop_time" | "venue";
export type WhatsAppAutomationConfig = { enabled: boolean; templateId: string; fields: WhatsAppAutomationField[]; days: number; revision: string; enabledAt: string };
export type WhatsAppAutomationJob = {
  id: string; key: string; kind: WhatsAppAutomationKind; revision: string; studentId: string; registrationId: string; bookingId?: string; phone: string;
  dueAt: string; expiresAt: string; createdAt: string; workshopStartAt?: string; status: "waiting_consent" | "queued" | "sending" | "accepted" | "rejected" | "uncertain" | "skipped" | "cancelled"; reason?: string; attemptedAt?: string; providerId?: string;
};

export type WhatsAppCampaignField = "name" | "reference" | "intake" | "district";
export type WhatsAppCampaignRecipient = { id: string; studentId: string; phone: string; reference: string; values: string[]; urlValues?: string[]; status: "queued" | "sending" | "accepted" | "rejected" | "uncertain" | "skipped" | "cancelled"; attemptedAt?: string; providerId?: string; reason?: string };
export type WhatsAppCampaign = { id: string; creationId: string; creationHash: string; creator: string; name: string; createdAt: string; templateId: string; templateHash: string; mediaId?: string; scope: WhatsAppConsentScope; filters: import("./audience").AudienceFilters; fields: WhatsAppCampaignField[]; urlFields?: WhatsAppCampaignField[]; dailyLimit: number; status: "draft" | "scheduled" | "running" | "paused" | "cancelled" | "completed"; scheduledAt?: string; deferredUntil?: string; pauseReason?: string; recipients: WhatsAppCampaignRecipient[] };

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
  campaigns?: WhatsAppCampaign[];
  campaignNextRun?: string;
  campaignRetryAt?: string;
  mediaUploads?: { id: string; actor: string; phoneId: string; mime: string; createdAt: string }[];
  templateImageExamples?: { id: string; actor: string; account: string; appId: string; handle: string; createdAt: string }[];
  lastVerifiedWebhook?: { fingerprint: string; at: string };
  templateRequests?: { requestId: string; hash: string; account: string; name: string; language: string; actor: string; status: "submitting" | "submitted" | "rejected" | "uncertain"; createdAt: string; providerId?: string }[];
};
