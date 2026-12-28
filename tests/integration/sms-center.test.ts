import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { GET, POST } from "../../src/app/api/admin/sms/route";
import { transaction, readDatabase } from "../../src/lib/data/repository";
import { SESSION_COOKIE, signSession } from "../../src/lib/security/session";
import { autoCompletionKey, smsCandidates, smsExpiry, smsSegments, smsState } from "../../src/lib/sms/core";
import { runSmsQueue, smsTickRequired } from "../../src/lib/sms/worker";
import { runScheduledQueue } from "../../src/lib/jobs/scheduled-queue";
import { GET as shortLinkGet } from "../../src/app/s/[code]/route";
import { GET as historyGet } from "../../src/app/api/admin/sms/history/route";
import { shortFormCode } from "../../src/lib/forms/short-link";
let dir: string;
function request(body?: unknown, role = "admin", key?: string) {
  return new NextRequest("http://localhost/api/admin/sms", { method: body ? "POST" : "GET", headers: { cookie: `${SESSION_COOKIE}=${signSession({ email: "admin@example.com", name: "Admin", role })}`, ...(body ? { "content-type": "application/json" } : {}), ...(key ? { "idempotency-key": key } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
}
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "sms-center-"));
  vi.stubEnv("DATA_DIR", dir); vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://mock.supabase.co"); vi.stubEnv("APP_SECRET", "test-only-sms-secret-at-least-32-characters"); vi.stubEnv("TEXTLK_API_TOKEN", "test-token"); vi.stubEnv("SEED_DEMO_DATA", "false");
  await transaction(db => {
    const campaign = db.campaigns[0]; campaign.is_active = true;
    db.students.push({ id: "s", full_name: "Test Student", name_with_initials: "Test", email: "test@example.com", phone: "0771234567", nic: "x", nic_last_four: "x", gender: "Other", dob: "", address: "", district: "Jaffna", province: "Northern", created_at: new Date().toISOString() });
    db.registrations.push({ id: "r", reference_no: "REG-1", campaign_id: campaign.id, student_id: "s", terms_accepted: true, terms_version: "1", terms_accepted_at: new Date().toISOString(), source: "test", status: "registered", created_at: new Date().toISOString() });
    const sms = smsState(db); sms.settings.sender = "UnicomTIC"; sms.templates.push({ id: "template", name: "Pending", kind: "application_pending", body: "Hello {{name}}", active: true, updatedAt: new Date().toISOString() });
  });
});
afterEach(async () => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); await rm(dir, { recursive: true, force: true }); });
it("processes multiple slow SMS within the worker window without resending", async () => {
  await transaction(db => {
    for (let i = 0; i < 4; i++) smsState(db).jobs.push({ id: `slow-${i}`, campaignId: "slow", kind: "direct", candidateId: `direct:${i}`, phone: "94771234567", body: "Hello", templateBody: "Hello", sender: "UnicomTIC", segments: 1, createdAt: new Date().toISOString(), status: "queued" });
  });
  let now = Date.now();
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
  const fetchMock = vi.fn().mockImplementation(async () => {
    now += 11000;
    return new Response(JSON.stringify({ status: true }), { status: 200 });
  });
  vi.stubGlobal("fetch", fetchMock);
  try {
    expect((await runSmsQueue()).processed).toBe(3);
    expect(smsState(await readDatabase()).jobs.map(j => j.status)).toEqual(["accepted", "accepted", "accepted", "queued"]);
    await runSmsQueue();
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(smsState(await readDatabase()).jobs.every(j => j.status === "accepted")).toBe(true);
  } finally { clock.mockRestore(); }
});

it("pauses, resumes and cancels only queued campaign messages", async () => {
  await transaction(db => smsState(db).templates.push({ id: "direct", name: "Direct", kind: "direct", body: "Hello", active: true, updatedAt: new Date().toISOString() }));
  const input = { kind: "direct", ids: [], numbers: "0771234567\n0712345678", templateId: "direct" };
  const preview = await (await POST(request({ action: "preview", ...input }), undefined)).json();
  const queued = await (await POST(request({ action: "queue", ...input, token: preview.token, expiresAt: preview.expiresAt }), undefined)).json();
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ status: "success" }), { status: 200 })); vi.stubGlobal("fetch", fetchMock);
  expect((await POST(request({ action: "pause_campaign", campaignId: queued.campaignId }, "examiner"), undefined)).status).toBe(403);
  expect((await POST(request({ action: "pause_campaign", campaignId: queued.campaignId }), undefined)).status).toBe(200);
  await runSmsQueue(); expect(fetchMock).not.toHaveBeenCalled();
  const paused = await (await GET(request(), undefined)).json();
  expect(paused.smsCampaigns.find((c: any) => c.id === queued.campaignId)).toMatchObject({ paused: true, counts: { queued: 2 } });
  expect((await POST(request({ action: "resume_campaign", campaignId: queued.campaignId }), undefined)).status).toBe(200);
  await runSmsQueue(1); expect(fetchMock).toHaveBeenCalledTimes(1);
  expect((await POST(request({ action: "cancel_campaign", campaignId: queued.campaignId }), undefined)).status).toBe(200);
  await runSmsQueue(); expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(smsState(await readDatabase()).jobs.map(j => j.status)).toEqual(["accepted", "cancelled"]);
});

