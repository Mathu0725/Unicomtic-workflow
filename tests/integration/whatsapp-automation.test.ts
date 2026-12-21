import { createHmac, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GET, POST } from "../../src/app/api/admin/whatsapp/automations/route";
import { POST as webhook } from "../../src/app/api/webhooks/whatsapp/route";
import { applicationFor, canonicalStudent, registrationFor } from "../../src/lib/admissions/service";
import { queueWhatsAppBooking, updateAutomationNextRun } from "../../src/lib/whatsapp/automation";
import { runWhatsAppAutomation, whatsAppWorkerHasWork } from "../../src/lib/whatsapp/automation-worker";
import { requestWhatsAppConsent, revokeWhatsAppConsent, whatsAppState } from "../../src/lib/whatsapp/consent";
import { whatsappWebhookFingerprint } from "../../src/lib/whatsapp/webhook";
import { readDatabase, transaction } from "../../src/lib/data/repository";
import { DatabaseStore } from "../../src/lib/data/store";
import type { WorkshopBooking } from "../../src/lib/data/types";
import { SESSION_COOKIE, signSession } from "../../src/lib/security/session";
import { runScheduledQueue } from "../../src/lib/jobs/scheduled-queue";

let directory: string;
const secret = "automation-test-secret";
const cookie = (role = "admin") => `${SESSION_COOKIE}=${signSession({ email: "admin@example.com", name: "Admin", role })}`;
const req = (body: unknown, role?: string) => new NextRequest("http://localhost/api/admin/whatsapp/automations", { method: "POST", headers: { "content-type": "application/json", ...(role ? { cookie: cookie(role) } : {}) }, body: JSON.stringify(body) });
const enable = (kind = "registration_confirmation") => ({ action: "enable", kind, expectedRevision: null, templateId: "123", fields: ["name", "reference"], days: 1 });
const template = { id: "123", name: "registration_update", language: "en_US", category: "UTILITY", status: "APPROVED", components: [{ type: "BODY", text: "Hello {{1}}, your reference is {{2}}" }] };
const person = { fullName: "Automation Student", email: "automation@example.com", phone: "0771234567", whatsapp: "0771234567", nic: "200112304567", district: "Colombo" };
const sendEvents = (text: string, id: string) => {
  const body = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "54321", changes: [{ field: "messages", value: { metadata: { phone_number_id: "12345" }, messages: [{ id, from: "94771234567", timestamp: String(Math.floor(Date.now() / 1000) + 1), type: "text", text: { body: text } }] } }] }] });
  return new Request("https://example.com/api/webhooks/whatsapp", { method: "POST", headers: { "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}` }, body });
};

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), "wa-automation-"));
  vi.stubEnv("DATA_DIR", directory); vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://mock.supabase.co"); vi.stubEnv("SEED_DEMO_DATA", "false");
  vi.stubEnv("APP_SECRET", "test-app-secret-at-least-32-characters-long"); vi.stubEnv("WHATSAPP_APP_SECRET", secret);
  vi.stubEnv("TEXTLK_API_TOKEN", "");
  vi.stubEnv("WHATSAPP_PHONE_NUMBER_ID", "12345"); vi.stubEnv("WHATSAPP_MESSAGING_ACCOUNT_ID", "54321"); vi.stubEnv("WHATSAPP_ACCESS_TOKEN", "test-token"); vi.stubEnv("WHATSAPP_VERIFY_TOKEN", "verify");
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") return new Response(JSON.stringify({ messages: [{ id: "wamid.auto" }] }), { status: 200 });
    return new Response(JSON.stringify({ data: String(url).includes("phone_numbers") ? [{ id: "12345" }] : [template] }), { status: 200 });
  }));
  await transaction(db => { db.queueControl.last_worker_at = Date.now(); whatsAppState(db).lastVerifiedWebhook = { fingerprint: whatsappWebhookFingerprint(secret, "54321", "12345"), at: new Date().toISOString() }; });
});
afterEach(async () => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); await rm(directory, { recursive: true, force: true }); });

