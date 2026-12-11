import { createHmac } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GET, POST } from "../../src/app/api/webhooks/whatsapp/route";
import { GET as adminInbox, POST as updateInbox } from "../../src/app/api/admin/whatsapp/route";
import { GET as adminAudience } from "../../src/app/api/admin/whatsapp/audience/route";
import { GET as adminTemplates, POST as submitTemplate } from "../../src/app/api/admin/whatsapp/templates/route";
import { GET as connectionStatus } from "../../src/app/api/admin/whatsapp/connection/route";
import { POST as submitRegistration } from "../../src/app/api/registrations/route";
import { POST as submitCustomRegistration } from "../../src/app/api/forms/[slug]/route";
import { readDatabase, transaction } from "../../src/lib/data/repository";
import { SESSION_COOKIE, signSession } from "../../src/lib/security/session";
import { NextRequest } from "next/server";
import { hasWhatsAppConsent, requestWhatsAppConsent, whatsAppState } from "../../src/lib/whatsapp/consent";

let directory: string;
const secret = "test-whatsapp-app-secret";
const signedRequest = (payload: unknown, signature?: string) => {
  const body = JSON.stringify(payload);
  return new Request("https://example.com/api/webhooks/whatsapp", { method: "POST", headers: { "x-hub-signature-256": signature ?? `sha256=${createHmac("sha256", secret).update(body).digest("hex")}` }, body });
};
const payload = (messages: unknown[], statuses: unknown[] = [], account = "account", sender = "sender") => ({ object: "whatsapp_business_account", entry: [{ id: account, changes: [{ field: "messages", value: { metadata: { phone_number_id: sender }, messages, statuses } }] }] });
const message = (id: string, body: string, options: Record<string, unknown> = {}) => ({ id, from: "94771234567", from_user_id: "LK.account1", timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body }, ...options });

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), "whatsapp-webhook-"));
  vi.stubEnv("DATA_DIR", directory); vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://mock.supabase.co");
  vi.stubEnv("SEED_DEMO_DATA", "false"); vi.stubEnv("APP_SECRET", "test-app-secret-at-least-32-characters-long");
  vi.stubEnv("WHATSAPP_APP_SECRET", secret); vi.stubEnv("WHATSAPP_MESSAGING_ACCOUNT_ID", "account");
  vi.stubEnv("WHATSAPP_PHONE_NUMBER_ID", "sender"); vi.stubEnv("WHATSAPP_VERIFY_TOKEN", "verify-secret");
});
afterEach(async () => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); await rm(directory, { recursive: true, force: true }); });

it("verifies challenge and rejects invalid signatures, account IDs and sender IDs", async () => {
  expect((await GET(new Request("https://example.com/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=verify-secret&hub.challenge=123"))).status).toBe(200);
  expect(await (await GET(new Request("https://example.com/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=verify-secret&hub.challenge=123"))).text()).toBe("123");
  expect((await GET(new Request("https://example.com/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=123"))).status).toBe(403);
  expect((await POST(signedRequest(payload([message("one", "Hello")]), "sha256=" + "0".repeat(64)))).status).toBe(403);
  expect((await POST(signedRequest(payload([message("one", "Hello")], [], "other")))).status).toBe(400);
  expect((await POST(signedRequest(payload([message("one", "Hello")], [], "account", "other")))).status).toBe(400);
  expect(whatsAppState(await readDatabase()).incoming).toHaveLength(0);
  expect(whatsAppState(await readDatabase()).lastVerifiedWebhook).toBeUndefined();
});