it("does not claim the next SMS after a campaign is paused during a provider request", async () => {
  await transaction(db => smsState(db).templates.push({ id: "direct", name: "Direct", kind: "direct", body: "Hello", active: true, updatedAt: new Date().toISOString() }));
  const input = { kind: "direct", ids: [], numbers: "0771234567\n0712345678", templateId: "direct" };
  const preview = await (await POST(request({ action: "preview", ...input }), undefined)).json();
  const queued = await (await POST(request({ action: "queue", ...input, token: preview.token, expiresAt: preview.expiresAt }), undefined)).json();
  let finish!: (response: Response) => void, started!: () => void;
  const called = new Promise<void>(resolve => { started = resolve; });
  const fetchMock = vi.fn(() => { started(); return new Promise<Response>(resolve => { finish = resolve; }); }); vi.stubGlobal("fetch", fetchMock);
  const worker = runSmsQueue(); await called;
  expect((await POST(request({ action: "pause_campaign", campaignId: queued.campaignId }), undefined)).status).toBe(200);
  finish(new Response(JSON.stringify({ status: "success" }), { status: 200 })); await worker;
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(smsState(await readDatabase()).jobs.map(j => j.status)).toEqual(["accepted", "queued"]);
});

it("expires overdue messages including paused messages and never sends them", async () => {
  const old = new Date(Date.now() - 25 * 3600000).toISOString();
  await transaction(db => { const state = smsState(db); state.pausedCampaignIds = ["old"]; state.jobs.push({ id: "old-job", campaignId: "old", kind: "direct", candidateId: "direct:94771234567", phone: "94771234567", body: "Hello", templateBody: "Hello", sender: "UnicomTIC", segments: 1, createdAt: old, status: "queued" }); });
  const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
  expect(smsTickRequired(smsState(await readDatabase()))).toBe(true);
  await runSmsQueue();
  expect(fetchMock).not.toHaveBeenCalled();
  expect(smsState(await readDatabase()).jobs[0].status).toBe("expired");
  expect(smsExpiry({ createdAt: "2026-12-03T12:00:00.000Z", kind: "workshop_tomorrow" })).toBe(Date.parse("2026-12-04T00:00:00+05:30"));
});

it("warns about recent contact across reminder types and backs off on provider errors", async () => {
  await transaction(db => { const state = smsState(db); state.templates.push({ id: "direct", name: "Direct", kind: "direct", body: "Hello", active: true, updatedAt: new Date().toISOString() }); state.jobs.push({ id: "existing", campaignId: "other", kind: "application_pending", candidateId: "application_pending:r", phone: "94771234567", body: "Hello", templateBody: "Hello", sender: "UnicomTIC", segments: 1, createdAt: new Date().toISOString(), status: "accepted" }); });
  const input = { kind: "direct", ids: [], numbers: "0771234567\n0712345678", templateId: "direct" };
  const preview = await (await POST(request({ action: "preview", ...input }), undefined)).json();
  expect(preview.rows.map((r: any) => r.recentContact)).toEqual([true, false]);
  expect((await POST(request({ action: "queue", ...input, token: preview.token, expiresAt: preview.expiresAt }), undefined)).status).toBe(200);
  const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 429 })); vi.stubGlobal("fetch", fetchMock);
  await runSmsQueue(); await runSmsQueue();
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const state = smsState(await readDatabase());
  expect(state.jobs.slice(1).map(j => j.status)).toEqual(["uncertain", "queued"]);
  expect(Date.parse(state.providerRetryAt!)).toBeGreaterThan(Date.now());
});

it("requires a new preview if another campaign contacts the number after review", async () => {
  await transaction(db => smsState(db).templates.push({ id: "direct", name: "Direct", kind: "direct", body: "Hello", active: true, updatedAt: new Date().toISOString() }));
  const input = { kind: "direct", ids: [], numbers: "0771234567", templateId: "direct" };
  const preview = await (await POST(request({ action: "preview", ...input }), undefined)).json();
  expect(preview.rows[0].recentContact).toBe(false);
  await transaction(db => smsState(db).jobs.push({ id: "recent", campaignId: "other", kind: "application_pending", candidateId: "application_pending:r", phone: "94771234567", body: "Hello", templateBody: "Hello", sender: "UnicomTIC", segments: 1, createdAt: new Date().toISOString(), status: "accepted" }));
  expect((await POST(request({ action: "queue", ...input, token: preview.token, expiresAt: preview.expiresAt }), undefined)).status).toBe(409);
});

it("restricts, filters and paginates SMS history, and exports masked numbers", async () => {
  await transaction(db => {
    const state = smsState(db);
    for (let i = 0; i < 55; i++) state.jobs.push({ id: `history-${i}`, campaignId: "history-campaign", kind: "application_pending", candidateId: "application_pending:r", studentId: "s", phone: "94771234567", body: "Private message", templateBody: "Private message", sender: "UnicomTIC", segments: 1, createdAt: new Date().toISOString(), status: i === 0 ? "uncertain" : "accepted" });
  });
  const historyRequest = (query: string, role: string) => new NextRequest(`http://localhost/api/admin/sms/history?${query}`, { headers: { cookie: `${SESSION_COOKIE}=${signSession({ email: "admin@example.com", name: "Admin", role })}` } });
  expect((await historyGet(historyRequest("", "examiner"), undefined)).status).toBe(403);
  const page = await (await historyGet(historyRequest("search=Test%20Student&page=2", "admin"), undefined)).json();
  expect(page.total).toBe(55); expect(page.rows).toHaveLength(5); expect(page.rows[0]).toMatchObject({ name: "Test Student", phone: "••••4567" });
  expect(page.rows[0].body).toBeUndefined();
  const filtered = await (await historyGet(historyRequest("status=uncertain", "admin"), undefined)).json();
  expect(filtered.total).toBe(1);
  const csv = await (await historyGet(historyRequest("status=uncertain&export=csv", "admin"), undefined)).text();
  expect(csv).toContain("Test Student"); expect(csv).not.toContain("94771234567"); expect(csv).not.toContain("Private message");
  await transaction(db => { db.students.find(s => s.id === "s")!.full_name = "=HYPERLINK(\"bad\")"; });
  const escaped = await (await historyGet(historyRequest("status=uncertain&export=csv", "admin"), undefined)).text();
  expect(escaped).toContain("\"'=HYPERLINK(");
});