it("starts with all automations off and requires admin, a recent worker, and verified webhook", async () => {
  const get = new NextRequest("http://localhost/api/admin/whatsapp/automations", { headers: { cookie: cookie() } });
  expect((await (await GET(get, undefined)).json()).settings).toEqual({});
  expect((await POST(req(enable()), undefined)).status).toBe(401);
  expect((await POST(req(enable(), "examiner"), undefined)).status).toBe(403);
  await transaction(db => { db.queueControl.last_worker_at = Date.now() - 600000; });
  expect((await POST(req(enable(), "admin"), undefined)).status).toBe(503);
  await transaction(db => { db.queueControl.last_worker_at = Date.now(); delete whatsAppState(db).lastVerifiedWebhook; });
  expect((await POST(req(enable(), "admin"), undefined)).status).toBe(503);
  expect(await whatsAppWorkerHasWork()).toBe(false);
});

it("waits for verified consent, then sends once even if workers overlap", async () => {
  expect((await POST(req(enable(), "admin"), undefined)).status).toBe(200);
  await transaction(db => {
    const student = canonicalStudent(person), reg = registrationFor(student);
    requestWhatsAppConsent(db, { phone: person.whatsapp, studentId: student.id, submissionId: reg.id, updates: true, marketing: false }, new Date(Date.now() - 2000));
  });
  let state = whatsAppState(await readDatabase());
  expect(state.automationJobs?.[0].status).toBe("waiting_consent");
  expect(await whatsAppWorkerHasWork()).toBe(false);
  expect((await webhook(sendEvents("START", "consent-start"))).status).toBe(200);
  state = whatsAppState(await readDatabase());
  expect(state.automationJobs?.[0].status).toBe("queued");
  expect(await whatsAppWorkerHasWork()).toBe(true);
  await Promise.all([runWhatsAppAutomation(), runWhatsAppAutomation()]);
  state = whatsAppState(await readDatabase());
  expect(state.automationJobs?.[0]).toMatchObject({ status: "accepted", providerId: "wamid.auto" });
  expect(state.outgoing?.[0]).toMatchObject({ kind: "automation", status: "accepted", providerId: "wamid.auto" });
  expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
  expect(await whatsAppWorkerHasWork()).toBe(false);
});

it("cancels unsent jobs when switched off, even when Meta is unreachable", async () => {
  expect((await POST(req(enable(), "admin"), undefined)).status).toBe(200);
  await transaction(db => { const student = canonicalStudent(person); registrationFor(student); });
  const state = whatsAppState(await readDatabase()), revision = state.automationSettings!.registration_confirmation!.revision;
  vi.mocked(fetch).mockClear().mockRejectedValue(new Error("offline"));
  expect((await POST(req({ action: "disable", kind: "registration_confirmation", expectedRevision: revision }, "admin"), undefined)).status).toBe(200);
  expect(whatsAppState(await readDatabase()).automationJobs?.[0].status).toBe("cancelled");
  expect(await whatsAppWorkerHasWork()).toBe(false);
  expect(fetch).not.toHaveBeenCalled();
});

it("respects opt-out and skips an application reminder after an application is submitted", async () => {
  expect((await POST(req(enable("application_reminder"), "admin"), undefined)).status).toBe(200);
  await transaction(db => {
    const student = canonicalStudent(person), reg = registrationFor(student), state = whatsAppState(db);
    state.contacts.push({ id: randomUUID(), phone: "94771234567" });
    state.consentEvents.push({ id: randomUUID(), phone: "94771234567", studentId: student.id, scope: "updates", action: "confirmed", at: new Date().toISOString(), source: "test" });
    const job = state.automationJobs![0]; job.status = "queued"; job.dueAt = new Date(Date.now() - 1000).toISOString(); reg.status = "applied"; updateAutomationNextRun(state);
  });
  await runWhatsAppAutomation();
  expect(whatsAppState(await readDatabase()).automationJobs?.[0].status).toBe("skipped");
  expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(0);
  await transaction(db => { const state = whatsAppState(db); state.automationJobs![0].status = "queued"; db.registrations[0].status = "registered"; revokeWhatsAppConsent(state, "94771234567", ["updates"], new Date().toISOString()); updateAutomationNextRun(state); });
  await runWhatsAppAutomation();
  expect(whatsAppState(await readDatabase()).automationJobs?.[0].status).toBe("skipped");
  expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(0);
});
it("skips an application reminder after an independent application from the same email", async () => {
  expect((await POST(req(enable("application_reminder"), "admin"), undefined)).status).toBe(200);
  await transaction(db => {
    const student = canonicalStudent(person), reg = registrationFor(student), state = whatsAppState(db);
    state.contacts.push({ id: randomUUID(), phone: "94771234567" });
    state.consentEvents.push({ id: randomUUID(), phone: "94771234567", studentId: student.id, scope: "updates", action: "confirmed", at: new Date().toISOString(), source: "test" });
    const job = state.automationJobs![0]; job.status = "queued"; job.dueAt = new Date(Date.now() - 1000).toISOString();
    const applicant = canonicalStudent({ ...person, whatsapp: "" }, undefined, true);
    applicationFor(applicant, registrationFor(applicant), {});
    expect(reg.status).not.toBe("applied");
    updateAutomationNextRun(state);
  });
  await runWhatsAppAutomation();
  expect(whatsAppState(await readDatabase()).automationJobs?.[0].status).toBe("skipped");
  expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(0);
});

