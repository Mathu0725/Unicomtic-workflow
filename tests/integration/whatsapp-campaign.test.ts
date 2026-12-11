import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { POST } from "../../src/app/api/admin/whatsapp/campaigns/route";
import { readDatabase, transaction } from "../../src/lib/data/repository";
import { whatsAppState } from "../../src/lib/whatsapp/consent";
import { runWhatsAppCampaign } from "../../src/lib/whatsapp/campaign-worker";
import { listMetaTemplates } from "../../src/lib/whatsapp/templates";
import { whatsappWebhookFingerprint } from "../../src/lib/whatsapp/webhook";
import { SESSION_COOKIE, signSession } from "../../src/lib/security/session";

let directory: string;
const rawTemplate = { id: "123", name: "update", language: "en_US", category: "UTILITY", status: "APPROVED", components: [{ type: "BODY", text: "Hello {{1}}" }] };
const filters = { scope: "updates", intake: "", district: "", registrationStatus: "", applicationStatus: "", workshop: "", bookingStatus: "", attendance: "" };
const spec = { name: "Admissions", templateId: "123", filters, fields: ["name"], dailyLimit: 20 };
const request = (body: unknown, role = "admin") => new NextRequest("http://localhost/api/admin/whatsapp/campaigns", { method: "POST", headers: { "content-type": "application/json", cookie: `${SESSION_COOKIE}=${signSession({ email: "admin@example.com", name: "Admin", role })}` }, body: JSON.stringify(body) });
const post = async (body: unknown, role?: string) => POST(request(body, role), undefined);
const sends = () => vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "POST");

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), "wa-campaign-"));
  vi.stubEnv("DATA_DIR", directory); vi.stubEnv("SEED_DEMO_DATA", "false"); vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://mock.supabase.co");
  vi.stubEnv("APP_SECRET", "test-app-secret-at-least-32-characters-long"); vi.stubEnv("WHATSAPP_APP_SECRET", "test-whatsapp-secret"); vi.stubEnv("WHATSAPP_PHONE_NUMBER_ID", "12345"); vi.stubEnv("WHATSAPP_MESSAGING_ACCOUNT_ID", "54321"); vi.stubEnv("WHATSAPP_ACCESS_TOKEN", "token"); vi.stubEnv("WHATSAPP_VERIFY_TOKEN", "verify");
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => init?.method === "POST" ? new Response(JSON.stringify({ messages: [{ id: "wamid.test" }] })) : new Response(JSON.stringify({ data: String(url).includes("phone_numbers") ? [{ id: "12345" }] : [rawTemplate] }))));
  await transaction(db => {
    db.students = [{ id: "student", full_name: "Nila", whatsapp: "0771234567", district: "Jaffna" }] as typeof db.students;
    db.registrations = [{ id: "reg", student_id: "student", campaign_id: "intake", reference_no: "R1", status: "registered", created_at: new Date().toISOString() }] as typeof db.registrations;
    db.applications = []; db.workshops = []; db.workshopBookings = []; db.attendance = [];
    const state = whatsAppState(db); state.contacts.push({ id: randomUUID(), phone: "94771234567" });
    state.consentEvents.push({ id: randomUUID(), phone: "94771234567", studentId: "student", scope: "updates", action: "confirmed", at: new Date().toISOString(), source: "test" });
    state.lastVerifiedWebhook = { fingerprint: whatsappWebhookFingerprint("test-whatsapp-secret", "54321", "12345"), at: new Date().toISOString() }; db.queueControl.last_worker_at = Date.now();
  });
});
afterEach(async () => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); await rm(directory, { recursive: true, force: true }); });

async function draft() {
  const preview = await (await post({ action: "preview", ...spec })).json();
  const creationId = randomUUID(), body = { action: "create", ...spec, creationId, previewHash: preview.previewHash };
  const created = await (await post(body)).json();
  return { ...created, body };
}