it("binds scheduled time to the preview and sends only when due", async () => {
  await transaction(db => smsState(db).templates.push({ id: "direct", name: "Direct", kind: "direct", body: "Scheduled", active: true, updatedAt: new Date().toISOString() }));
  const scheduled = new Date(Date.now() + 3600000).toISOString();
  const input = { kind: "direct", ids: [], numbers: "0771234567", templateId: "direct", scheduleAt: scheduled };
  const preview = await (await POST(request({ action: "preview", ...input }), undefined)).json();
  expect((await POST(request({ action: "queue", ...input, scheduleAt: new Date(Date.now() + 7200000).toISOString(), token: preview.token, expiresAt: preview.expiresAt }), undefined)).status).toBe(409);
  expect((await POST(request({ action: "queue", ...input, token: preview.token, expiresAt: preview.expiresAt }), undefined)).status).toBe(200);
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ status: "success" }), { status: 200 })); vi.stubGlobal("fetch", fetchMock);
  expect(smsTickRequired(smsState(await readDatabase()))).toBe(false);
  await runSmsQueue(); expect(fetchMock).not.toHaveBeenCalled();
  await transaction(db => { smsState(db).jobs[0].scheduledAt = new Date(Date.now() - 1000).toISOString(); });
  await runSmsQueue(); expect(fetchMock).toHaveBeenCalledTimes(1);
});

it("automatically queues one application reminder for selected intakes and skips it after submission", async () => {
  await transaction(db => {
    db.registrations[0].created_at = new Date(Date.now() - 8 * 86400000).toISOString();
    Object.assign(smsState(db).settings, { autoApplication: true, autoApplicationDays: 7, autoApplicationTime: "00:00", autoApplicationTemplateId: "template", autoApplicationCampaignIds: [db.campaigns[0].id] });
  });
  expect(smsTickRequired(smsState(await readDatabase()))).toBe(true);
  await runSmsQueue(0); await transaction(db => { delete smsState(db).lastApplicationScanDay; }); await runSmsQueue(0);
  expect(smsState(await readDatabase()).jobs).toHaveLength(1);
  await transaction(db => { db.applications.push({ id: "auto-app", application_no: "APP", registration_id: "r", student_id: "s", campaign_id: db.campaigns[0].id, ol_results: { year: "", index_no: "", maths: "", english: "", science: "" }, al_results: { stream: "", year: "", index_no: "", summary: "" }, emergency_contact: { name: "", relation: "", phone: "" }, statement_of_purpose: "", status: "submitted", submitted_at: new Date().toISOString(), created_at: new Date().toISOString() }); });
  const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
  await runSmsQueue();
  expect(fetchMock).not.toHaveBeenCalled();
  expect(smsState(await readDatabase()).jobs[0].status).toBe("skipped");
});