it("records verified webhook receipt and does not carry it across credential changes", async () => {
  vi.stubEnv("WHATSAPP_ACCESS_TOKEN", "");
  const cookie = `${SESSION_COOKIE}=${signSession({ email: "user@example.com", name: "Test", role: "admin" })}`;
  const status = async () => (await connectionStatus(new NextRequest("http://localhost/api/admin/whatsapp/connection", { headers: { cookie } }), undefined)).json();
  expect((await status()).webhook.status).toBe("not_verified");
  expect((await POST(signedRequest({ object: "whatsapp_business_account", entry: [{ id: "account", changes: [] }] }))).status).toBe(200);
  expect((await status()).webhook.status).toBe("not_verified");
  expect((await POST(signedRequest(payload([message("receipt", "Hello")])))).status).toBe(200);
  const received = await status();
  expect(received.webhook.status).toBe("received");
  expect(received.webhook.lastReceivedAt).toEqual(expect.any(String));
  expect(JSON.stringify(received)).not.toContain(secret);
  vi.stubEnv("WHATSAPP_PHONE_NUMBER_ID", "changed");
  expect((await status()).webhook.status).toBe("not_verified");
  vi.stubEnv("WHATSAPP_PHONE_NUMBER_ID", "sender"); vi.stubEnv("WHATSAPP_APP_SECRET", "different-secret");
  expect((await status()).webhook.status).toBe("not_verified");
});

it("confirms only requested scopes and honors repeated and phone-less opt-outs", async () => {
  await transaction(db => requestWhatsAppConsent(db, { phone: "0771234567", studentId: "student", submissionId: "registration", updates: true, marketing: false }, new Date(Date.now() - 2000)));
  const start = payload([message("start", "START")]);
  expect((await POST(signedRequest(start))).status).toBe(200);
  expect((await POST(signedRequest(start))).status).toBe(200);
  let state = whatsAppState(await readDatabase());
  expect(state.incoming).toHaveLength(1);
  expect(hasWhatsAppConsent(state, "94771234567", "updates")).toBe(true);
  expect(hasWhatsAppConsent(state, "94771234567", "marketing")).toBe(false);
  expect((await POST(signedRequest(payload([message("stop", "STOP", { from: undefined })])))).status).toBe(200);
  state = whatsAppState(await readDatabase());
  expect(hasWhatsAppConsent(state, "94771234567", "updates", "LK.account1")).toBe(false);
  expect(state.consentEvents.filter(e => e.action === "revoked")).toHaveLength(2);
  expect((await POST(signedRequest(start))).status).toBe(200);
  expect(hasWhatsAppConsent(whatsAppState(await readDatabase()), "94771234567", "updates", "LK.account1")).toBe(false);
});

