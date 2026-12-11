import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GET, POST } from "../../src/app/api/admin/whatsapp/messages/route";
import { GET as inbox } from "../../src/app/api/admin/whatsapp/route";
import { readDatabase, transaction } from "../../src/lib/data/repository";
import { SESSION_COOKIE, signSession } from "../../src/lib/security/session";
import { revokeWhatsAppConsent, whatsAppState } from "../../src/lib/whatsapp/consent";

let directory: string;
const contactId = "65a5f2c1-54ae-41fb-a481-b98d18afeedf";
const cookie = (role = "admin", email = "admin@example.com") => `${SESSION_COOKIE}=${signSession({ email, name: "Staff", role })}`;
const request = (body: unknown, role?: string) => new NextRequest("http://localhost/api/admin/whatsapp/messages", { method: "POST", headers: { "content-type": "application/json", ...(role ? { cookie: cookie(role) } : {}) }, body: JSON.stringify(body) });
const approved = { id: "123", name: "welcome", language: "en_US", category: "UTILITY", status: "APPROVED", components: [{ type: "BODY", text: "Hello {{1}}" }] };

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), "wa-send-"));
  vi.stubEnv("DATA_DIR", directory); vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://mock.supabase.co"); vi.stubEnv("SEED_DEMO_DATA", "false");
  vi.stubEnv("APP_SECRET", "test-app-secret-at-least-32-characters-long"); vi.stubEnv("WHATSAPP_ACCESS_TOKEN", "test-token");
  vi.stubEnv("WHATSAPP_PHONE_NUMBER_ID", "12345"); vi.stubEnv("WHATSAPP_MESSAGING_ACCOUNT_ID", "54321");
  await transaction(db => { const state = whatsAppState(db); state.contacts.push({ id: contactId, phone: "94771234567", lastInboundAt: new Date().toISOString() }); state.incoming.push({ id: "inbound-1", contactId, at: new Date().toISOString(), type: "text", text: "Hello" }); });
});
afterEach(async () => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); await rm(directory, { recursive: true, force: true }); });

it("checks access and the 24-hour window before sending a reply", async () => {
  const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
  const body = { kind: "reply", requestId: randomUUID(), contactId, text: "Hello" };
  expect((await POST(request(body), undefined)).status).toBe(401);
  expect((await POST(request(body, "examiner"), undefined)).status).toBe(403);
  await transaction(db => { whatsAppState(db).contacts[0].lastInboundAt = new Date(Date.now() - 25 * 3600000).toISOString(); });
  expect((await POST(request(body, "admin"), undefined)).status).toBe(400);
  expect(fetchMock).not.toHaveBeenCalled();
});

it("sends a reply once for concurrent or repeated requests and shows its status in the inbox", async () => {
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ messages: [{ id: "wamid.one" }] }), { status: 200 })); vi.stubGlobal("fetch", fetchMock);
  const body = { kind: "reply", requestId: randomUUID(), contactId, text: "Thank you" };
  const results = await Promise.all([POST(request(body, "admin"), undefined), POST(request(body, "admin"), undefined)]);
  expect(results.map(result => result.status)).toEqual([200, 200]);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect((await (await POST(request(body, "admin"), undefined)).json()).status).toBe("accepted");
  expect((await POST(request({ ...body, text: "Changed message" }, "admin"), undefined)).status).toBe(409);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  await transaction(db => whatsAppState(db).statuses.push({ key: "delivered-1", messageId: "wamid.one", status: "delivered", at: new Date().toISOString() }));
  const result = await (await inbox(new NextRequest("http://localhost/api/admin/whatsapp", { headers: { cookie: cookie() } }), undefined)).json();
  expect(result.conversations[0].messages.at(-1)).toMatchObject({ direction: "outbound", text: "Thank you", status: "delivered" });
  expect(result.conversations[0].unreadCount).toBe(1);
});

