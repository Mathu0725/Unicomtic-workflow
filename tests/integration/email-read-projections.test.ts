import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const state = vi.hoisted(() => ({ db: null as any, version: 7 as any, missing: false, error: false, failNextProjection: false, queries: [] as string[], writes: 0 }));
vi.mock("../../src/lib/supabase/admin", () => ({ createAdminClient: () => ({
  from: () => ({ select: (columns: string) => ({ eq: () => ({ maybeSingle: async () => {
    state.queries.push(columns);
    if (state.failNextProjection && columns !== "version,data") { state.failNextProjection = false; return { data: null, error: { code: "NETWORK" } }; }
    if (state.error) return { data: null, error: { code: "NETWORK" } };
    if (state.missing) return { data: null, error: null };
    const row: Record<string, unknown> = { version: state.version };
    for (const column of columns.split(",")) {
      if (column === "data") row.data = structuredClone(state.db);
      else if (column !== "version") {
        const [alias, field] = column.split(":data->");
        row[alias] = structuredClone(state.db[field] ?? null);
      }
    }
    return { data: row, error: null };
  } }) }) }),
  rpc: async (_name: string, args: any) => {
    if (_name === "read_email_budget_state") return { data: null, error: { code: "PGRST202" } };
    if (_name === "read_platform_state_fields") {
      state.queries.push(["version", ...args.requested_fields.map((field: string) => `${field}:data->${field}`)].join(","));
      if (state.failNextProjection) { state.failNextProjection = false; return { data: null, error: { code: "NETWORK" } }; }
      if (state.error) return { data: null, error: { code: "NETWORK" } };
      if (state.missing) return { data: null, error: null };
      return { data: Object.fromEntries([["version", state.version], ...args.requested_fields.map((field: string) => [field, structuredClone(state.db[field] ?? null)])]), error: null };
    }
    if (args.expected_version !== state.version) return { data: false, error: null };
    state.db = structuredClone(args.next_data); state.version++; state.writes++;
    return { data: true, error: null };
  },
}) }));

import { initialDatabase, readDatabaseFields, checkDatabaseConnection, transaction } from "../../src/lib/data/repository";
import { signSession, SESSION_COOKIE } from "../../src/lib/security/session";
import { GET as manual } from "../../src/app/api/admin/email/manual/route";
import { GET as candidates } from "../../src/app/api/admin/email/candidates/route";
import { GET as limits } from "../../src/app/api/admin/email/limits/route";
import { GET as accounts } from "../../src/app/api/admin/email/accounts/route";
import { GET as activity } from "../../src/app/api/admin/notifications/route";
beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://egress-test.supabase.co");
  vi.stubEnv("SEED_DEMO_DATA", "true");
  vi.stubEnv("APP_SECRET", "egress-test-only-secret-with-more-than-32-characters");
  vi.stubEnv("NODE_ENV", "test");
  state.db = structuredClone(initialDatabase());
  state.db.customForms.forEach((form: any) => { form.is_active = true; form.status = "published"; });
  state.db.outbox = [{ id: "history-retained", key: "manual:example", type: "email", status: "sent", created_at: new Date().toISOString(), completed_at: new Date().toISOString(), payload: { html: "x".repeat(100000), to: "student@example.test", subject: "Example", templateId: "application_invitation", manualBatchId: "test-batch" } }];
  state.version = 7; state.missing = false; state.error = false; state.failNextProjection = false; state.queries = []; state.writes = 0;
});
afterEach(() => vi.unstubAllEnvs());

it.each([
  ["/api/admin/email/manual", manual, ["integrations", "emailAccounts", "emailTemplates"]],
  ["/api/admin/email/manual?batchId=test-batch", manual, ["integrations", "emailAccounts", "emailTemplates", "outbox", "queueControl"]],
  ["/api/admin/email/limits", limits, ["integrations", "emailAccounts", "queueControl", "outbox"]],
  ["/api/admin/email/accounts", accounts, ["integrations", "emailAccounts", "queueControl", "outbox"]],
  ["/api/admin/email/candidates", candidates, ["students", "registrations", "applications", "formSubmissions", "workshopBookings", "campaigns", "customForms", "workshops", "outbox", "emailTemplates", "customEmailTemplates"]],
  ["/api/admin/notifications", activity, ["queueControl", "integrations", "emailAccounts", "students", "registrations", "applications", "formSubmissions", "workshopBookings", "workshops", "customForms", "campaigns", "outbox"]],
] as const)("serves %s without downloading unrelated history", async (url, handler, fields) => {
  const cookie = `${SESSION_COOKIE}=${signSession({ name: "Operator", email: "admin@example.test", role: "super_admin" })}`;
  const req = new NextRequest(`http://localhost${url}`, { headers: { cookie } });
  const form = state.db.customForms[0];
  const response = await handler(req, { params: Promise.resolve({ id: form.id, slug: form.slug }) });
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toContain("no-store");
  expect(state.queries).toEqual([["version", ...fields.map(field => `${field}:data->${field}`)].join(",")]);
  expect((await response.json()).success).toBe(true);
  expect(state.writes).toBe(0);
});