it("records only explicitly selected registration consent and confirms it from the same WhatsApp account", async () => {
  const termsVersion = (await readDatabase()).settings.termsVersion;
  const data = { fullName: "Test Student", nameWithInitials: "T Student", email: "student@example.com", phone: "0771234567", whatsapp: "0771234567", nic: "200112304567", gender: "Other", dob: "2001-05-12", district: "Colombo", address: "Test Road Colombo", termsAccepted: true, termsVersion, whatsappUpdates: true, whatsappMarketing: false };
  const request = (body: unknown) => new NextRequest("http://localhost/api/registrations", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  expect((await submitRegistration(request({ ...data, whatsapp: "" }), undefined)).status).toBe(400);
  expect(whatsAppState(await readDatabase()).consentEvents).toHaveLength(0);
  const response = await submitRegistration(request(data), undefined);
  expect(response.status).toBe(200);
  expect((await response.json()).whatsappConsentRequested).toBe(true);
  let state = whatsAppState(await readDatabase());
  expect(state.consentEvents).toHaveLength(1);
  expect(state.consentEvents[0]).toMatchObject({ phone: "94771234567", scope: "updates", action: "requested", source: "registration" });
  expect(hasWhatsAppConsent(state, "94771234567", "updates")).toBe(false);
  const futureSecond = String(Math.floor(Date.now() / 1000) + 1);
  expect((await POST(signedRequest(payload([message("registration-start", "START", { timestamp: futureSecond })])))).status).toBe(200);
  state = whatsAppState(await readDatabase());
  expect(hasWhatsAppConsent(state, "94771234567", "updates", "LK.account1")).toBe(true);
  expect(hasWhatsAppConsent(state, "94771234567", "marketing", "LK.account1")).toBe(false);
  expect((await POST(signedRequest(payload([message("registration-stop", "STOP")])))).status).toBe(200);
  expect(hasWhatsAppConsent(whatsAppState(await readDatabase()), "94771234567", "updates", "LK.account1")).toBe(false);
});

it("records explicit consent on a published registration form using its visible mapped number", async () => {
  await transaction(db => {
    const form = db.customForms.find(item => item.id === "form-reg-2025")!;
    form.fields = [
      { id: "fullName", type: "text", label: "Name", required: true },
      { id: "nic", type: "nic", label: "NIC", required: true },
      { id: "email", type: "email", label: "Email", required: true },
      { id: "phone", type: "phone", label: "Phone", required: true },
      { id: "wa_number", systemKey: "whatsapp", type: "phone", label: "WhatsApp", required: false },
      { id: "terms", type: "terms", label: "Terms", required: true },
    ];
  });
  const form = (await readDatabase()).customForms.find(item => item.id === "form-reg-2025")!;
  const url = `http://localhost/api/forms/${form.slug}`;
  const data = { fullName: "Form Student", nic: "200012345601", email: "form-student@example.com", phone: "0771234501", wa_number: "0771234567", terms: true };
  const request = (body: unknown) => new NextRequest(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const context = { params: Promise.resolve({ slug: form.slug }) };
  const choices = { updates: false, marketing: true };
  expect((await submitCustomRegistration(request({ data, whatsappConsent: choices }), context)).status).toBe(409);
  expect((await submitCustomRegistration(request({ data: { ...data, wa_number: "" }, whatsappConsent: choices, expectedFormVersion: form.updated_at }), context)).status).toBe(400);
  expect(whatsAppState(await readDatabase()).consentEvents).toHaveLength(0);
  const response = await submitCustomRegistration(request({ data, whatsappConsent: choices, expectedFormVersion: form.updated_at }), context);
  expect(response.status).toBe(200);
  expect((await response.json()).whatsappConsentRequested).toBe(true);
  const state = whatsAppState(await readDatabase());
  expect(state.consentEvents).toHaveLength(1);
  expect(state.consentEvents[0]).toMatchObject({ phone: "94771234567", scope: "marketing", action: "requested" });
  expect(hasWhatsAppConsent(state, "94771234567", "marketing")).toBe(false);
});

it("does not use an old START to confirm a more recent request and deduplicates status events", async () => {
  await transaction(db => requestWhatsAppConsent(db, { phone: "0771234567", studentId: "student", submissionId: "registration", updates: true, marketing: true }));
  const old = message("old-start", "START", { timestamp: String(Math.floor(Date.now() / 1000) - 60) });
  const status = { id: "wamid.example", status: "delivered", timestamp: "1700000000" };
  const batch = payload([old], [status]);
  expect((await POST(signedRequest(batch))).status).toBe(200);
  expect((await POST(signedRequest(batch))).status).toBe(200);
  const state = whatsAppState(await readDatabase());
  expect(hasWhatsAppConsent(state, "94771234567", "updates")).toBe(false);
  expect(state.statuses).toHaveLength(1);
});

it("limits inbox access to admissions administrators", async () => {
  const request = (role?: string) => new NextRequest("http://localhost/api/admin/whatsapp", { headers: role ? { cookie: `${SESSION_COOKIE}=${signSession({ email: "user@example.com", name: "Test", role })}` } : {} });
  expect((await adminInbox(request(), undefined)).status).toBe(401);
  expect((await adminInbox(request("examiner"), undefined)).status).toBe(403);
  expect((await adminInbox(request("entrance_staff"), undefined)).status).toBe(403);
  expect((await adminInbox(request("admin"), undefined)).status).toBe(200);
});

it("restricts audience and template data to administrators", async () => {
  const request = (path: string, role?: string) => new NextRequest(`http://localhost/api/admin/whatsapp/${path}`, { headers: role ? { cookie: `${SESSION_COOKIE}=${signSession({ email: "user@example.com", name: "Test", role })}` } : {} });
  for (const [handler, path] of [[adminAudience, "audience"], [adminTemplates, "templates"], [connectionStatus, "connection"]] as const) {
    expect((await handler(request(path), undefined)).status).toBe(401);
    expect((await handler(request(path, "entrance_staff"), undefined)).status).toBe(403);
    expect((await handler(request(path, "admin"), undefined)).status).toBe(200);
  }
});

it("submits a template only once and does not retry an uncertain provider request", async () => {
  vi.stubEnv("WHATSAPP_ACCESS_TOKEN", "secret-token"); vi.stubEnv("WHATSAPP_MESSAGING_ACCOUNT_ID", "12345");
  const fetch = vi.fn().mockRejectedValue(new Error("network timed out")); vi.stubGlobal("fetch", fetch);
  const data = { requestId: "f6efc413-1b3e-4d5d-a833-307a70aeaa90", name: "welcome", language: "en_US", category: "UTILITY", body: "Hello {{1}}", examples: ["Nila"], buttons: [{ type: "URL", text: "View details", url: "https://uticx.com" }] };
  const cookie = `${SESSION_COOKIE}=${signSession({ email: "user@example.com", name: "Test", role: "admin" })}`;
  const request = (body: unknown) => new NextRequest("http://localhost/api/admin/whatsapp/templates", { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(body) });
  const first = await submitTemplate(request(data), undefined);
  expect(first.status).toBe(200); expect((await first.json()).status).toBe("uncertain");
  const retry = await submitTemplate(request(data), undefined);
  expect((await retry.json()).status).toBe("uncertain"); expect(fetch).toHaveBeenCalledTimes(1);
  expect((await submitTemplate(request({ ...data, requestId: "b3ee25b8-b285-4cc9-b961-c24fb31698dd" }), undefined)).status).toBe(409);
  expect((await submitTemplate(request({ ...data, body: "Hello {{1}}!" }), undefined)).status).toBe(409);
});

it("sends approved template content only after an authorized request", async () => {
  vi.stubEnv("WHATSAPP_ACCESS_TOKEN", "secret-token"); vi.stubEnv("WHATSAPP_MESSAGING_ACCOUNT_ID", "12345");
  const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: "1020", status: "PENDING" }), { status: 200 })); vi.stubGlobal("fetch", fetch);
  const data = { requestId: "2aa70610-ea63-451b-b73d-58c401c919a4", name: "workshop_reminder", language: "en_US", category: "UTILITY", body: "Hello {{1}}", examples: ["Nila"], buttons: [{ type: "PHONE_NUMBER", text: "Call", phone_number: "+94740030977" }] };
  const request = (role: string, origin = "http://localhost") => new NextRequest("http://localhost/api/admin/whatsapp/templates", { method: "POST", headers: { cookie: `${SESSION_COOKIE}=${signSession({ email: "user@example.com", name: "Test", role })}`, "content-type": "application/json", origin }, body: JSON.stringify(data) });
  expect((await submitTemplate(request("entrance_staff"), undefined)).status).toBe(403);
  expect((await submitTemplate(request("admin", "https://evil.example"), undefined)).status).toBe(403);
  const response = await submitTemplate(request("admin"), undefined);
  expect((await response.json()).status).toBe("submitted");
  expect(fetch).toHaveBeenCalledTimes(1);
  const [url, init] = fetch.mock.calls[0];
  expect(url).toBe("https://graph.facebook.com/v27.0/12345/message_templates");
  expect(init.headers.Authorization).toBe("Bearer secret-token");
  expect(JSON.parse(init.body)).toMatchObject({ name: "workshop_reminder", category: "UTILITY", components: [{ type: "BODY", example: { body_text: [["Nila"]] } }, { type: "BUTTONS" }] });
  expect(whatsAppState(await readDatabase()).templateRequests?.[0]).toMatchObject({ status: "submitted", providerId: "1020" });
});

