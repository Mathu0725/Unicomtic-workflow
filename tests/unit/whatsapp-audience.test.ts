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
});