it("creates workshop jobs only for bookings after enabling and skips a cancelled booking", async () => {
  expect((await POST(req(enable("workshop_confirmation"), "admin"), undefined)).status).toBe(200);
  await transaction(db => {
    const student = canonicalStudent(person), reg = registrationFor(student), state = whatsAppState(db);
    const workshop = new DatabaseStore().workshops[0]; workshop.is_active = true; workshop.start_time = new Date(Date.now() + 2 * 86400000).toISOString(); db.workshops.push(workshop);
    const booking: WorkshopBooking = { id: randomUUID(), student_id: student.id, registration_id: reg.id, workshop_id: workshop.id, status: "confirmed", created_at: new Date().toISOString() };
    db.workshopBookings.push(booking); state.contacts.push({ id: randomUUID(), phone: "94771234567" });
    state.consentEvents.push({ id: randomUUID(), phone: "94771234567", studentId: student.id, scope: "updates", action: "confirmed", at: new Date().toISOString(), source: "test" });
    queueWhatsAppBooking(db, student, reg, booking); booking.status = "cancelled";
  });
  await runWhatsAppAutomation();
  expect(whatsAppState(await readDatabase()).automationJobs?.[0].status).toBe("skipped");
  expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(0);
});

it("does not backfill registrations made before enabling", async () => {
  await transaction(db => { const student = canonicalStudent(person); registrationFor(student); });
  expect((await POST(req(enable(), "admin"), undefined)).status).toBe(200);
  expect(whatsAppState(await readDatabase()).automationJobs || []).toHaveLength(0);
  expect(await whatsAppWorkerHasWork()).toBe(false);
});

it("does not send a reminder based on an outdated workshop time", async () => {
  expect((await POST(req(enable("workshop_reminder"), "admin"), undefined)).status).toBe(200);
  await transaction(db => {
    const student = canonicalStudent(person), reg = registrationFor(student), state = whatsAppState(db);
    const workshop = new DatabaseStore().workshops[0]; workshop.is_active = true; workshop.start_time = new Date(Date.now() + 2 * 86400000).toISOString(); db.workshops.push(workshop);
    const booking: WorkshopBooking = { id: randomUUID(), student_id: student.id, registration_id: reg.id, workshop_id: workshop.id, status: "confirmed", created_at: new Date().toISOString() };
    db.workshopBookings.push(booking); state.contacts.push({ id: randomUUID(), phone: "94771234567" });
    state.consentEvents.push({ id: randomUUID(), phone: "94771234567", studentId: student.id, scope: "updates", action: "confirmed", at: new Date().toISOString(), source: "test" });
    queueWhatsAppBooking(db, student, reg, booking);
    state.automationJobs![0].dueAt = new Date(Date.now() - 1000).toISOString();
    workshop.start_time = new Date(Date.now() + 3 * 86400000).toISOString(); updateAutomationNextRun(state);
  });
  await runWhatsAppAutomation();
  expect(whatsAppState(await readDatabase()).automationJobs?.[0].status).toBe("skipped");
  expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(0);
});

