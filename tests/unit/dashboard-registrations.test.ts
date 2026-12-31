import { describe, expect, it } from "vitest";
import { dashboardRegistrations } from "../../src/lib/admissions/dashboard";
import type { Registration, Student } from "../../src/lib/data/store";

const student = (id: string, email: string, nic: string) => ({ id, email, nic }) as Student;
const registration = (id: string, studentId: string, source: string, campaign = "one") =>
  ({ id, student_id: studentId, source, campaign_id: campaign }) as Registration;

describe("dashboard registration counts", () => {
  it("excludes a matching direct application only within the same intake", () => {
    const students = [student("a", "Person@example.com", "2000 12345678"), student("b", " person@example.com ", "200012345678")];
    const registrations = [registration("original", "a", "admissions_portal"), registration("duplicate", "b", "direct_application"), registration("other-intake", "b", "direct_application", "two")];
    expect(dashboardRegistrations(registrations, students).map(r => r.id)).toEqual(["original", "other-intake"]);
    expect(registrations).toHaveLength(3);
  });

  it("keeps unmatched, incomplete and ambiguous identities in the count", () => {
    const students = [student("a", "a@example.com", "123"), student("b", "a@example.com", "123"), student("c", "a@example.com", "123"), student("d", "d@example.com", ""), student("e", "e@example.com", "456")];
    const registrations = [registration("a", "a", "admissions_portal"), registration("b", "b", "admissions_portal"), registration("c", "c", "direct_application"), registration("d", "d", "direct_application"), registration("e", "e", "direct_application")];
    expect(dashboardRegistrations(registrations, students)).toHaveLength(5);
  });
});
