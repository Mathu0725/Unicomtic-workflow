import { randomUUID } from "node:crypto";
import type { DatabaseStore, Registration, Student } from "../data/store";
import { SRI_LANKA_DISTRICTS } from "../constants/sri-lanka-districts";
import { emailValidationMessage } from "../validations/email";
import { phoneRegex } from "../validations/registration";
import { admissionEmailVariables, renderNotification } from "../email/notification-templates";
import { enqueue } from "../jobs/outbox";
import { GOOGLE_FORM_IMPORT_SOURCE } from "./imported-registration";

type Row = { submittedAt: string; name: string; email: string; phone: string; district: string; sourceRow: number };
type Outcome = { imported: number; existing: number; reviewExisting: number; reviewSource: number; reviewInvalid: number; reviewRows: { sourceRows: number[]; reason: string }[] };
const email = (s: string) => s.trim().toLowerCase();
const phone = (s: string) => s.trim().replace(/[\s()-]/g, "").replace(/^(\+94|0094|94)/, "0").replace(/^(7\d{8})$/, "0$1");
const name = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const validEmail = (s: string) => !emailValidationMessage(s);
const validPhone = (s: string) => phoneRegex.test(s);

/** Called inside the repository transaction. Existing or ambiguous identities are never changed. */
export function importGoogleRegistrations(db: DatabaseStore, rows: Row[], campaignId: string): Outcome {
  const campaign = db.campaigns.find(c => c.id === campaignId && c.is_active);
  if (!campaign) throw new Error("The selected intake is unavailable.");
  const result: Outcome = { imported: 0, existing: 0, reviewExisting: 0, reviewSource: 0, reviewInvalid: 0, reviewRows: [] };
  const parents = rows.map((_, i) => i);
  const root = (index: number) => { while (parents[index] !== index) { parents[index] = parents[parents[index]]; index = parents[index]; } return index; };
  for (let i = 0; i < rows.length; i++) for (let j = 0; j < i; j++) {
    if ((validEmail(email(rows[i].email)) && email(rows[i].email) === email(rows[j].email)) || (validPhone(phone(rows[i].phone)) && phone(rows[i].phone) === phone(rows[j].phone))) parents[root(i)] = root(j);
  }
  const groups = new Map<number, Row[]>();
  rows.forEach((row, i) => { const key = root(i), group = groups.get(key) || []; group.push(row); groups.set(key, group); });
  const review = (group: Row[], reason: string) => result.reviewRows.push({ sourceRows: group.map(r => r.sourceRow), reason });
  for (const group of groups.values()) {
    const matches = db.students.filter(s => group.some(r => (validEmail(email(r.email)) && email(r.email) === email(s.email)) || (validPhone(phone(r.phone)) && phone(r.phone) === phone(s.phone))));
    if (matches.length) {
      if (matches.length === 1 && group.every(r => name(r.name) === name(matches[0].full_name))) result.existing++;
      else { result.reviewExisting++; review(group, "Contact matches an existing student with different identity details"); }
      continue;
    }
    const names = new Set(group.map(r => name(r.name))), emails = new Set(group.map(r => email(r.email))), phones = new Set(group.map(r => phone(r.phone))), districts = new Set(group.map(r => r.district.trim().toLowerCase()));
    if (names.size !== 1 || emails.size !== 1 || phones.size !== 1 || districts.size !== 1) { result.reviewSource++; review(group, "Repeated contact has differing source details"); continue; }
    const row = group[0], district = SRI_LANKA_DISTRICTS.find(d => d.name.toLowerCase() === row.district.trim().toLowerCase());
    if (row.name.trim().length < 3 || !validEmail(email(row.email)) || !validPhone(phone(row.phone)) || !district || group.some(r => !Number.isFinite(Date.parse(r.submittedAt)))) { result.reviewInvalid++; review(group, "Invalid or incomplete source details"); continue; }
    const submittedAt = group.map(r => r.submittedAt).sort()[0];
    const student: Student = { id: randomUUID(), full_name: row.name.trim(), name_with_initials: row.name.trim(), email: email(row.email), phone: phone(row.phone), nic: "", nic_last_four: "", gender: "", dob: "", address: "", district: district.name, province: district.province, created_at: submittedAt };
    const registration: Registration = { id: randomUUID(), student_id: student.id, campaign_id: campaign.id, reference_no: `REG-26-${randomUUID().replace(/-/g, "").slice(0, 12).toUpperCase()}`, terms_accepted: false, terms_version: "", terms_accepted_at: "", source: GOOGLE_FORM_IMPORT_SOURCE, status: "registered", created_at: submittedAt };
    db.students.push(student); db.registrations.push(registration);
    const receipt = renderNotification(db, "registration_confirmation", admissionEmailVariables(db, student, registration));
    enqueue(db, "email", `google-import-confirmation:${registration.id}`, { to: student.email, toName: student.full_name, ...receipt, importBatchId: `${GOOGLE_FORM_IMPORT_SOURCE}:${campaign.id}`, candidateContext: { stage: "registration", recordId: registration.id, registrationId: registration.id, studentId: student.id, reference: registration.reference_no } });
    db.auditLogs.push({ id: randomUUID(), action: "GOOGLE_FORM_REGISTRATION_IMPORTED", entity_name: "registrations", entity_id: registration.id, user_email: "admissions-import", changes: { source: GOOGLE_FORM_IMPORT_SOURCE, sourceRows: group.map(r => r.sourceRow) }, created_at: new Date().toISOString() });
    result.imported++;
  }
  return result;
}