it("keeps an ambiguous provider result for review and never resends the same request", async () => {
  const fetchMock = vi.fn().mockRejectedValue(new Error("connection lost")); vi.stubGlobal("fetch", fetchMock);
  const body = { kind: "reply", requestId: randomUUID(), contactId, text: "Test" };
  expect((await (await POST(request(body, "admin"), undefined)).json()).status).toBe("uncertain");
  expect((await (await POST(request(body, "admin"), undefined)).json()).status).toBe("uncertain");
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const status = new NextRequest(`http://localhost/api/admin/whatsapp/messages?requestId=${body.requestId}`, { headers: { cookie: cookie() } });
  expect((await (await GET(status, undefined)).json()).status).toBe("uncertain");
  const other = new NextRequest(`http://localhost/api/admin/whatsapp/messages?requestId=${body.requestId}`, { headers: { cookie: cookie("admin", "other@example.com") } });
  expect((await GET(other, undefined)).status).toBe(404);
});

it("sends a single approved template only after explicit consent attestation and validates parameters", async () => {
  const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => init?.method === "POST" ? new Response(JSON.stringify({ messages: [{ id: "wamid.test" }] }), { status: 200 }) : new Response(JSON.stringify({ data: [approved] }), { status: 200 })); vi.stubGlobal("fetch", fetchMock);
  const body = { kind: "template_test", requestId: randomUUID(), phone: "+94771234567", templateId: "123", parameters: ["Nila"], consentAttested: true };
  expect((await POST(request({ ...body, consentAttested: false }, "admin"), undefined)).status).toBe(400);
  expect(fetchMock).not.toHaveBeenCalled();
  expect((await POST(request({ ...body, parameters: [] }, "admin"), undefined)).status).toBe(400);
  expect((await (await POST(request(body, "admin"), undefined)).json()).status).toBe("accepted");
  const sends = fetchMock.mock.calls.filter(([, init]) => init?.method === "POST");
  expect(sends).toHaveLength(1);
  const sent = JSON.parse(String(sends[0][1]?.body));
  expect(sent).toMatchObject({ to: "94771234567", type: "template", template: { name: "welcome", components: [{ type: "body", parameters: [{ type: "text", text: "Nila" }] }] } });
  expect(whatsAppState(await readDatabase()).outgoing?.[0]).toMatchObject({ consentAttested: true, status: "accepted" });
});

it("honors a recorded opt-out even when a test is attested", async () => {
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: [approved] }), { status: 200 })); vi.stubGlobal("fetch", fetchMock);
  await transaction(db => revokeWhatsAppConsent(whatsAppState(db), "94771234567", ["updates"], new Date().toISOString()));
  const body = { kind: "template_test", requestId: randomUUID(), phone: "0771234567", templateId: "123", parameters: ["Test"], consentAttested: true };
  expect((await POST(request(body, "admin"), undefined)).status).toBe(400);
  expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(0);
});

it("does not send a pending or image template and enforces the daily test limit", async () => {
  const fetchMock = vi.fn().mockImplementation(async () => new Response(JSON.stringify({ data: [{ ...approved, status: "PENDING" }, { ...approved, id: "456", components: [{ type: "HEADER", format: "IMAGE" }, ...approved.components] }] }), { status: 200 })); vi.stubGlobal("fetch", fetchMock);
  const body = { kind: "template_test", requestId: randomUUID(), phone: "0771234567", templateId: "123", parameters: ["Test"], consentAttested: true };
  expect((await POST(request(body, "admin"), undefined)).status).toBe(400);
  expect((await POST(request({ ...body, templateId: "456" }, "admin"), undefined)).status).toBe(400);
  expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(0);
  await transaction(db => { whatsAppState(db).outgoing = Array.from({ length: 20 }, () => ({ requestId: randomUUID(), requestHash: "hash", actor: "admin@example.com", contactId, phone: "94771234567", kind: "template_test" as const, text: "Test", status: "rejected" as const, createdAt: new Date().toISOString() })); });
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ data: [approved] }), { status: 200 }));
  expect((await POST(request(body, "admin"), undefined)).status).toBe(429);
  expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(0);
});
