import { SRI_LANKA_DISTRICTS } from "../constants/sri-lanka-districts";
import { ProviderError, providerFailure } from "../errors/provider-error";
import { sheetTabKey } from "../workshops/sheet-config";
import { googleRequest } from "./oauth";
import { spreadsheetId, type SyncResult } from "./sheets-service";

const base = "https://sheets.googleapis.com/v4/spreadsheets";
const quote = (s: string) => `'${s.replace(/'/g, "''")}'`;
const column = (i: number) => { let result = ""; for (let n = i + 1; n; n = Math.floor((n - 1) / 26)) result = String.fromCharCode(65 + (n - 1) % 26) + result; return result; };

/** Create a live count view without copying or modifying response data. */
export async function syncResponseCounts(sheetId: string, source: string): Promise<SyncResult> {
  try {
    const id = spreadsheetId(sheetId), destination = "Responses - Counts";
    const info = await googleRequest(`${base}/${id}?fields=sheets.properties(sheetId,title)`);
    const tabs = info.sheets || [];
    const original = tabs.find((s: any) => sheetTabKey(s.properties.title) === sheetTabKey(source));
    if (!original || sheetTabKey(source) === sheetTabKey(destination)) throw new ProviderError("FORM_SHEET_CONFLICT", "The response source tab cannot be used for counts.", "blocked");
    const sourceName = original.properties.title as string, sourceRef = quote(sourceName);
    const response = await googleRequest(`${base}/${id}/values/${encodeURIComponent(`${sourceRef}!A1:ZZ1`)}`);
    const headers: string[] = response.values?.[0] || [];
    const districtIndices = headers.map((h, i) => String(h || "").trim().toLowerCase() === "district" ? i : -1).filter(i => i >= 0);
    if (districtIndices.length !== 1) throw new ProviderError("FORM_SHEET_CONFLICT", "The response tab must have exactly one District column.", "blocked");
    const district = column(districtIndices[0]), last = column(headers.length - 1);
    const data = `${sourceRef}!A2:${last}`, districtRange = `${sourceRef}!${district}2:${district}`;
    const selected = `FILTER(${districtRange},BYROW(${data},LAMBDA(r,COUNTA(r)>0)))`;
    const normalized = `ARRAYFORMULA(IF(LEN(TRIM(TO_TEXT(d)))=0,"Needs review",PROPER(TRIM(TO_TEXT(d)))))`;
    const mapping = SRI_LANKA_DISTRICTS.map(d => `"${d.name.toLowerCase()}","${d.province}"`).join(";");
    const districtsFormula = `=IFNA(LET(d,${selected},v,${normalized},QUERY(v,"select Col1, count(Col1) where Col1 is not null group by Col1 label Col1 'District', count(Col1) 'Applications'",0)),{"District","Applications"})`;
    const provincesFormula = `=IFNA(LET(d,${selected},v,${normalized},p,ARRAYFORMULA(IFNA(VLOOKUP(LOWER(v),{${mapping}},2,FALSE),"Needs review")),QUERY(p,"select Col1, count(Col1) where Col1 is not null group by Col1 label Col1 'Province', count(Col1) 'Applications'",0)),{"Province","Applications"})`;
    const marker = `UTICX_RESPONSE_COUNTS:${JSON.stringify(sourceName)}`;
    let dest = tabs.find((s: any) => sheetTabKey(s.properties.title) === sheetTabKey(destination));
    if (dest) {
      const details = await googleRequest(`${base}/${id}?ranges=${encodeURIComponent(`${quote(dest.properties.title)}!A1:E1`)}&fields=sheets.data.rowData.values(note,userEnteredValue)`);
      const cells = details.sheets?.[0]?.data?.[0]?.rowData?.[0]?.values || [];
      if (cells[0]?.note !== marker || cells[4]?.note !== marker || !cells[0]?.userEnteredValue?.formulaValue || !cells[4]?.userEnteredValue?.formulaValue) throw new ProviderError("FORM_SHEET_CONFLICT", "The counts tab already contains data. Choose a separate tab to protect it.", "blocked");
      if (cells[0].userEnteredValue.formulaValue === districtsFormula && cells[4].userEnteredValue.formulaValue === provincesFormula) return { success: true, syncedCount: 1, message: "Response counts are current." };
    } else {
      const added = await googleRequest(`${base}/${id}:batchUpdate`, { method: "POST", body: JSON.stringify({ requests: [{ addSheet: { properties: { title: destination } } }] }) });
      dest = { properties: added.replies?.[0]?.addSheet?.properties };
      if (!Number.isInteger(dest.properties?.sheetId)) throw new ProviderError("GOOGLE_UNAVAILABLE", "Could not confirm the new counts tab.", "temporary");
    }
    const update = (columnIndex: number, formulaValue: string) => ({ updateCells: { start: { sheetId: dest.properties.sheetId, rowIndex: 0, columnIndex }, rows: [{ values: [{ userEnteredValue: { formulaValue }, note: marker }] }], fields: "userEnteredValue,note" } });
    await googleRequest(`${base}/${id}:batchUpdate`, { method: "POST", body: JSON.stringify({ requests: [update(0, districtsFormula), update(4, provincesFormula)] }) });
    return { success: true, syncedCount: 1, message: "Response counts created." };
  } catch (error) {
    const failure = providerFailure(error);
    return { success: false, syncedCount: 0, message: failure.message, error: failure.message, retryAfterMs: failure.retryAfterMs, errorCode: failure.code, failureKind: failure.kind, action: failure.action };
  }
}