it("orders new conversations first and only marks received messages as read", async () => {
  const first: any = payload([message("first", "Hello", { context: { id: "sent-original" } })]);
  first.entry[0].changes[0].value.contacts = [{ wa_id: "94771234567", profile: { name: "Siva" } }];
  expect((await POST(signedRequest(first))).status).toBe(200);
  expect((await POST(signedRequest(payload([message("second", "Hi", { from: "94771234568", from_user_id: "LK.account2" })])))).status).toBe(200);
  const cookie = `${SESSION_COOKIE}=${signSession({ email: "user@example.com", name: "Test", role: "admin" })}`;
  const inbox = async () => (await (await adminInbox(new NextRequest("http://localhost/api/admin/whatsapp", { headers: { cookie } }), undefined)).json()).conversations;
  const mark = async (contactId: string, messageId: string) => updateInbox(new NextRequest("http://localhost/api/admin/whatsapp", { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ action: "mark_read", contactId, messageId }) }), undefined);
  let chats = await inbox();
  expect(chats.map((chat: any) => chat.lastMessage.id)).toEqual(["second", "first"]);
  const firstChat = chats[1];
  expect(firstChat.displayName).toBe("Siva");
  expect(firstChat.messages[0].replyToMessageId).toBe("sent-original");
  expect(firstChat.unreadCount).toBe(1);
  expect((await POST(signedRequest(payload([message("new-reply", "Thanks")])))).status).toBe(200);
  expect((await mark(firstChat.id, "first")).status).toBe(200);
  chats = await inbox();
  expect(chats[0].lastMessage.id).toBe("new-reply");
  expect(chats[0].unreadCount).toBe(1);
  expect((await mark(firstChat.id, "second")).status).toBe(404);
  expect((await mark(firstChat.id, "new-reply")).status).toBe(200);
  expect((await mark(firstChat.id, "first")).status).toBe(200);
  expect((await inbox())[0].unreadCount).toBe(0);
});