it("removes 90-day-old SMS history even without a provider token and preserves one-off automation deduplication", async () => {
  const old = new Date(Date.now() - 91 * 86400000).toISOString();
  await transaction(db => {
    db.registrations[0].created_at = old;
    const state = smsState(db);
    Object.assign(state.settings, { autoApplication: true, autoApplicationDays: 7, autoApplicationTime: "00:00", autoApplicationTemplateId: "template", autoApplicationCampaignIds: [db.campaigns[0].id] });
    state.jobs.push({ id: "old-private", campaignId: "auto-application:r", kind: "application_pending", candidateId: "application_pending:r", studentId: "s", phone: "94771234567", body: "Private history", templateBody: "Private history", sender: "UnicomTIC", segments: 1, createdAt: old, status: "accepted" });
    state.jobs.push({ id: "new-private", campaignId: "recent", kind: "direct", candidateId: "direct:94712345678", phone: "94712345678", body: "Recent", templateBody: "Recent", sender: "UnicomTIC", segments: 1, createdAt: new Date().toISOString(), status: "accepted" });
  });
  const before = smsState(await readDatabase());
  expect(smsTickRequired(before, Date.now(), false)).toBe(true);
  vi.stubEnv("TEXTLK_API_TOKEN", ""); await runScheduledQueue();
  let state = smsState(await readDatabase());
  expect(state.jobs.map(j => j.id)).toEqual(["new-private"]);
  expect(state.autoCompletionKeys).toContain(autoCompletionKey("auto-application:r"));
  expect(JSON.stringify(state)).not.toContain("Private history");
  vi.stubEnv("TEXTLK_API_TOKEN", "test-token"); await runSmsQueue(0);
  state = smsState(await readDatabase());
  expect(state.jobs.map(j => j.id)).toEqual(["new-private"]);
});
it("protects recipient data and counts GSM extension and Unicode segments", async () => {
  expect((await GET(request(undefined, "examiner"), undefined)).status).toBe(403);
  expect(smsSegments("a".repeat(160)).segments).toBe(1);
  expect(smsSegments("^".repeat(81)).segments).toBe(2);
  expect(smsSegments("அ".repeat(71)).segments).toBe(2);
  expect(smsSegments("")).toMatchObject({ segments: 0, remaining: 160 });
  expect(smsSegments("a".repeat(161))).toMatchObject({ encoding: "GSM-7", length: 161, segments: 2, remaining: 145 });
  expect(smsSegments("அ".repeat(71))).toMatchObject({ encoding: "Unicode", length: 71, segments: 2, remaining: 63 });
  expect(smsSegments("😀")).toMatchObject({ encoding: "Unicode", length: 2, segments: 1 });
  expect(smsSegments("a".repeat(152) + "^" + "a".repeat(152)).segments).toBe(3);
});
it("deletes templates safely without restoring built-ins or affecting queued history", async () => {
  const template = smsState(await readDatabase()).templates.find(t => t.id === "starter-booked")!;
  const del = { action: "delete_template", id: template.id, updatedAt: template.updatedAt };
  expect((await POST(request(del, "examiner"), undefined)).status).toBe(403);
  expect((await POST(request({ ...del, updatedAt: "stale" }), undefined)).status).toBe(409);
  await transaction(db => { smsState(db).jobs.push({ id: "past", campaignId: "past", kind: "direct", candidateId: "direct:94771234567", phone: "94771234567", body: "old", templateBody: "old", sender: "UnicomTIC", segments: 1, createdAt: new Date().toISOString(), status: "accepted" }); });
  expect((await POST(request(del), undefined)).status).toBe(200);
  const state = smsState(await readDatabase());
  expect(state.templates.some(t => t.id === template.id)).toBe(false);
  expect(state.jobs.find(j => j.id === "past")?.body).toBe("old");
  expect((await POST(request(del), undefined)).status).toBe(404);
});
it("prevents deletion of the active automatic workshop reminder template", async () => {
  const template = smsState(await readDatabase()).templates.find(t => t.id === "starter-tomorrow")!;
  await transaction(db => Object.assign(smsState(db).settings, { autoWorkshop: true, autoTemplateId: template.id }));
  expect((await POST(request({ action: "delete_template", id: template.id, updatedAt: template.updatedAt }), undefined)).status).toBe(409);
  expect(smsState(await readDatabase()).templates.some(t => t.id === template.id)).toBe(true);
  expect((await POST(request({ action: "template", template: { ...template, body: "Changed message" } }), undefined)).status).toBe(403);
  expect((await POST(request({ action: "template", template: { ...template, active: false } }, "super_admin"), undefined)).status).toBe(409);
});
it("uses a short same-site SMS form link that survives a slug change", async () => {
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://uticx.com");
  await transaction(db => {
    db.customForms = [{ id: "stable-form-id", slug: "a-long-application-form-name", type: "application", application_mode: "open", campaign_id: db.campaigns[0].id, is_active: true, submissions_count: 0 } as any];
  });
  const code = shortFormCode("stable-form-id");
  const candidate = smsCandidates(await readDatabase(), "application_pending")[0];
  expect(candidate.values.application_link).toBe(`https://uticx.com/s/${code}`);
  const req = new NextRequest(`https://uticx.com/s/${code}`);
  let response = await shortLinkGet(req, { params: { code } });
  expect(response.status).toBe(307);
  expect(response.headers.get("location")).toBe("/form/a-long-application-form-name");
  await transaction(db => { db.customForms[0].slug = "another-long-application-name"; });
  response = await shortLinkGet(req, { params: { code } });
  expect(response.headers.get("location")).toBe("/form/another-long-application-name");
  expect((await shortLinkGet(new NextRequest("https://uticx.com/s/invalid"), { params: { code: "invalid" } })).status).toBe(404);
});
it("explains separately whether the Text.lk token or sender ID is missing", async () => {
  const input = { action: "preview", kind: "application_pending", ids: ["application_pending:r"], numbers: "", templateId: "template" };
  await transaction(db => { smsState(db).settings.sender = ""; });
  const missingSender = await POST(request(input), undefined);
  expect(missingSender.status).toBe(400);
  expect((await missingSender.json()).message).toContain("Sender ID is missing");
  vi.stubEnv("TEXTLK_API_TOKEN", "");
  const missingToken = await POST(request(input), undefined);
  expect(missingToken.status).toBe(400);
  expect((await missingToken.json()).message).toContain("API token is missing");
});
it("saves supported Text.lk Sender IDs and explains invalid settings", async () => {
  const settings = smsState(await readDatabase()).settings;
  expect((await POST(request({ action: "settings", settings }, "admin"), undefined)).status).toBe(403);
  for (const sender of ["Unicom TIC", "Unicom-TIC", "Text.lk", "Brand_1", "+94771234567"]) {
    const response = await POST(request({ action: "settings", settings: { ...settings, sender } }, "super_admin"), undefined);
    expect(response.status).toBe(200);
    expect(smsState(await readDatabase()).settings.sender).toBe(sender);
  }
  const badSender = await POST(request({ action: "settings", settings: { ...settings, sender: "An overly long sender name" } }, "super_admin"), undefined);
  expect(badSender.status).toBe(400);
  const senderError = await badSender.json();
  expect(senderError.message).toContain("Sender ID");
  expect(senderError.fieldErrors.sender[0]).toContain("up to 11");
  const badLimit = await POST(request({ action: "settings", settings: { ...settings, sender: "Unicom TIC", dailyLimit: 0 } }, "super_admin"), undefined);
  expect(badLimit.status).toBe(400);
  const limitError = await badLimit.json();
  expect(limitError.message).toContain("Daily limit");
  expect(limitError.fieldErrors.dailyLimit).toBeDefined();
});
it("previews personalized messages, queues once and sends through the server", async () => {
  const body = { kind: "application_pending", ids: ["application_pending:r"], numbers: "", templateId: "template" };
  const p = await (await POST(request({ action: "preview", ...body }), undefined)).json();
  expect(p.rows[0]).toMatchObject({ phone: "94771234567", body: "Hello Test Student", segments: 1 });
  const confirmation = { action: "queue", ...body, expiresAt: p.expiresAt, token: p.token };
  const key = "same-confirmation-123456789";
  expect((await POST(request(confirmation, "admin", key), undefined)).status).toBe(200);
  expect((await POST(request(confirmation, "admin", key), undefined)).status).toBe(200);
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ status: "success", data: { uid: "provider-1" } }), { status: 200, headers: { "content-type": "application/json" } })); vi.stubGlobal("fetch", fetchMock);
  await runSmsQueue();
  const jobs = smsState(await readDatabase()).jobs; expect(jobs).toHaveLength(1); expect(jobs[0]).toMatchObject({ status: "accepted", providerId: "provider-1" });
  expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe("Bearer test-token");
});
it("allows a shared active template for direct numbers but rejects personal variables", async () => {
  await transaction(db => {
    smsState(db).templates.push({ id: "shared", name: "Shared", kind: "application_pending", body: "Please visit the office.", active: true, updatedAt: new Date().toISOString() });
  });
  const shared = { action: "preview", kind: "direct", ids: [], numbers: "0771234567", templateId: "shared" };
  const response = await POST(request(shared), undefined);
  expect(response.status).toBe(200);
  expect((await response.json()).rows[0].body).toBe("Please visit the office.");
  expect((await POST(request({ ...shared, templateId: "template" }), undefined)).status).toBe(400);
  expect((await POST(request({ action: "template", template: { name: "Direct", kind: "direct", body: "Hello {{name}}", active: true } }), undefined)).status).toBe(400);
});
it("stores an explicit template language without inferring recipient language", async () => {
  const response = await POST(request({ action: "template", template: { name: "Tamil reminder", kind: "direct", body: "வணக்கம்", language: "ta", active: true } }), undefined);
  expect(response.status).toBe(200);
  const saved = (await response.json()).template;
  expect(saved.language).toBe("ta");
  const preview = await (await POST(request({ action: "preview", kind: "direct", ids: [], numbers: "0771234567", templateId: saved.id }), undefined)).json();
  expect(preview.rows[0]).toMatchObject({ body: "வணக்கம்", encoding: "Unicode" });
});
it("sends the exact personalized preview only to the test phone and leaves the campaign available", async () => {
  const input = { kind: "application_pending", ids: ["application_pending:r"], numbers: "", templateId: "template" };
  const preview = await (await POST(request({ action: "preview", ...input }), undefined)).json();
  const test = { action: "test", ...input, token: preview.token, expiresAt: preview.expiresAt, testPhone: "0712345678" };
  expect((await POST(request(test, "examiner"), undefined)).status).toBe(403);
  expect((await POST(request({ ...test, token: "bad" }), undefined)).status).toBe(409);
  expect((await POST(request({ ...test, testPhone: "invalid" }), undefined)).status).toBe(400);
  const key = "same-test-confirmation-12345";
  expect((await POST(request(test, "admin", key), undefined)).status).toBe(200);
  expect((await POST(request(test, "admin", key), undefined)).status).toBe(200);
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ status: "success", data: { uid: "test-id" } }), { status: 200 })); vi.stubGlobal("fetch", fetchMock);
  await runSmsQueue();
  let jobs = smsState(await readDatabase()).jobs;
  expect(jobs).toHaveLength(1);
  expect(jobs[0]).toMatchObject({ phone: "94712345678", body: preview.rows[0].body, isTest: true, status: "accepted" });
  expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ recipient: "94712345678", message: preview.rows[0].body });
  const queued = await POST(request({ action: "queue", ...input, token: preview.token, expiresAt: preview.expiresAt }), undefined);
  expect(queued.status).toBe(200);
  jobs = smsState(await readDatabase()).jobs;
  expect(jobs).toHaveLength(2);
  expect(jobs[1]).toMatchObject({ phone: "94771234567", status: "queued" });
  expect(jobs[1].isTest).toBeUndefined();
});
it("rejects a preview if the selected recipient has applied before confirmation", async () => {
  const body = { kind: "application_pending", ids: ["application_pending:r"], numbers: "", templateId: "template" };
  const p = await (await POST(request({ action: "preview", ...body }), undefined)).json();
  await transaction(db => { db.applications.push({ id: "a", application_no: "APP", registration_id: "r", student_id: "s", campaign_id: db.campaigns[0].id, ol_results: { year: "", index_no: "", maths: "", english: "", science: "" }, al_results: { stream: "", year: "", index_no: "", summary: "" }, emergency_contact: { name: "", relation: "", phone: "" }, statement_of_purpose: "", status: "submitted", submitted_at: new Date().toISOString(), created_at: new Date().toISOString() }); });
  expect((await POST(request({ action: "queue", ...body, expiresAt: p.expiresAt, token: p.token }), undefined)).status).toBe(409);
  expect(smsState(await readDatabase()).jobs).toHaveLength(0);
});
it("skips a queued application reminder when the candidate submits before dispatch", async () => {
  const input = { kind: "application_pending", ids: ["application_pending:r"], numbers: "", templateId: "template" };
  const p = await (await POST(request({ action: "preview", ...input }), undefined)).json();
  expect((await POST(request({ action: "queue", ...input, expiresAt: p.expiresAt, token: p.token }), undefined)).status).toBe(200);
  await transaction(db => { db.applications.push({ id: "a", application_no: "APP", registration_id: "r", student_id: "s", campaign_id: db.campaigns[0].id, ol_results: { year: "", index_no: "", maths: "", english: "", science: "" }, al_results: { stream: "", year: "", index_no: "", summary: "" }, emergency_contact: { name: "", relation: "", phone: "" }, statement_of_purpose: "", status: "submitted", submitted_at: new Date().toISOString(), created_at: new Date().toISOString() }); });
  const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock); await runSmsQueue();
  expect(fetchMock).not.toHaveBeenCalled(); expect(smsState(await readDatabase()).jobs[0].status).toBe("skipped");
});
it("marks a timeout uncertain rather than retrying a possibly charged message", async () => {
  const body = { kind: "direct", ids: [], numbers: "0771234567", templateId: "direct" };
  await transaction(db => smsState(db).templates.push({ id: "direct", name: "Test", kind: "direct", body: "Test message", active: true, updatedAt: new Date().toISOString() }));
  const p = await (await POST(request({ action: "preview", ...body }), undefined)).json();
  expect((await POST(request({ action: "queue", ...body, expiresAt: p.expiresAt, token: p.token }), undefined)).status).toBe(200);
  const fetchMock = vi.fn().mockRejectedValue(new Error("timeout")); vi.stubGlobal("fetch", fetchMock);
  await runSmsQueue(); await runSmsQueue();
  expect(fetchMock).toHaveBeenCalledTimes(1); const job = smsState(await readDatabase()).jobs[0]; expect(job.status).toBe("uncertain");
  expect((await POST(request({ action: "resolve", id: job.id, outcome: "failed" }, "examiner"), undefined)).status).toBe(403);
  expect((await POST(request({ action: "resolve", id: job.id, outcome: "failed" }), undefined)).status).toBe(200);
  expect(smsState(await readDatabase()).jobs[0].status).toBe("failed");
});
it("finds only confirmed bookings tomorrow in Sri Lanka and uses workshop details", async () => {
  const now = Date.now();
  await transaction(db => {
    db.workshops.push({ id: "w", campaign_id: db.campaigns[0].id, title: "Orientation", description: "", venue: "Jaffna", address: "Main Road", google_maps_url: "", start_time: new Date(now + 86400000).toISOString(), end_time: new Date(now + 90000000).toISOString(), reminder_schedule: { days_before: [] }, is_active: true, created_at: new Date(now).toISOString() });
    db.workshopBookings.push({ id: "b", registration_id: "r", student_id: "s", workshop_id: "w", status: "confirmed", created_at: new Date(now).toISOString() });
  });
  const rows = smsCandidates(await readDatabase(), "workshop_tomorrow", now); expect(rows).toHaveLength(1); expect(rows[0].values).toMatchObject({ workshop_name: "Orientation", venue: "Jaffna", address: "Main Road" });
  await transaction(db => { db.workshopBookings[0].status = "cancelled"; });
  expect(smsCandidates(await readDatabase(), "workshop_tomorrow", now)).toHaveLength(0);
});
it("does not send a queued workshop reminder after a booking is cancelled", async () => {
  const now = Date.now();
  await transaction(db => {
    db.workshops.push({ id: "w", campaign_id: db.campaigns[0].id, title: "Orientation", description: "", venue: "Jaffna", address: "", google_maps_url: "", start_time: new Date(now + 86400000).toISOString(), end_time: new Date(now + 90000000).toISOString(), reminder_schedule: { days_before: [] }, is_active: true, created_at: new Date(now).toISOString() });
    db.workshopBookings.push({ id: "b", registration_id: "r", student_id: "s", workshop_id: "w", status: "confirmed", created_at: new Date(now).toISOString() });
    smsState(db).templates.push({ id: "workshop", name: "Workshop", kind: "workshop_tomorrow", body: "Tomorrow at {{venue}}", active: true, updatedAt: new Date(now).toISOString() });
  });
  const input = { kind: "workshop_tomorrow", ids: ["workshop_tomorrow:b"], numbers: "", templateId: "workshop" };
  const p = await (await POST(request({ action: "preview", ...input }), undefined)).json();
  expect((await POST(request({ action: "queue", ...input, expiresAt: p.expiresAt, token: p.token }), undefined)).status).toBe(200);
  await transaction(db => { db.workshopBookings[0].status = "cancelled"; });
  const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock); await runSmsQueue();
  expect(fetchMock).not.toHaveBeenCalled(); expect(smsState(await readDatabase()).jobs[0].status).toBe("skipped");
});
it("automatically queues a selected workshop once and excludes late bookings", async () => {
  const now = Date.now();
  await transaction(db => {
    db.workshops.push({ id: "w", campaign_id: db.campaigns[0].id, title: "Orientation", description: "", venue: "Jaffna", address: "", google_maps_url: "", start_time: new Date(now + 86400000).toISOString(), end_time: new Date(now + 90000000).toISOString(), reminder_schedule: { days_before: [] }, is_active: true, created_at: new Date(now).toISOString() });
    db.workshopBookings.push({ id: "b", registration_id: "r", student_id: "s", workshop_id: "w", status: "confirmed", created_at: new Date(now - 2 * 86400000).toISOString() });
    db.workshopBookings.push({ id: "late", registration_id: "r", student_id: "s", workshop_id: "w", status: "confirmed", created_at: new Date(now).toISOString() });
    const state = smsState(db); state.templates.push({ id: "workshop", name: "Workshop", kind: "workshop_tomorrow", body: "Tomorrow at {{venue}}", active: true, updatedAt: new Date(now).toISOString() });
    Object.assign(state.settings, { autoWorkshop: true, autoTime: "00:00", autoTemplateId: "workshop", workshopIds: ["w"] });
  });
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ status: true, data: { sms_id: "id" } }), { status: 200 })); vi.stubGlobal("fetch", fetchMock);
  await runSmsQueue(); await runSmsQueue();
  expect(fetchMock).toHaveBeenCalledTimes(1); expect(smsState(await readDatabase()).jobs).toHaveLength(1);
});
it("queues an automatic booking confirmation once and skips it if the workshop is disabled", async () => {
  const now = Date.now();
  await transaction(db => {
    db.workshops.push({ id: "w", campaign_id: db.campaigns[0].id, title: "Orientation", description: "", venue: "Jaffna", address: "", google_maps_url: "", start_time: new Date(now + 86400000).toISOString(), end_time: new Date(now + 90000000).toISOString(), reminder_schedule: { days_before: [] }, is_active: true, created_at: new Date(now).toISOString() });
    db.workshopBookings.push({ id: "b", registration_id: "r", student_id: "s", workshop_id: "w", status: "confirmed", created_at: new Date(now).toISOString() });
    Object.assign(smsState(db).settings, { autoBooking: true, autoTime: "00:00", autoBookingTemplateId: "starter-booked", workshopIds: ["w"] });
  });
  expect(smsTickRequired(smsState(await readDatabase()))).toBe(true);
  await runSmsQueue(0); await runSmsQueue(0);
  expect(smsState(await readDatabase()).jobs).toHaveLength(1);
  await transaction(db => { db.workshops[0].is_active = false; });
  const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock); await runSmsQueue();
  expect(fetchMock).not.toHaveBeenCalled(); expect(smsState(await readDatabase()).jobs[0].status).toBe("skipped");
});
it("only queues automatic absence follow-up for marked absences", async () => {
  const now = Date.now();
  await transaction(db => {
    db.workshops.push({ id: "w", campaign_id: db.campaigns[0].id, title: "Orientation", description: "", venue: "Jaffna", address: "", google_maps_url: "", start_time: new Date(now - 90000000).toISOString(), end_time: new Date(now - 86400000).toISOString(), reminder_schedule: { days_before: [] }, is_active: false, created_at: new Date(now - 100000000).toISOString() });
    db.workshopBookings.push({ id: "b", registration_id: "r", student_id: "s", workshop_id: "w", status: "confirmed", created_at: new Date(now - 100000000).toISOString() });
    Object.assign(smsState(db).settings, { autoAbsent: true, autoTime: "00:00", autoAbsentTemplateId: "starter-absent", workshopIds: ["w"] });
  });
  await runSmsQueue(0); expect(smsState(await readDatabase()).jobs).toHaveLength(0);
  await transaction(db => { db.attendance.push({ id: "att", workshop_id: "w", student_id: "s", status: "absent", student_exam_id: "", marked_by: "admin", marked_at: new Date(now).toISOString(), verification_method: "manual" }); delete smsState(db).lastWorkshopFollowupScanDay; });
  await runSmsQueue(0); expect(smsState(await readDatabase()).jobs[0]).toMatchObject({ campaignId: "auto-absent:b", status: "queued" });
  await transaction(db => { db.attendance[0].status = "attended"; });
  const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock); await runSmsQueue();
  expect(fetchMock).not.toHaveBeenCalled(); expect(smsState(await readDatabase()).jobs[0].status).toBe("skipped");
});
it("avoids loading the full store when SMS is idle, while waking for due reminders and queued jobs", async () => {
  const state = smsState(await readDatabase()), now = Date.now();
  expect(smsTickRequired(undefined, now)).toBe(false);
  expect(smsTickRequired(state, now)).toBe(false);
  state.templates.push({ id: "w", name: "Workshop", kind: "workshop_tomorrow", body: "Reminder", active: true, updatedAt: new Date(now).toISOString() });
  Object.assign(state.settings, { autoWorkshop: true, autoTime: "00:00", autoTemplateId: "w", workshopIds: ["w"] });
  expect(smsTickRequired(state, now)).toBe(true);
  state.lastAutoScanDay = new Date(now + 19800000).toISOString().slice(0, 10);
  expect(smsTickRequired(state, now)).toBe(false);
  state.jobs.push({ id: "job", campaignId: "campaign", kind: "direct", candidateId: "direct:94771234567", phone: "94771234567", sender: "UnicomTIC", body: "Test", templateBody: "Test", segments: 1, createdAt: new Date(now).toISOString(), status: "queued" });
  expect(smsTickRequired(state, now)).toBe(true);
});
it("blocks a campaign exceeding the unit limit and prevents preview tampering", async () => {
  await transaction(db => { smsState(db).settings.dailyLimit = 1; smsState(db).templates.push({ id: "direct", name: "Direct", kind: "direct", body: "Test", active: true, updatedAt: new Date().toISOString() }); });
  const body = { kind: "direct", ids: [], numbers: "0771234567", templateId: "direct" };
  const p = await (await POST(request({ action: "preview", ...body }), undefined)).json();
  expect((await POST(request({ action: "queue", ...body, numbers: "0771234568", expiresAt: p.expiresAt, token: p.token }), undefined)).status).toBe(409);
  expect((await POST(request({ action: "preview", ...body, numbers: "0771234567,0771234568" }), undefined)).status).toBe(400);
  expect(smsState(await readDatabase()).jobs).toHaveLength(0);
});

