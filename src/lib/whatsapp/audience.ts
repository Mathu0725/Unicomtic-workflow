import type { DatabaseStore } from "../data/store";
import { normalizeSmsPhone } from "../sms/phone";
import { whatsAppState } from "./consent";
import type { WhatsAppConsentScope } from "./types";

export type AudienceFilters = { scope: WhatsAppConsentScope; intake: string; district: string; registrationStatus: string; applicationStatus: string; workshop: string; bookingStatus: string; attendance: string };

/** Read-only campaign preview. Eligibility must be checked again when a send exists. */
export function matchingAudience(db: DatabaseStore, filters: AudienceFilters) {
  const state = whatsAppState(db), students = new Map(db.students.map(student => [student.id, student]));
  const contactsByPhone = new Map<string, (typeof state.contacts)[number]>();
  const latestByPhone = new Map<string, (typeof state.consentEvents)[number]>();
  const latestByBsuid = new Map<string, (typeof state.consentEvents)[number]>();
  for (const contact of state.contacts) if (contact.phone && !contactsByPhone.has(contact.phone)) contactsByPhone.set(contact.phone, contact);
  for (const event of state.consentEvents) {
    if (event.scope !== filters.scope || event.action === "requested") continue;
    if (event.phone) latestByPhone.set(event.phone, event);
    if (event.bsuid) latestByBsuid.set(event.bsuid, event);
  }
  const appsByStudent = new Map<string, typeof db.applications>();
  const bookingsByStudent = new Map<string, typeof db.workshopBookings>();
  const attendanceByStudent = new Map<string, typeof db.attendance>();
  const workshopsByIntake = new Map<string, Set<string>>();
  for (const app of db.applications) { const items = appsByStudent.get(app.student_id) || []; items.push(app); appsByStudent.set(app.student_id, items); }
  for (const booking of db.workshopBookings) { const items = bookingsByStudent.get(booking.student_id) || []; items.push(booking); bookingsByStudent.set(booking.student_id, items); }
  for (const attendance of db.attendance) { const items = attendanceByStudent.get(attendance.student_id) || []; items.push(attendance); attendanceByStudent.set(attendance.student_id, items); }
  for (const workshop of db.workshops) { const ids = workshopsByIntake.get(workshop.campaign_id) || new Set<string>(); ids.add(workshop.id); workshopsByIntake.set(workshop.campaign_id, ids); }
  const owners = new Map<string, Set<string>>();
  for (const student of db.students) {
    const phone = normalizeSmsPhone(student.whatsapp || "");
    if (phone) { const ids = owners.get(phone) || new Set<string>(); ids.add(student.id); owners.set(phone, ids); }
  }
  const seen = new Set<string>();
  const rows = [...db.registrations].sort((a, b) => b.created_at.localeCompare(a.created_at) || a.id.localeCompare(b.id)).flatMap(registration => {
    const student = students.get(registration.student_id);
    if (!student || (filters.intake && registration.campaign_id !== filters.intake) || (filters.district && student.district !== filters.district) || (filters.registrationStatus && registration.status !== filters.registrationStatus)) return [];
    const apps = (appsByStudent.get(student.id) || []).filter(a => a.campaign_id === registration.campaign_id);
    if (filters.applicationStatus && (filters.applicationStatus === "none" ? apps.length > 0 : !apps.some(a => a.status === filters.applicationStatus))) return [];
    const intakeWorkshops = workshopsByIntake.get(registration.campaign_id) || new Set<string>();
    if (filters.workshop && !intakeWorkshops.has(filters.workshop)) return [];
    const relevant = (id: string) => intakeWorkshops.has(id) && (!filters.workshop || id === filters.workshop);
    const booked = (bookingsByStudent.get(student.id) || []).some(b => relevant(b.workshop_id) && b.status === "confirmed");
    if ((filters.bookingStatus === "booked" && !booked) || (filters.bookingStatus === "unbooked" && booked)) return [];
    if (filters.attendance && !(attendanceByStudent.get(student.id) || []).some(a => relevant(a.workshop_id) && a.status === filters.attendance)) return [];
    // The same student may have multiple registrations; show them once after filtering.
    if (seen.has(student.id)) return [];
    seen.add(student.id);
    const phone = normalizeSmsPhone(student.whatsapp || "");
    const contact = contactsByPhone.get(phone);
    const latest = latestByPhone.get(phone);
    const identityBlock = contact?.bsuid ? latestByBsuid.get(contact.bsuid) : undefined;
    let reason = "";
    if (registration.status === "cancelled") reason = "Registration is cancelled";
    else if (!phone) reason = "Missing or invalid WhatsApp number";
    else if ((owners.get(phone)?.size || 0) > 1) reason = "Number is shared by multiple student records";
    else if (latest?.studentId !== student.id || latest.action !== "confirmed" || identityBlock?.action === "revoked") reason = "Consent not confirmed for this student";
    return [{ id: student.id, name: student.full_name, phone: phone ? `+${phone}` : "", reference: registration.reference_no, district: student.district, intake: registration.campaign_id, eligible: !reason, reason }];
  });
  return { rows, options: { intakes: db.campaigns.map(c => ({ id: c.id, title: c.title })), districts: [...new Set(db.students.map(s => s.district).filter(Boolean))].sort(), workshops: db.workshops.map(w => ({ id: w.id, title: w.title })) } };
}

export function previewAudience(db: DatabaseStore, filters: AudienceFilters, requestedPage = 1) {
  const { rows, options } = matchingAudience(db, filters);
  const pageSize = 25, pageCount = Math.max(1, Math.ceil(rows.length / pageSize));
  const page = Math.min(pageCount, Math.max(1, Number.isSafeInteger(requestedPage) ? requestedPage : 1));
  return { total: rows.length, eligible: rows.filter(row => row.eligible).length, excluded: rows.filter(row => !row.eligible).length, page, pageSize, pageCount, rows: rows.slice((page - 1) * pageSize, page * pageSize),
    options };
}