it("requires admin and creates an idempotent draft without sending", async () => {
  expect((await post({ action: "preview", ...spec }, "examiner")).status).toBe(403);
  const created = await draft(); expect(created.status).toBe("draft");
  expect((await (await post(created.body)).json()).id).toBe(created.id);
  expect((await runWhatsAppCampaign()).processed).toBe(0); expect(sends()).toHaveLength(0);
});
it("rejects a stale audience preview", async () => {
  const preview = await (await post({ action: "preview", ...spec })).json();
  await transaction(db => { db.students[0].full_name = "Changed"; });
  expect((await post({ action: "create", ...spec, creationId: randomUUID(), previewHash: preview.previewHash })).status).toBe(409);
  expect(sends()).toHaveLength(0);
});
it("sends once when workers overlap after explicit launch", async () => {
  const created = await draft();
  expect((await post({ action: "launch", campaignId: created.id, confirm: true, scheduledAt: null })).status).toBe(200);
  await Promise.all([runWhatsAppCampaign(), runWhatsAppCampaign()]);
  expect(sends()).toHaveLength(1);
  expect(whatsAppState(await readDatabase()).campaigns?.[0]).toMatchObject({ status: "completed", recipients: [{ status: "accepted", providerId: "wamid.test" }] });
});
it("skips a recipient who opts out after launch", async () => {
  const created = await draft(); await post({ action: "launch", campaignId: created.id, confirm: true, scheduledAt: null });
  await transaction(db => { whatsAppState(db).consentEvents.push({ id: randomUUID(), phone: "94771234567", scope: "updates", action: "revoked", at: new Date().toISOString(), source: "test" }); });
  await runWhatsAppCampaign(); expect(sends()).toHaveLength(0);
  expect(whatsAppState(await readDatabase()).campaigns?.[0].recipients[0].status).toBe("skipped");
});
it("keeps paused campaigns off even if Meta is unavailable", async () => {
  const created = await draft(); await post({ action: "launch", campaignId: created.id, confirm: true, scheduledAt: null });
  vi.mocked(fetch).mockClear().mockRejectedValue(new Error("offline"));
  expect((await post({ action: "pause", campaignId: created.id })).status).toBe(200);
  expect((await runWhatsAppCampaign()).processed).toBe(0); expect(fetch).not.toHaveBeenCalled();
});
it("never retries an uncertain provider response", async () => {
  const created = await draft(); await post({ action: "launch", campaignId: created.id, confirm: true, scheduledAt: null });
  vi.mocked(fetch).mockImplementation(async (url, init) => { if (init?.method === "POST") throw new Error("lost response"); return new Response(JSON.stringify({ data: [rawTemplate] })); });
  expect((await runWhatsAppCampaign()).status).toBe("uncertain"); await runWhatsAppCampaign();
  expect(sends()).toHaveLength(1); expect(whatsAppState(await readDatabase()).campaigns?.[0].recipients[0].status).toBe("uncertain");
});
it("pauses if the approved template changes", async () => {
  const created = await draft(); await post({ action: "launch", campaignId: created.id, confirm: true, scheduledAt: null });
  vi.mocked(fetch).mockImplementation(async () => new Response(JSON.stringify({ data: [{ ...rawTemplate, status: "PAUSED" }] })));
  await runWhatsAppCampaign(); expect(sends()).toHaveLength(0);
  expect(whatsAppState(await readDatabase()).campaigns?.[0].status).toBe("paused");
  expect((await listMetaTemplates()).templates[0].status).toBe("PAUSED");
});
it("uses the selected student field for a dynamic URL and checks it again before sending", async () => {
  const dynamic = { ...rawTemplate, components: [...rawTemplate.components, { type: "BUTTONS", buttons: [{ type: "URL", text: "Open", url: "https://example.com/student/{{1}}" }] }] };
  vi.mocked(fetch).mockImplementation(async (url, init) => init?.method === "POST" ? new Response(JSON.stringify({ messages: [{ id: "wamid.test" }] })) : new Response(JSON.stringify({ data: String(url).includes("phone_numbers") ? [{ id: "12345" }] : [dynamic] })));
  const dynamicSpec = { ...spec, urlFields: ["reference"] };
  const preview = await (await post({ action: "preview", ...dynamicSpec })).json();
  const created = await (await post({ action: "create", ...dynamicSpec, creationId: randomUUID(), previewHash: preview.previewHash })).json();
  expect((await post({ action: "launch", campaignId: created.id, confirm: true, scheduledAt: null })).status).toBe(200);
  await runWhatsAppCampaign();
  const provider = sends().at(-1)?.[1]; const payload = JSON.parse(String(provider?.body));
  expect(payload.template.components).toContainEqual({ type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: "R1" }] });
});