it("requires a sent candidate-linked workshop invitation and removes candidates once any workshop is booked", async () => {
  const now = Date.now();
  await transaction(db => {
    db.applications.push({ id: "a", application_no: "APP", registration_id: "r", student_id: "s", campaign_id: db.campaigns[0].id, ol_results: { year: "", index_no: "", maths: "", english: "", science: "" }, al_results: { stream: "", year: "", index_no: "", summary: "" }, emergency_contact: { name: "", relation: "", phone: "" }, statement_of_purpose: "", status: "submitted", submitted_at: new Date(now).toISOString(), created_at: new Date(now).toISOString() });
    db.workshops.push({ id: "w", campaign_id: db.campaigns[0].id, title: "Workshop", description: "", venue: "Jaffna", address: "", google_maps_url: "", start_time: new Date(now + 86400000).toISOString(), end_time: new Date(now + 90000000).toISOString(), reminder_schedule: { days_before: [] }, is_active: true, created_at: new Date(now).toISOString() });
    db.outbox.push({ id: "invite", key: "manual:invite", type: "email", status: "queued", attempts: 0, created_at: new Date(now).toISOString(), payload: { templateId: "workshop_invitation", notificationEvent: "manual_message", candidateMessage: { recordId: "a", registrationId: "r" } } });
  });
  expect(smsCandidates(await readDatabase(), "workshop_unbooked")).toHaveLength(0);
  await transaction(db => { db.outbox.find(j => j.id === "invite")!.status = "sent"; });
  expect(smsCandidates(await readDatabase(), "workshop_unbooked")).toHaveLength(1);
  await transaction(db => smsState(db).templates.push({ id: "pending-booking", name: "Booking", kind: "workshop_unbooked", body: "Hello {{name}}", active: true, updatedAt: new Date(now).toISOString() }));
  const input = { kind: "workshop_unbooked", ids: ["workshop_unbooked:r"], numbers: "", templateId: "pending-booking" };
  const preview = await (await POST(request({ action: "preview", ...input }), undefined)).json();
  await transaction(db => { db.workshopBookings.push({ id: "b", registration_id: "r", student_id: "s", workshop_id: "w", status: "confirmed", created_at: new Date(now).toISOString() }); });
  expect(smsCandidates(await readDatabase(), "workshop_unbooked")).toHaveLength(0);
  expect((await POST(request({ action: "queue", ...input, token: preview.token, expiresAt: preview.expiresAt }), undefined)).status).toBe(409);
  expect(smsState(await readDatabase()).jobs).toHaveLength(0);
  await transaction(db => { db.workshopBookings.find(b => b.id === "b")!.status = "cancelled"; });
  expect(smsCandidates(await readDatabase(), "workshop_unbooked")).toHaveLength(1);
});