it("does not automatically resend after the provider response is lost", async () => {
  expect((await POST(req(enable(), "admin"), undefined)).status).toBe(200);
  await transaction(db => {
    const student = canonicalStudent(person), state = whatsAppState(db);
    state.contacts.push({ id: randomUUID(), phone: "94771234567" });
    state.consentEvents.push({ id: randomUUID(), phone: "94771234567", studentId: student.id, scope: "updates", action: "confirmed", at: new Date().toISOString(), source: "test" });
    registrationFor(student);
  });
  vi.mocked(fetch).mockImplementation(async (url, init) => {
    if (init?.method === "POST") throw new Error("provider response lost");
    return new Response(JSON.stringify({ data: [template] }), { status: 200 });
  });
  const first = await runWhatsAppAutomation();
  expect(first.status).toBe("uncertain");
  expect((await runWhatsAppAutomation()).processed).toBe(0);
  expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
  expect(whatsAppState(await readDatabase()).automationJobs?.[0].status).toBe("uncertain");
});

it("runs due WhatsApp work through the existing scheduler even when email is idle", async () => {
  expect((await POST(req(enable(), "admin"), undefined)).status).toBe(200);
  await transaction(db => {
    const student = canonicalStudent(person), state = whatsAppState(db);
    state.contacts.push({ id: randomUUID(), phone: "94771234567" });
    state.consentEvents.push({ id: randomUUID(), phone: "94771234567", studentId: student.id, scope: "updates", action: "confirmed", at: new Date().toISOString(), source: "test" });
    registrationFor(student);
  });
  await runScheduledQueue();
  expect(whatsAppState(await readDatabase()).automationJobs?.[0].status).toBe("accepted");
  expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
});

it("enforces the shared 50-attempt rolling daily cap before contacting Meta", async () => {
  expect((await POST(req(enable(), "admin"), undefined)).status).toBe(200);
  await transaction(db => {
    const student = canonicalStudent(person), state = whatsAppState(db);
    state.contacts.push({ id: randomUUID(), phone: "94771234567" });
    state.consentEvents.push({ id: randomUUID(), phone: "94771234567", studentId: student.id, scope: "updates", action: "confirmed", at: new Date().toISOString(), source: "test" });
    registrationFor(student);
    const original = state.automationJobs![0];
    for (let i = 0; i < 50; i++) state.automationJobs!.push({ ...original, id: randomUUID(), key: `used-${i}`, status: "accepted", attemptedAt: new Date().toISOString() });
    updateAutomationNextRun(state);
  });
  vi.mocked(fetch).mockClear();
  expect((await runWhatsAppAutomation()).processed).toBe(0);
  const state = whatsAppState(await readDatabase());
  expect(state.automationJobs?.[0].status).toBe("queued");
  expect(Date.parse(state.automationRetryAt!)).toBeGreaterThan(Date.now());
  expect(fetch).not.toHaveBeenCalled();
});

it("does not send if the automation is turned off while template data is loading", async () => {
  expect((await POST(req(enable(), "admin"), undefined)).status).toBe(200);
  await transaction(db => {
    const student = canonicalStudent(person), state = whatsAppState(db);
    state.contacts.push({ id: randomUUID(), phone: "94771234567" });
    state.consentEvents.push({ id: randomUUID(), phone: "94771234567", studentId: student.id, scope: "updates", action: "confirmed", at: new Date().toISOString(), source: "test" });
    registrationFor(student);
  });
  const revision = whatsAppState(await readDatabase()).automationSettings!.registration_confirmation!.revision;
  let release!: () => void, entered!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; }), loading = new Promise<void>(resolve => { entered = resolve; });
  vi.mocked(fetch).mockImplementation(async (_url, init) => { if (init?.method === "POST") throw new Error("No send expected"); entered(); await blocked; return new Response(JSON.stringify({ data: [template] }), { status: 200 }); });
  const worker = runWhatsAppAutomation();
  await loading;
  expect((await POST(req({ action: "disable", kind: "registration_confirmation", expectedRevision: revision }, "admin"), undefined)).status).toBe(200);
  release(); await worker;
  expect(whatsAppState(await readDatabase()).automationJobs?.[0].status).toBe("cancelled");
  expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(0);
});
