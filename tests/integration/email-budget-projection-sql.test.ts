import { afterAll, beforeAll, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import { initialDatabase } from "../../src/lib/data/repository";
import { emailBudget } from "../../src/lib/email/sending-budget";

let pg: PGlite;
const db = initialDatabase();
const now = Date.now();
db.outbox = [
  { id: "sent", type: "email", status: "sent", created_at: new Date(now-1000).toISOString(), payload: { body: "x".repeat(200000) } },
  { id: "uncertain", type: "email", status: "uncertain", created_at: new Date(now-2000).toISOString(), delivery_attempts: [{account_id:"account", outcome:"uncertain", at:new Date(now-1000).toISOString()}], payload: { body: "private" } },
  { id: "sheet", type: "sheet", status: "sent", payload: { rows: ["private"] } },
] as any;
beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE TABLE public.platform_state (id text PRIMARY KEY, version bigint NOT NULL, data jsonb NOT NULL);
    ALTER TABLE public.platform_state ENABLE ROW LEVEL SECURITY; GRANT SELECT ON public.platform_state TO service_role;`);
  await pg.exec(await readFile("scripts/sql/read-email-budget-state.sql", "utf8"));
  await pg.query("INSERT INTO public.platform_state VALUES ('admissions', 7, $1::jsonb)", [JSON.stringify(db)]);
}, 60000);
afterAll(async () => { await pg?.close(); });
it("keeps budget and error metadata while removing private message payloads", async () => {
  await pg.exec("SET ROLE service_role");
  try {
    const { rows } = await pg.query<{ result: any }>("SELECT public.read_email_budget_state() AS result");
    const result = rows[0].result;
    expect(result.version).toBe(7);
    expect(result.outbox).toEqual(db.outbox.map(({ payload, ...job }) => job));
    expect(emailBudget(result, now)).toEqual(emailBudget(db, now));
    expect(JSON.stringify(result).length).toBeLessThan(JSON.stringify(db).length / 4);
  } finally { await pg.exec("RESET ROLE"); }
  const { rows } = await pg.query<{ version: number; data: unknown }>("SELECT version, data FROM public.platform_state");
  expect(Number(rows[0].version)).toBe(7);
  expect(rows[0].data).toEqual(JSON.parse(JSON.stringify(db)));
});
it.each(["anon", "authenticated"])("denies %s", async role => {
  await pg.exec(`SET ROLE ${role}`);
  try { await expect(pg.query("SELECT public.read_email_budget_state()")).rejects.toMatchObject({ code:"42501" }); }
  finally { await pg.exec("RESET ROLE"); }
});