it("separates confirmed, absent and unmarked workshop attendance by booking", async () => {
  const now = Date.now();
  await transaction(db => {
    for (const id of ["w1", "w2"]) db.workshops.push({ id, campaign_id: db.campaigns[0].id, title: id, description: "", venue: "Jaffna", address: "", google_maps_url: "", start_time: new Date(now - 90000000).toISOString(), end_time: new Date(now - 86400000).toISOString(), reminder_schedule: { days_before: [] }, is_active: false, created_at: new Date(now - 100000000).toISOString() });
    for (const id of ["w1", "w2"]) db.workshopBookings.push({ id: `b-${id}`, registration_id: "r", student_id: "s", workshop_id: id, status: "confirmed", created_at: new Date(now - 100000000).toISOString() });
    db.attendance.push({ id: "att", workshop_id: "w1", student_id: "s", status: "absent", student_exam_id: "", marked_by: "admin", marked_at: new Date(now).toISOString(), verification_method: "manual" });
  });
  const db = await readDatabase();
  expect(smsCandidates(db, "workshop_booked", now).map(c => c.workshopId)).toEqual(["w1", "w2"]);
  expect(smsCandidates(db, "workshop_missed", now).map(c => c.workshopId)).toEqual(["w1"]);
  expect(smsCandidates(db, "attendance_pending", now).map(c => c.workshopId)).toEqual(["w2"]);
  const result = await (await GET(request(), undefined)).json();
  expect(result.workshops.find((w: { id: string }) => w.id === "w1")).toMatchObject({ booked: 1, remaining: null, sheet: { enabled: false } });
});
