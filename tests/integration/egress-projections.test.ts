import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const state = vi.hoisted(() => ({ db: null as any, rpcMissing: false, dashboardAvailable: false, error: false, calls: [] as string[], fields: [] as string[] }));
vi.mock("../../src/lib/supabase/admin", () => ({ createAdminClient: () => ({
  rpc: async (_name: string, args: { requested_fields: string[] }) => {
    if (_name === "read_email_budget_state") {
      state.calls.push("email_budget");
      return { data: null, error: { code: state.error ? "57014" : "PGRST202" } };
    }
    if (_name === "read_dashboard_state") {
      state.calls.push("dashboard");
      if (!state.dashboardAvailable) return { data: null, error: { code: "PGRST202" } };
      const row = structuredClone(state.db);
      row.version = 7;
      row.outbox = row.outbox.map(({ type, status }: any) => ({ type, status }));
      row.formSubmissions = row.formSubmissions.map(({ form_id }: any) => ({ form_id }));
      return { data: row, error: null };
    }
    state.calls.push("rpc");
    state.fields = args.requested_fields;
    if (state.rpcMissing) return { data: null, error: { code: "PGRST202" } };
    if (state.error) return { data: null, error: { code: "57014" } };
    return { data: Object.fromEntries([["version", 7], ...args.requested_fields.map(field => [field, structuredClone(state.db[field] ?? null)])]), error: null };
  },
  from: () => ({ select: (columns: string) => ({ eq: () => ({ maybeSingle: async () => {
    state.calls.push(columns);
    return { data: Object.fromEntries([["version", 7], ...columns.split(",").slice(1).map(column => {
      const [alias, field] = column.split(":data->");
      return [alias, structuredClone(state.db[field] ?? null)];
    })]), error: null };
  } }) }) }),
}) }));
import { initialDatabase, readDatabaseFields } from "../../src/lib/data/repository";
import { POST as login } from "../../src/app/api/auth/login/route";
import { GET as queueCheck } from "../../src/app/api/cron/process-queue/route";
import { GET as integrations } from "../../src/app/api/admin/integrations/route";
import { GET as stats } from "../../src/app/api/admin/stats/route";
import { SESSION_COOKIE, signSession } from "../../src/lib/security/session";

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://project.supabase.co");
  state.db = structuredClone(initialDatabase()); state.rpcMissing = false; state.dashboardAvailable = false; state.error = false; state.calls = []; state.fields = [];
});
afterEach(() => vi.unstubAllEnvs());

it("preserves dashboard results when the compact projection is available", async () => {
  vi.stubEnv("APP_SECRET", "test-session-secret-at-least-32-characters");
  state.db.outbox = [{ type: "email", status: "sent", payload: { body: "private" } }];
  const cookie = `${SESSION_COOKIE}=${signSession({ name: "Admin", email: "root@example.test", role: "super_admin" })}`;
  const request = () => new NextRequest("http://localhost/api/admin/stats", { headers: { cookie } });
  const baseline = await stats(request(), undefined);
  expect(baseline.status).toBe(200);
  expect(state.calls).toEqual(["dashboard", "rpc"]);
  state.calls = []; state.dashboardAvailable = true;
  const compact = await stats(request(), undefined);
  expect(compact.status).toBe(200);
  expect(await compact.json()).toEqual(await baseline.json());
  expect(state.calls).toEqual(["dashboard"]);
});

it("returns only requested fields using the optimized RPC", async () => {
  const db = await readDatabaseFields(["students", "registrations"]);
  expect(db.students).toEqual(state.db.students);
  expect(db.registrations).toEqual(state.db.registrations);
  expect(() => db.outbox).toThrow("was not selected");
  expect(state.calls).toEqual(["rpc"]);
});
it("falls back to the existing projection only when the RPC is missing", async () => {
  state.rpcMissing = true;
  const db = await readDatabaseFields(["students", "registrations"]);
  expect(db.students).toEqual(state.db.students);
  expect(state.calls).toEqual(["rpc", "version,students:data->students,registrations:data->registrations"]);
});
it("does not amplify a database timeout with another query", async () => {
  state.error = true;
  await expect(readDatabaseFields(["students", "registrations"])).rejects.toMatchObject({ code: "DATABASE_UNAVAILABLE" });
  expect(state.calls).toEqual(["rpc"]);
});
it("uses the existing email projection only if the compact RPC is absent", async () => {
  await readDatabaseFields(["integrations", "emailAccounts", "queueControl", "outbox"], "email_budget");
  expect(state.calls).toEqual(["email_budget", "rpc"]);
  state.calls = []; state.error = true;
  await expect(readDatabaseFields(["integrations", "emailAccounts", "queueControl", "outbox"], "email_budget")).rejects.toMatchObject({ code: "DATABASE_UNAVAILABLE" });
  expect(state.calls).toEqual(["email_budget"]);
});

it("reads only staff accounts for a staff login", async () => {
  vi.stubEnv("ADMIN_EMAIL", "root@example.test");
  vi.stubEnv("ADMIN_PASSWORD", "test-only-admin-password");
  const response = await login(new NextRequest("http://localhost/api/auth/login", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "unknown@example.test", password: "incorrect" }),
  }), undefined);
  expect(response.status).toBe(401);
  expect(state.calls).toEqual(["version,staffAccounts:data->staffAccounts"]);
});

it("checks scheduler credentials without loading unrelated records", async () => {
  const secret = "test-scheduler-secret-at-least-32-characters";
  vi.stubEnv("CRON_SECRET", secret);
  const response = await queueCheck(new NextRequest("http://localhost/api/cron/process-queue?check=1", {
    headers: { authorization: `Bearer ${secret}` },
  }), undefined);
  expect(response.status).toBe(200);
  expect(state.calls).toEqual(["rpc"]);
  expect(state.fields).toEqual(["integrations", "emailAccounts"]);
});

it("authorizes integration settings before reading only the needed fields", async () => {
  vi.stubEnv("APP_SECRET", "test-session-secret-at-least-32-characters");
  expect((await integrations(new NextRequest("http://localhost/api/admin/integrations"), undefined)).status).toBe(401);
  expect(state.calls).toEqual([]);
  const cookie = `${SESSION_COOKIE}=${signSession({ name: "Admin", email: "root@example.test", role: "super_admin" })}`;
  const response = await integrations(new NextRequest("http://localhost/api/admin/integrations", { headers: { cookie } }), undefined);
  expect(response.status).toBe(200);
  expect(state.fields).toEqual(["integrations", "customForms"]);
});
