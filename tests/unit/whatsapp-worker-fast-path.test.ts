import { expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({ select: vi.fn(), maybeSingle: vi.fn(), read: vi.fn() }));
vi.mock("../../src/lib/data/repository", () => ({ storageMode: () => "supabase", readDatabase: mock.read, transaction: vi.fn() }));
vi.mock("../../src/lib/supabase/admin", () => ({ createAdminClient: () => ({ from: () => ({ select: (query: string) => { mock.select(query); return { eq: () => ({ maybeSingle: mock.maybeSingle }) }; } }) }) }));
import { whatsAppWorkerHasWork, whatsAppWorkDue } from "../../src/lib/whatsapp/automation-worker";

it("reads only the next-run marker and skips full database snapshots when idle", async () => {
  mock.maybeSingle.mockResolvedValueOnce({ data: { due: null }, error: null });
  expect(await whatsAppWorkerHasWork()).toBe(false);
  expect(mock.select).toHaveBeenCalledWith("due:data->whatsapp->automationNextRun,campaignDue:data->whatsapp->campaignNextRun");
  expect(mock.read).not.toHaveBeenCalled();
  mock.maybeSingle.mockResolvedValueOnce({ data: { due: new Date(Date.now() + 60000).toISOString() }, error: null });
  expect(await whatsAppWorkerHasWork()).toBe(false);
  mock.maybeSingle.mockResolvedValueOnce({ data: { due: new Date(Date.now() - 1000).toISOString() }, error: null });
  expect(await whatsAppWorkerHasWork()).toBe(true);
  mock.maybeSingle.mockResolvedValueOnce({ data: null, error: { message: "database error" } });
  await expect(whatsAppWorkerHasWork()).rejects.toMatchObject({ code: "DATABASE_UNAVAILABLE" });
});

it("checks campaign and automation markers with one small query", async () => {
  mock.maybeSingle.mockResolvedValueOnce({ data: { due: null, campaignDue: new Date(Date.now() - 1000).toISOString() }, error: null });
  expect(await whatsAppWorkDue()).toEqual({ automation: false, campaign: true });
});
