import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
const mocks = vi.hoisted(() => ({ google: vi.fn() }));
vi.mock("../../src/lib/google/oauth", () => ({ googleRequest: mocks.google }));
import { transaction, readDatabase } from "../../src/lib/data/repository";
import { smsState } from "../../src/lib/sms/core";
import { signSession, SESSION_COOKIE } from "../../src/lib/security/session";
import { POST } from "../../src/app/api/admin/sms/numbers-sheet/route";
let directory: string;
const request = (body: object, role = "admin") => new NextRequest("http://localhost/api/admin/sms/numbers-sheet", {
  method: "POST", headers: { "Content-Type": "application/json", ...(role ? { Cookie: `${SESSION_COOKIE}=${signSession({ email: "admin@example.com", name: "Admin", role })}` } : {}) }, body: JSON.stringify(body),
});
const send = (body: object, role = "admin") => POST(request(body, role), {});
beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), "tic-sms-sheet-"));
  vi.stubEnv("DATA_DIR", directory); vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://mock.supabase.co"); vi.stubEnv("SEED_DEMO_DATA", "false"); vi.stubEnv("APP_SECRET", "sms-sheet-test-secret-at-least-32-characters");
  vi.resetAllMocks();
  await transaction(db => { db.integrations.google = { email: "staff@example.com", refresh_token: "test", scopes: [], connected_at: new Date().toISOString() }; });
});
afterEach(async () => { vi.unstubAllEnvs(); await rm(directory, { recursive: true, force: true }); });
async function connected() { await transaction(db => { smsState(db).numbersSheet = { id: "sheet-123" }; }); }

it("restricts creation to a super admin and stores one new sheet", async () => {
  expect((await send({ action: "create" }, "admin")).status).toBe(403);
  expect((await send({ action: "create" }, "")).status).toBe(401);
  expect(mocks.google).not.toHaveBeenCalled();
  mocks.google.mockResolvedValue({ spreadsheetId: "sheet-123" });
  const response = await send({ action: "create" }, "super_admin");
  expect(response.status).toBe(200);
  expect(smsState(await readDatabase()).numbersSheet).toEqual({ id: "sheet-123" });
  expect(JSON.parse(mocks.google.mock.calls[0][1].body).sheets[0].properties.title).toBe("SMS Numbers");
  expect((await send({ action: "create" }, "super_admin")).status).toBe(409);
  expect(mocks.google).toHaveBeenCalledTimes(1);
});

it("adds unique valid numbers as raw text and skips numbers already in the sheet", async () => {
  await connected();
  mocks.google.mockResolvedValueOnce({ values: [["Phone number"], ["077 123 4567"]] }).mockResolvedValueOnce({ updates: { updatedRows: 1 } });
  const response = await send({ action: "save", numbers: ["94771234567", "94771234568", "94771234568"] });
  expect(await response.json()).toMatchObject({ added: 1, alreadyPresent: 1 });
  const [url, options] = mocks.google.mock.calls[1];
  expect(url).toContain("valueInputOption=RAW&insertDataOption=INSERT_ROWS");
  expect(JSON.parse(options.body).values).toEqual([["94771234568"]]);
  expect(smsState(await readDatabase()).numbersSheet?.lock).toBeUndefined();
});

it("writes a header on the first save and never sends invalid numbers", async () => {
  await connected();
  expect((await send({ action: "save", numbers: ["=malicious"] })).status).toBe(400);
  expect(mocks.google).not.toHaveBeenCalled();
  mocks.google.mockResolvedValueOnce({}).mockResolvedValueOnce({ updates: { updatedRows: 2 } });
  expect((await send({ action: "save", numbers: ["94771234567"] })).status).toBe(200);
  expect(JSON.parse(mocks.google.mock.calls[1][1].body).values).toEqual([["Phone number"], ["94771234567"]]);
});

it("does not write if the expected sheet header was changed", async () => {
  await connected(); mocks.google.mockResolvedValue({ values: [["Other data"], ["anything"]] });
  expect((await send({ action: "save", numbers: ["94771234567"] })).status).toBe(409);
  expect(mocks.google).toHaveBeenCalledTimes(1);
});

it("prevents concurrent app saves during a Google request", async () => {
  await connected();
  let release!: (value: unknown) => void, started!: () => void;
  const entered = new Promise<void>(resolve => { started = resolve; });
  mocks.google.mockImplementationOnce(() => { started(); return new Promise(resolve => { release = resolve; }); }).mockResolvedValueOnce({ updates: { updatedRows: 1 } });
  const first = send({ action: "save", numbers: ["94771234567"] });
  await entered;
  expect((await send({ action: "save", numbers: ["94771234567"] })).status).toBe(409);
  release({ values: [["Phone number"]] });
  expect((await first).status).toBe(200);
});

it("holds an uncertain write and skips a confirmed existing number on retry", async () => {
  await connected();
  mocks.google.mockResolvedValueOnce({ values: [["Phone number"]] }).mockRejectedValueOnce(new Error("timeout"));
  expect((await send({ action: "save", numbers: ["94771234567"] })).status).toBe(503);
  expect((await send({ action: "save", numbers: ["94771234567"] })).status).toBe(409);
  await transaction(db => { smsState(db).numbersSheet!.lock!.expiresAt = 0; });
  mocks.google.mockResolvedValueOnce({ values: [["Phone number"], ["94771234567"]] });
  const result = await send({ action: "save", numbers: ["94771234567"] });
  expect(await result.json()).toMatchObject({ added: 0, alreadyPresent: 1 });
  expect(mocks.google).toHaveBeenCalledTimes(3);
});

it("requires an uncertain creation to be recovered or explicitly reset", async () => {
  mocks.google.mockRejectedValueOnce(new Error("timeout"));
  expect((await send({ action: "create" }, "super_admin")).status).toBe(503);
  await transaction(db => { smsState(db).numbersSheet!.lock!.expiresAt = 0; });
  expect((await send({ action: "create" }, "super_admin")).status).toBe(409);
  mocks.google.mockResolvedValueOnce({ spreadsheetId: "sheet-123", sheets: [{ properties: { title: "SMS Numbers" } }] }).mockResolvedValueOnce({});
  expect((await send({ action: "recover", sheetId: "https://docs.google.com/spreadsheets/d/sheet-123/edit" }, "super_admin")).status).toBe(200);
  expect(smsState(await readDatabase()).numbersSheet).toEqual({ id: "sheet-123" });
});
