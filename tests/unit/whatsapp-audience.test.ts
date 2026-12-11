import { describe, expect, it } from "vitest";
import { DatabaseStore } from "../../src/lib/data/store";
import { previewAudience, type AudienceFilters } from "../../src/lib/whatsapp/audience";
import { whatsAppState } from "../../src/lib/whatsapp/consent";

const base: AudienceFilters = { scope: "updates", intake: "", district: "", registrationStatus: "", applicationStatus: "", workshop: "", bookingStatus: "", attendance: "" };
function fixture() {
  const db = new DatabaseStore();
  db.students = [
    { id: "a", full_name: "A", whatsapp: "0771234567", district: "Jaffna" },
    { id: "b", full_name: "B", whatsapp: "0779999999", district: "Colombo" },
  ] as typeof db.students;
  db.registrations = [
    { id: "ra", student_id: "a", campaign_id: "intake-a", reference_no: "A1", status: "registered", created_at: "2026-01-01" },
    { id: "rb", student_id: "b", campaign_id: "intake-a", reference_no: "B1", status: "registered", created_at: "2026-01-01" },
  ] as typeof db.registrations;
  db.applications = []; db.workshops = []; db.workshopBookings = []; db.attendance = [];
  whatsAppState(db).consentEvents.push({ id: "consent", phone: "94771234567", studentId: "a", scope: "updates", action: "confirmed", at: "2026-01-01", source: "test" });
  return db;
}

describe("WhatsApp audience preview", () => {
  it("filters by intake and district and does not turn updates consent into marketing consent", () => {
    const db = fixture();
    expect(previewAudience(db, { ...base, intake: "intake-a", district: "Jaffna" })).toMatchObject({ total: 1, eligible: 1, excluded: 0 });
    expect(previewAudience(db, { ...base, scope: "marketing" })).toMatchObject({ total: 2, eligible: 0, excluded: 2 });
  });
  it("excludes shared numbers, missing consent, revocations, and cancelled registrations", () => {
    const db = fixture();
    db.students[1].whatsapp = "0771234567";
    expect(previewAudience(db, base).rows.every(r => !r.eligible && r.reason.includes("shared"))).toBe(true);
    db.students[1].whatsapp = "";
    whatsAppState(db).consentEvents.push({ id: "stop", phone: "94771234567", scope: "updates", action: "revoked", at: "2026-01-02", source: "test" });
    expect(previewAudience(db, base).eligible).toBe(0);
    db.registrations[0].status = "cancelled";
    expect(previewAudience(db, base).rows.find(r => r.id === "a")?.reason).toBe("Registration is cancelled");
  });
  it("does not allow one student's consent to authorize another student", () => {
    const db = fixture();
    whatsAppState(db).consentEvents[0].studentId = "different-student";
    expect(previewAudience(db, base).eligible).toBe(0);
  });
  it("honours a newer opt-out by WhatsApp identity even if the phone was previously confirmed", () => {
    const db = fixture();
    whatsAppState(db).contacts.push({ id: "contact", phone: "94771234567", bsuid: "LK.abc" });
    whatsAppState(db).consentEvents.push({ id: "stop-id", phone: "", bsuid: "LK.abc", scope: "updates", action: "revoked", at: "2026-01-02", source: "test" });
    expect(previewAudience(db, base).rows.find(row => row.id === "a")?.eligible).toBe(false);
  });
  it("matches workshop and attendance within the selected intake", () => {
    const db = fixture();
    db.workshops = [{ id: "other-workshop", campaign_id: "other-intake", title: "Workshop" }] as typeof db.workshops;
    db.workshopBookings = [{ id: "booking", student_id: "a", workshop_id: "other-workshop", status: "confirmed" }] as typeof db.workshopBookings;
    db.attendance = [{ id: "attendance", student_id: "a", workshop_id: "other-workshop", status: "attended" }] as typeof db.attendance;
    expect(previewAudience(db, { ...base, intake: "intake-a", workshop: "other-workshop" }).total).toBe(0);
    expect(previewAudience(db, { ...base, intake: "intake-a", attendance: "attended" }).total).toBe(0);
  });
  it("can select students who booked or did not book a particular workshop", () => {
    const db = fixture();
    db.workshops = [{ id: "workshop", campaign_id: "intake-a", title: "Workshop" }] as typeof db.workshops;
    db.workshopBookings = [{ id: "booking", student_id: "a", workshop_id: "workshop", status: "confirmed" }] as typeof db.workshopBookings;
    expect(previewAudience(db, { ...base, workshop: "workshop", bookingStatus: "booked" }).rows.map(r => r.id)).toEqual(["a"]);
    expect(previewAudience(db, { ...base, workshop: "workshop", bookingStatus: "unbooked" }).rows.map(r => r.id)).toEqual(["b"]);
  });
  it("pages through all matches, including records beyond the old 500-row limit", () => {
    const db = fixture();
    db.students = Array.from({ length: 526 }, (_, i) => ({ id: `s${i}`, full_name: `Student ${i}`, whatsapp: "", district: i < 10 ? "Jaffna" : "Colombo" })) as typeof db.students;
    db.registrations = db.students.map((student, i) => ({ id: `r${i}`, student_id: student.id, campaign_id: "intake-a", reference_no: `R${i}`, status: "registered", created_at: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString() })) as typeof db.registrations;
    const first = previewAudience(db, base);
    const later = previewAudience(db, base, 21);
    const last = previewAudience(db, base, 999);
    expect(first).toMatchObject({ total: 526, eligible: 0, excluded: 526, page: 1, pageSize: 25, pageCount: 22 });
    expect(first.rows).toHaveLength(25);
    expect(first.rows[0].id).toBe("s525");
    expect(later.rows[0].id).toBe("s25");
    expect(last).toMatchObject({ page: 22, pageCount: 22 });
    expect(last.rows.map(row => row.id)).toEqual(["s0"]);
    expect(previewAudience(db, { ...base, district: "Jaffna" }, 22)).toMatchObject({ total: 10, page: 1, pageCount: 1 });
  });
});