it("records interactive opt-outs and does not grant consent from an invalid timestamp", async () => {
  await transaction(db => requestWhatsAppConsent(db, { phone: "0771234567", studentId: "student", submissionId: "registration", updates: true, marketing: true }, new Date(Date.now() - 5000)));
  const invalidStart = message("invalid-start", "START", { timestamp: "not-a-time" });
  expect((await POST(signedRequest(payload([invalidStart])))).status).toBe(200);
  let state = whatsAppState(await readDatabase());
  expect(state.contacts[0].lastInboundAt).toBeUndefined();
  expect(hasWhatsAppConsent(state, "94771234567", "updates")).toBe(false);
  const interactive = message("button-stop", "", { type: "interactive", interactive: { button_reply: { id: "STOP_UPDATES", title: "Stop updates" } } });
  expect((await POST(signedRequest(payload([interactive])))).status).toBe(200);
  state = whatsAppState(await readDatabase());
  expect(state.consentEvents.filter(e => e.action === "revoked").map(e => e.scope)).toEqual(["updates"]);
});

it("does not confirm an old number's pending consent when the BSUID changes", async () => {
  await transaction(db => {
    requestWhatsAppConsent(db, { phone: "0771234567", studentId: "student", submissionId: "registration", updates: true, marketing: false }, new Date(Date.now() - 5000));
    whatsAppState(db).contacts.push({ id: "old-contact", phone: "94771234567", bsuid: "LK.previous" });
  });
  expect((await POST(signedRequest(payload([message("new-owner", "START", { from_user_id: "LK.newowner" })])))).status).toBe(200);
  let state = whatsAppState(await readDatabase());
  expect(hasWhatsAppConsent(state, "94771234567", "updates")).toBe(false);
  expect(state.contacts.find(contact => contact.bsuid === "LK.newowner")?.phone).toBeUndefined();
  expect((await POST(signedRequest(payload([message("new-owner-stop", "STOP", { from_user_id: "LK.newowner" })])))).status).toBe(200);
  state = whatsAppState(await readDatabase());
  expect(state.consentEvents.some(event => event.phone === "94771234567" && event.action === "revoked")).toBe(true);
});
