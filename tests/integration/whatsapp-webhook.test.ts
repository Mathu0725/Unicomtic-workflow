import { createHmac } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GET, POST } from "../../src/app/api/webhooks/whatsapp/route";
import { GET as adminInbox, POST as updateInbox } from "../../src/app/api/admin/whatsapp/route";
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
afterEach(async () => { vi.unstubAllEnvs(); await rm(directory, { recursive: true, force: true }); });

it("verifies challenge and rejects invalid signatures, account IDs and sender IDs", async () => {
  expect((await GET(new Request("https://example.com/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=verify-secret&hub.challenge=123"))).status).toBe(200);
  expect(await (await GET(new Request("https://example.com/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=verify-secret&hub.challenge=123"))).text()).toBe("123");
  expect((await GET(new Request("https://example.com/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=123"))).status).toBe(403);
  expect((await POST(signedRequest(payload([message("one", "Hello")]), "sha256=" + "0".repeat(64)))).status).toBe(403);
  expect((await POST(signedRequest(payload([message("one", "Hello")], [], "other")))).status).toBe(400);
  expect((await POST(signedRequest(payload([message("one", "Hello")], [], "account", "other")))).status).toBe(400);
  expect(whatsAppState(await readDatabase()).incoming).toHaveLength(0);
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
