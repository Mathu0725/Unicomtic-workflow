import { afterAll, beforeAll, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import { initialDatabase } from "../../src/lib/data/repository";

let pg: PGlite;
const db = initialDatabase();
db.outbox = [
  { type: "email", status: "sent", payload: { body: "x".repeat(200000) } },
  { type: "sheet", status: "queued", payload: { rows: ["private"] } },
  { type: "email", status: "failed", payload: {} },
] as any;
db.formSubmissions = [{ form_id: "f1", answers: { secret: "y".repeat(100000) } }, { form_id: "f2" }] as any;

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE TABLE public.platform_state (id text PRIMARY KEY, version bigint NOT NULL, data jsonb NOT NULL);
    ALTER TABLE public.platform_state ENABLE ROW LEVEL SECURITY;
    GRANT SELECT ON public.platform_state TO service_role;`);
  await pg.exec(await readFile("scripts/sql/read-dashboard-state.sql", "utf8"));
  await pg.query("INSERT INTO public.platform_state VALUES ('admissions', 7, $1::jsonb)", [JSON.stringify(db)]);
}, 60000);
afterAll(async () => { await pg?.close(); });

it("returns dashboard fields without job payloads or submission answers, without changing storage", async () => {
  await pg.exec("SET ROLE service_role");
  try {
    const { rows } = await pg.query<{ result: any }>("SELECT public.read_dashboard_state() AS result");
    const result = rows[0].result;
    expect(result.version).toBe(7);
    expect(result.outbox).toEqual(db.outbox.map(({ type, status }) => ({ type, status })));
    expect(result.formSubmissions).toEqual(db.formSubmissions.map(({ form_id }) => ({ form_id })));
    for (const field of ["registrations", "applications", "students", "attendance", "selectionDecisions", "interviewCandidates", "examResults", "customForms", "workshops", "workshopBookings"] as const) expect(result[field]).toEqual(JSON.parse(JSON.stringify(db[field])));
    expect(JSON.stringify(result).length).toBeLessThan(JSON.stringify(db).length / 4);
  } finally { await pg.exec("RESET ROLE"); }
  const { rows } = await pg.query<{ version: number; data: unknown }>("SELECT version, data FROM public.platform_state");
  expect(Number(rows[0].version)).toBe(7);
  expect(rows[0].data).toEqual(JSON.parse(JSON.stringify(db)));
});

it.each(["anon", "authenticated"])("does not expose the dashboard projection to %s", async role => {
  await pg.exec(`SET ROLE ${role}`);
  try { await expect(pg.query("SELECT public.read_dashboard_state()")).rejects.toMatchObject({ code: "42501" }); }
  finally { await pg.exec("RESET ROLE"); }
});

it("returns null for missing state", async () => {
  await pg.exec("BEGIN; DELETE FROM public.platform_state");
  try { expect((await pg.query<{ result: unknown }>("SELECT public.read_dashboard_state() AS result")).rows[0].result).toBeNull(); }
  finally { await pg.exec("ROLLBACK"); }
});
