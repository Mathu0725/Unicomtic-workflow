import { SRI_LANKA_DISTRICTS } from "../constants/sri-lanka-districts";
import { ProviderError, providerFailure } from "../errors/provider-error";
import { sheetTabKey } from "../workshops/sheet-config";
import { googleRequest } from "./oauth";
import { spreadsheetId, type SyncResult } from "./sheets-service";

const base = "https://sheets.googleapis.com/v4/spreadsheets";
const quote = (s: string) => `'${s.replace(/'/g, "''")}'`;
const column = (i: number) => { let s = ""; for (let n = i + 1; n; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + (n - 1) % 26) + s; return s; };

// Formula views always display the actual cells from the source tab, including
// staff edits, without copying internal fields or overwriting the source.
export async function syncProvinceView(sheetId: string, source: string, destination: string, province: string): Promise<SyncResult> {
  try {
    const districts = SRI_LANKA_DISTRICTS.filter(d => province === "Needs review" || d.province === province).map(d => d.name.toLowerCase());
    if (!districts.length) throw new ProviderError("PROVINCE_INVALID", "Province is not recognized.", "blocked");
    const id = spreadsheetId(sheetId);
    const info = await googleRequest(`${base}/${id}?fields=sheets.properties(sheetId,title)`);
    const tabs = info.sheets || [];
    const original = tabs.find((s: any) => sheetTabKey(s.properties.title) === sheetTabKey(source));
    if (!original || sheetTabKey(source) === sheetTabKey(destination)) throw new ProviderError("FORM_SHEET_CONFLICT", "The response source tab cannot be found or matches the destination.", "blocked");
    const actualSource = original.properties.title as string;
    const headerResult = await googleRequest(`${base}/${id}/values/${encodeURIComponent(`${quote(actualSource)}!A1:ZZ1`)}`);
    const headers: string[] = headerResult.values?.[0] || [];
    const matching = headers.map((h, i) => String(h || "").trim().toLowerCase() === "district" ? i : -1).filter(i => i >= 0);
    if (matching.length !== 1 || !headers.length) throw new ProviderError("FORM_SHEET_CONFLICT", "The response tab must have exactly one District column.", "blocked");
    const district = column(matching[0]);
    const last = column(headers.length - 1);
    const sourceRef = quote(actualSource);
    const expression = `REGEXMATCH(LOWER(TRIM(TO_TEXT(${sourceRef}!${district}2:${district}))),"^(${districts.join("|")})$")`;
    const condition = province === "Needs review" ? `NOT(${expression})` : expression;
    const data = `${sourceRef}!A2:${last}`;
    const formula = `=IFNA({${sourceRef}!A1:${last}1;FILTER(IF(ISBLANK(${data}),"",${data}),${condition},BYROW(${data},LAMBDA(r,COUNTA(r)>0)))},${sourceRef}!A1:${last}1)`;
    const marker = `UTICX_PROVINCE_VIEW:${JSON.stringify([actualSource, province])}`;
    let dest = tabs.find((s: any) => sheetTabKey(s.properties.title) === sheetTabKey(destination));
    if (dest) {
      const details = await googleRequest(`${base}/${id}?ranges=${encodeURIComponent(`${quote(dest.properties.title)}!A1`)}&fields=sheets.data.rowData.values(note,userEnteredValue)`);
      const first = details.sheets?.[0]?.data?.[0]?.rowData?.[0]?.values?.[0];
      if (first?.note !== marker || !first?.userEnteredValue?.formulaValue) throw new ProviderError("FORM_SHEET_CONFLICT", "The destination already contains data. Choose another tab to protect it.", "blocked");
      if (first.userEnteredValue.formulaValue === formula) return { success: true, syncedCount: 1, message: "Province view is current." };
    } else {
      const added = await googleRequest(`${base}/${id}:batchUpdate`, { method: "POST", body: JSON.stringify({ requests: [{ addSheet: { properties: { title: destination } } }] }) });
      dest = { properties: added.replies?.[0]?.addSheet?.properties };
      if (!Number.isInteger(dest.properties?.sheetId)) throw new ProviderError("GOOGLE_UNAVAILABLE", "Could not confirm the new province tab.", "temporary");
    }
    await googleRequest(`${base}/${id}:batchUpdate`, { method: "POST", body: JSON.stringify({ requests: [{ updateCells: { start: { sheetId: dest.properties.sheetId, rowIndex: 0, columnIndex: 0 }, rows: [{ values: [{ userEnteredValue: { formulaValue: formula }, note: marker }] }], fields: "userEnteredValue,note" } }] }) });
    return { success: true, syncedCount: 1, message: "Province view created." };
  } catch (error) {
    const failure = providerFailure(error);
    return { success: false, syncedCount: 0, message: failure.message, error: failure.message, retryAfterMs: failure.retryAfterMs, errorCode: failure.code, failureKind: failure.kind, action: failure.action };
  }
}
