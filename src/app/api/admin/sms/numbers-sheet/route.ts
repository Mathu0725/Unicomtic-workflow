import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { route, RequestError } from "@/lib/http";
import { transaction, readDatabase } from "@/lib/data/repository";
import { databaseContext, type DatabaseStore } from "@/lib/data/store";
import { getSession } from "@/lib/security/session";
import { googleRequest } from "@/lib/google/oauth";
import { spreadsheetId } from "@/lib/google/sheets-service";
import { normalizeSmsPhone } from "@/lib/sms/phone";
import { smsState } from "@/lib/sms/core";

export const dynamic = "force-dynamic";
const base = "https://sheets.googleapis.com/v4/spreadsheets";
const tab = "SMS Numbers", header = "Phone number";
const range = encodeURIComponent("'SMS Numbers'!A:A");
const retry = { maxConflictRetries: 12 };
const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("create") }).strict(),
  z.object({ action: z.literal("save"), numbers: z.array(z.string().max(32)).min(1).max(2001) }).strict(),
  z.object({ action: z.literal("recover"), sheetId: z.string().trim().min(1).max(500) }).strict(),
  z.object({ action: z.literal("reset_creation") }).strict(),
]);

// This lease serializes this app's writers across local processes and Supabase
// instances; Google calls are never made inside a retried database transaction.
async function acquire(action: "create" | "save" | "recover" | "reset_creation") {
  const token = randomUUID();
  return transaction(db => {
    const state = smsState(db), sheet = state.numbersSheet ||= {};
    if (sheet.lock && sheet.lock.expiresAt > Date.now()) throw new RequestError("A sheet operation is already running or awaiting confirmation. Wait two minutes and try again.", 409);
    if (!db.integrations.google) throw new RequestError("Connect Google in Google Integrations first.", 409);
    if (action === "create" && (sheet.id || sheet.creationPending)) throw new RequestError("A numbers sheet already exists or its creation needs review.", 409);
    if (action === "save" && (!sheet.id || sheet.creationPending)) throw new RequestError("Create or resolve the numbers sheet first.", 409);
    if ((action === "recover" || action === "reset_creation") && (!sheet.creationPending || sheet.id)) throw new RequestError("There is no unconfirmed sheet creation to resolve.", 409);
    sheet.lock = { token, expiresAt: Date.now() + 120000 };
    if (action === "create") sheet.creationPending = true;
    return { token, id: sheet.id || "" };
  }, retry);
}
async function finish(token: string, change?: (sheet: NonNullable<ReturnType<typeof smsState>["numbersSheet"]>, db: DatabaseStore) => void) {
  await transaction(db => {
    const sheet = smsState(db).numbersSheet;
    if (!sheet?.lock || sheet.lock.token !== token) throw new RequestError("The sheet operation timed out. Check the sheet before retrying.", 409);
    change?.(sheet, db);
    delete sheet.lock;
  }, retry);
}
async function checkLease(token: string, id: string) {
  const sheet = smsState(await readDatabase()).numbersSheet;
  if (sheet?.id !== id || sheet.lock?.token !== token || sheet.lock.expiresAt < Date.now() + 30000) throw new RequestError("The sheet operation took too long. Please retry after checking the sheet.", 409);
}
async function google(url: string, init?: RequestInit) {
  const db = await readDatabase();
  return databaseContext.run(db, () => googleRequest(url, init));
}
function readNumbers(values: unknown) {
  if (!Array.isArray(values)) throw new RequestError("Could not verify the numbers sheet. No numbers were added.", 409);
  if (values.length > 100000) throw new RequestError("The numbers sheet is too large to check safely. Contact the administrator.", 409);
  const rows = values as unknown[][];
  if (rows.length && rows[0]?.[0] !== header) throw new RequestError('The SMS Numbers tab must have "Phone number" in cell A1. No numbers were added.', 409);
  const seen = new Set<string>();
  for (const row of rows.slice(1)) {
    const value = String(row?.[0] ?? "").trim();
    const normalized = normalizeSmsPhone(/^7\d{8}$/.test(value) ? `0${value}` : value);
    if (normalized) seen.add(normalized);
  }
  return { seen, empty: rows.length === 0 };
}
export const POST = route(async req => {
  const input = schema.parse(await req.json());
  const user = getSession(req)!;
  if (input.action !== "save" && user.role !== "super_admin") throw new RequestError("Only a super admin can create or recover the numbers sheet.", 403);
  if (input.action === "save") {
    // Only already-normalized, valid numbers can leave the server for Google.
    if (input.numbers.some(value => normalizeSmsPhone(value) !== value)) throw new RequestError("The upload contains invalid phone numbers. Preview it again.");
  }
  const { token, id } = await acquire(input.action);
  let uncertain = false;
  try {
    const audit = (db: DatabaseStore, action: string, changes: Record<string, unknown> = {}) => db.auditLogs.push({ id: randomUUID(), user_email: user.email, action, entity_name: "sms", entity_id: "numbers-sheet", changes, created_at: new Date().toISOString() });
    if (input.action === "reset_creation") {
      await finish(token, (sheet, db) => { delete sheet.creationPending; audit(db, "SMS_NUMBERS_SHEET_CREATE_RESET"); });
      return NextResponse.json({ success: true, message: "Creation reset. You can create a new sheet after checking Google Drive." });
    }
    if (input.action === "create") {
      uncertain = true;
      const created = await google(base, { method: "POST", body: JSON.stringify({ properties: { title: "SMS Center Valid Numbers" }, sheets: [{ properties: { title: tab } }] }) });
      const newId = spreadsheetId(String(created.spreadsheetId || ""));
      await finish(token, (sheet, db) => { sheet.id = newId; delete sheet.creationPending; audit(db, "SMS_NUMBERS_SHEET_CONNECTED"); });
      uncertain = false;
      return NextResponse.json({ success: true, message: "Numbers sheet created. Preview a file and choose Save to add numbers.", id: newId });
    }
    if (input.action === "recover") {
      const newId = spreadsheetId(input.sheetId);
      const meta = await google(`${base}/${newId}?fields=spreadsheetId,sheets.properties.title`);
      if (meta.spreadsheetId !== newId || !Array.isArray(meta.sheets) || !meta.sheets.some((s: any) => s.properties?.title === tab)) throw new RequestError('The sheet must contain the "SMS Numbers" tab.', 409);
      const existing = await google(`${base}/${newId}/values/${range}`);
      readNumbers(existing.values || []);
      await finish(token, (sheet, db) => { sheet.id = newId; delete sheet.creationPending; audit(db, "SMS_NUMBERS_SHEET_CONNECTED"); });
      return NextResponse.json({ success: true, message: "Numbers sheet connected. Preview a file and choose Save to add numbers.", id: newId });
    }
    const requested = [...new Set(input.numbers)];
    const existing = await google(`${base}/${id}/values/${range}`);
    const { seen, empty } = readNumbers(existing.values || []);
    const added = requested.filter(number => !seen.has(number));
    if (added.length) {
      await checkLease(token, id);
      uncertain = true;
      const result = await google(`${base}/${id}/values/${range}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, { method: "POST", body: JSON.stringify({ majorDimension: "ROWS", values: [...(empty ? [[header]] : []), ...added.map(number => [number])] }) });
      if (result.updates?.updatedRows !== added.length + (empty ? 1 : 0)) throw new Error("Google did not confirm the complete append.");
    }
    await finish(token, (_sheet, db) => audit(db, "SMS_NUMBERS_SHEET_SAVED", { added: added.length, alreadyPresent: requested.length - added.length }));
    uncertain = false;
    return NextResponse.json({ success: true, added: added.length, alreadyPresent: requested.length - added.length, message: `${added.length} number(s) added; ${requested.length - added.length} already in the sheet.` });
  } catch (error) {
    // A failed network write can have succeeded. Retain the lease and, for
    // creation, the recovery flag; never automatically repeat a write.
    if (!uncertain) await finish(token).catch(() => {});
    if (uncertain && input.action === "create") throw new RequestError("Sheet creation was not confirmed. Check Google Drive; recover the created sheet or reset after checking. Wait two minutes before resolving.", 503, { code: "SHEET_CREATE_UNCONFIRMED" });
    if (uncertain && input.action === "save") throw new RequestError("Save was not confirmed. Check the sheet, wait two minutes, then retry the same preview; existing numbers will be skipped.", 503, { code: "SHEET_SAVE_UNCONFIRMED" });
    throw error;
  }
}, true, { database: false, bodyLimit: 128 * 1024 });
