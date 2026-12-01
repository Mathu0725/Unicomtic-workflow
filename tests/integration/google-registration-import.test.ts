import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { readDatabase, transaction } from "../../src/lib/data/repository";
import { importGoogleRegistrations } from "../../src/lib/admissions/google-registration-import";
import { GOOGLE_FORM_IMPORT_SOURCE } from "../../src/lib/admissions/imported-registration";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "tic-legacy-import-"));
  vi.stubEnv("DATA_DIR", dir); vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://mock.supabase.co"); vi.stubEnv("SEED_DEMO_DATA", "false");
});
afterEach(async () => { vi.unstubAllEnvs(); await rm(dir, { recursive: true, force: true }); });

it("imports one confirmed identity, queues one paced receipt, and leaves ambiguous or invalid groups for review", async () => {
  const row = { submittedAt: "2026-04-16T03:09:56.000Z", name: "Example Name", email: "person@example.com", phone: "0771234567", district: "Jaffna", sourceRow: 1 };
  const rows = [row, { ...row, sourceRow: 2, submittedAt: "2026-05-01T00:00:00.000Z" }, { ...row, sourceRow: 3, name: "Other Person", email: "other@example.com", phone: "0771234568" }, { ...row, sourceRow: 4, name: "Different Person", email: "other@example.com", phone: "0771234569" }, { ...row, sourceRow: 5, name: "Invalid Person", email: "invalid", phone: "0771234570" }];
  let intake = "";
  const first = await transaction(db => { intake = db.campaigns.find(c => c.is_active)!.id; return importGoogleRegistrations(db, rows, intake); });
  expect(first).toMatchObject({ imported: 1, reviewSource: 1, reviewInvalid: 1 });
  let db = await readDatabase();
  expect(db.registrations[0]).toMatchObject({ source: GOOGLE_FORM_IMPORT_SOURCE, terms_accepted: false, created_at: row.submittedAt });
  expect(db.students[0]).toMatchObject({ email: row.email, phone: row.phone, nic: "", nic_last_four: "" });
  expect(db.outbox).toHaveLength(1);
  expect(db.outbox[0]).toMatchObject({ status: "queued", payload: { to: row.email, importBatchId: `${GOOGLE_FORM_IMPORT_SOURCE}:${intake}`, templateId: "registration_confirmation" } });
  const repeated = await transaction(state => importGoogleRegistrations(state, rows, intake));
  expect(repeated).toMatchObject({ imported: 0, existing: 1, reviewSource: 1, reviewInvalid: 1 });
  db = await readDatabase(); expect(db.students).toHaveLength(1); expect(db.outbox).toHaveLength(1);
});
