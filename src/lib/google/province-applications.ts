import { createHash } from "node:crypto";
import type { Application, DatabaseStore, FormSubmission, Registration, Student } from "../data/store";
import { SRI_LANKA_DISTRICTS } from "../constants/sri-lanka-districts";
import { enqueue } from "../jobs/outbox";
import { formSheetTarget } from "./sheet-target";
import { sheetTabKey } from "../workshops/sheet-config";

export function applicationProvince(district: string | undefined) {
  return SRI_LANKA_DISTRICTS.find(d => d.name.toLowerCase() === (district || "").trim().toLowerCase())?.province;
}

export function queueProvinceApplication(db: DatabaseStore, student: Student, reg: Registration, app: Application, sub?: FormSubmission, automatic = false) {
  const form = sub ? db.customForms.find(f => f.id === sub.form_id) : undefined;
  // A response tab is required: do not invent answers from admissions records.
  if (!sub || !form) return null;
  const target = formSheetTarget(db.integrations, form, "applications");
  if (!target || (automatic && !target.auto_sync)) return null;
  const sheetId = target.sheet_id;
  const province = applicationProvince(student.district);
  const sheetName = `Responses - ${province || "Needs review"}`;
  if (sheetTabKey(sheetName) === sheetTabKey(target.sheet_name)) return null;
  const row = { referenceNo: app.application_no, applicationId: app.id };
  const key = `province-response-v2:${createHash("sha256").update(JSON.stringify([sheetId, sheetName, target.sheet_name, sub.id, sub.data])).digest("hex")}`;
  return enqueue(db, "sheet", key, { sheetId, sheetName, rows: [row], provinceApplication: true, provinceFormId: form.id, provinceSourceTab: target.sheet_name, province: province || "Needs review", provinceView: true });
}
