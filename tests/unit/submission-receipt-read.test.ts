import { afterEach, beforeEach, expect, it, vi } from "vitest";
const database = vi.hoisted(() => ({ select: vi.fn(), eq: vi.fn(), maybeSingle: vi.fn(), from: vi.fn() }));
vi.mock("../../src/lib/supabase/admin", () => ({ createAdminClient: () => ({ from: database.from }) }));
import { readSubmissionReceipt } from "../../src/lib/data/repository";

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://receipt-check.supabase.co");
  database.from.mockReturnValue(database);
  database.select.mockReturnValue(database);
  database.eq.mockReturnValue(database);
});
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });

it("reads only submission receipts and returns only the matching unexpired receipt", async () => {
  const receipt = { key_hash: "match", request_hash: "request", status: 200, response: { success: true, batchId: "batch" }, expires_at: Date.now() + 60000 };
  database.maybeSingle.mockResolvedValue({ data: { version: 5, submissionReceipts: [{ ...receipt, key_hash: "other" }, receipt, { ...receipt, key_hash: "expired", expires_at: Date.now() - 1 }] }, error: null });
  expect(await readSubmissionReceipt("match")).toEqual(receipt);
  expect(await readSubmissionReceipt("expired")).toBeUndefined();
  expect(database.select).toHaveBeenCalledWith("version,submissionReceipts:data->submissionReceipts");
  expect(database.eq).toHaveBeenCalledWith("id", "admissions");
});

it("does not treat a database failure or corrupt receipt list as a confirmed missing batch", async () => {
  database.maybeSingle.mockResolvedValueOnce({ error: { message: "unavailable" }, data: null });
  await expect(readSubmissionReceipt("key")).rejects.toMatchObject({ code: "DATABASE_UNAVAILABLE" });
  database.maybeSingle.mockResolvedValueOnce({ error: null, data: { version: 1, submissionReceipts: {} } });
  await expect(readSubmissionReceipt("key")).rejects.toMatchObject({ code: "STORAGE_CORRUPT" });
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("ALLOW_DATABASE_INITIALIZE", "false");
  database.maybeSingle.mockResolvedValueOnce({ error: null, data: null });
  await expect(readSubmissionReceipt("key")).rejects.toMatchObject({ code: "STORAGE_MISSING" });
});