it("still checks admin authorization before reading any projected data", async () => {
  const response = await manual(new NextRequest("http://localhost/api/admin/email/manual"), undefined);
  expect(response.status).toBe(401);
  expect(state.queries).toHaveLength(0);
});

it("does not retry delivery activity with a full snapshot when its projection fails", async () => {
  const cookie = `${SESSION_COOKIE}=${signSession({ name: "Operator", email: "admin@example.test", role: "super_admin" })}`;
  const req = () => new NextRequest("http://localhost/api/admin/notifications", { headers: { cookie } });
  state.failNextProjection = true;
  const response = await activity(req(), undefined);
  expect(response.status).toBe(503);
  expect((await response.json()).code).toBe("DATABASE_UNAVAILABLE");
  expect(state.queries).toHaveLength(1);
  expect(state.queries[0]).not.toBe("version,data");
  expect(state.writes).toBe(0);
});

it("reports storage unavailable without a second delivery activity read", async () => {
  const cookie = `${SESSION_COOKIE}=${signSession({ name: "Operator", email: "admin@example.test", role: "super_admin" })}`;
  state.error = true;
  const response = await activity(new NextRequest("http://localhost/api/admin/notifications", { headers: { cookie } }), undefined);
  expect(response.status).toBe(503);
  expect((await response.json()).code).toBe("DATABASE_UNAVAILABLE");
  expect(state.queries).toHaveLength(1);
  expect(state.writes).toBe(0);
});

it("does not retry or hide a corrupt delivery activity snapshot", async () => {
  const cookie = `${SESSION_COOKIE}=${signSession({ name: "Operator", email: "admin@example.test", role: "super_admin" })}`;
  state.version = "invalid";
  const response = await activity(new NextRequest("http://localhost/api/admin/notifications", { headers: { cookie } }), undefined);
  expect(response.status).toBe(500);
  expect((await response.json()).code).toBe("STORAGE_CORRUPT");
  expect(state.queries).toHaveLength(1);
  expect(state.writes).toBe(0);
});

it("reads fresh changes and refuses undeclared field access instead of returning empty data", async () => {
  const first = await readDatabaseFields(["registrations"]);
  expect(first.registrations).toEqual(state.db.registrations);
  expect(() => first.students).toThrow("was not selected");
  expect(() => { first.registrations = []; }).toThrow("cannot replace fields");
  first.registrations.length = 0;
  state.db.registrations.push({ id: "another-server-commit" }); state.version++;
  const next = await readDatabaseFields(["registrations"]);
  expect(next.registrations).toEqual(state.db.registrations);
  expect(next.registrations.at(-1)?.id).toBe("another-server-commit");
});

it("keeps full transactional reads and preserves unrelated admissions/history when saving", async () => {
  await readDatabaseFields(["settings"]);
  const before = structuredClone(state.db);
  await transaction(db => { db.settings.institutionName = "Updated institution"; });
  expect(state.queries.at(-1)).toBe("version,data");
  expect(state.db).toEqual({ ...before, settings: { ...before.settings, institutionName: "Updated institution" } });
  expect(state.writes).toBe(1);
});

it("defaults legacy missing optional arrays while rejecting corrupt required data", async () => {
  delete state.db.staffAccounts;
  expect((await readDatabaseFields(["staffAccounts"])).staffAccounts).toEqual([]);
  state.db.students = "not-an-array";
  await expect(readDatabaseFields(["students"])).rejects.toMatchObject({ code: "STORAGE_CORRUPT" });
});

it.each([null, -1, 1.5, "broken"])("rejects invalid repository version %s", async version => {
  state.version = version;
  await expect(readDatabaseFields(["campaigns"])).rejects.toMatchObject({ code: "STORAGE_CORRUPT" });
  await expect(checkDatabaseConnection()).rejects.toMatchObject({ code: "STORAGE_CORRUPT" });
});

it("does not manufacture records when production storage is missing or unavailable", async () => {
  vi.stubEnv("NODE_ENV", "production"); vi.stubEnv("ALLOW_DATABASE_INITIALIZE", "false");
  state.missing = true;
  await expect(readDatabaseFields(["students"])).rejects.toMatchObject({ code: "STORAGE_MISSING" });
  await expect(checkDatabaseConnection()).rejects.toMatchObject({ code: "STORAGE_MISSING" });
  state.missing = false; state.error = true;
  await expect(readDatabaseFields(["students"])).rejects.toMatchObject({ code: "DATABASE_UNAVAILABLE" });
  await expect(checkDatabaseConnection()).rejects.toMatchObject({ code: "DATABASE_UNAVAILABLE" });
});

it("checks readiness using only repository metadata", async () => {
  await checkDatabaseConnection();
  expect(state.queries).toEqual(["version"]);
  expect(state.writes).toBe(0);
});
