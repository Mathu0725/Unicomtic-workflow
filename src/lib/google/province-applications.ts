import { createHash } from "node:crypto";
import type { Application, DatabaseStore, FormSubmission, Registration, Student } from "../data/store";
import { SRI_LANKA_DISTRICTS } from "../constants/sri-lanka-districts";
import { enqueue } from "../jobs/outbox";
import { submissionSheetRow } from "./submission-row";
import { formSheetTarget } from "./sheet-target";
import { sheetTabKey } from "../workshops/sheet-config";

export function applicationProvince(district: string | undefined) {
  return SRI_LANKA_DISTRICTS.find(d => d.name.toLowerCase() === (district || "").trim().toLowerCase())?.province;
}

export function queueProvinceApplication(db: DatabaseStore, student: Student, reg: Registration, app: Application, sub?: FormSubmission, automatic = false) {
  const form = sub ? db.customForms.find(f => f.id === sub.form_id) : undefined;
  if (sub && !form) return null;
  const target = formSheetTarget(db.integrations, form, "applications");
  if (!target || (automatic && !target.auto_sync)) return null;
  const sheetId = target.sheet_id;
  const province = applicationProvince(student.district);
  const sheetName = `Applications - ${province || "Needs review"}`;
  if (sheetTabKey(sheetName) === sheetTabKey(target.sheet_name)) return null;
  const row = { ...submissionSheetRow(student, reg, app, sub), referenceNo: app.application_no, applicationNo: app.application_no, applicationId: app.id, province: province || "Needs review", olResults: app.ol_results, alResults: app.al_results, emergencyContact: app.emergency_contact, statementOfPurpose: app.statement_of_purpose };
  const key = `province-application:${createHash("sha256").update(JSON.stringify([sheetId, sheetName, row])).digest("hex")}`;
  return enqueue(db, "sheet", key, { sheetId, sheetName, rows: [row], provinceApplication: true, ...(form ? { provinceFormId: form.id } : {}) });
}
