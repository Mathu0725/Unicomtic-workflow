import type { Application, Registration, Student } from "@/lib/data/store";

const DAY = 86_400_000;
const COLOMBO_OFFSET = 330 * 60_000;

// Older open applications created a second registration for an existing person.
// Keep both records intact, but count a uniquely matched original only once.
export function dashboardRegistrations(registrations: Registration[], students: Student[]): Registration[] {
  const studentsById = new Map(students.map(student => [student.id, student]));
  const identity = (registration: Registration) => {
    const student = studentsById.get(registration.student_id);
    const email = (student?.email || "").trim().toLowerCase();
    const nic = (student?.nic || "").replace(/\s/g, "").toUpperCase();
    return registration.campaign_id && email && nic ? JSON.stringify([registration.campaign_id, email, nic]) : undefined;
  };
  const originals = new Map<string, number>();
  for (const registration of registrations) {
    if (registration.source === "direct_application") continue;
    const key = identity(registration);
    if (key) originals.set(key, (originals.get(key) || 0) + 1);
  }
  return registrations.filter(registration => {
    const key = identity(registration);
    return registration.source !== "direct_application" || !key || originals.get(key) !== 1;
  });
}

function dayKey(time: number) {
  return new Date(time + COLOMBO_OFFSET).toISOString().slice(0, 10);
}

export function dashboardActivity(
  registrations: Pick<Registration, "created_at">[],
  applications: Pick<Application, "id" | "student_id" | "application_no" | "created_at" | "status">[],
  students: Pick<Student, "id" | "full_name">[],
  now = Date.now(),
) {
  const today = Math.floor((now + COLOMBO_OFFSET) / DAY) * DAY - COLOMBO_OFFSET;
  const days = Array.from({ length: 7 }, (_, index) => ({
    date: dayKey(today - (6 - index) * DAY), registrations: 0, applications: 0,
  }));
  const byDay = new Map(days.map(day => [day.date, day]));
  for (const [records, key] of [[registrations, "registrations"], [applications, "applications"]] as const) {
    for (const record of records) {
      const timestamp = Date.parse(record.created_at);
      if (!Number.isFinite(timestamp) || timestamp > now) continue;
      const day = byDay.get(dayKey(timestamp));
      if (day) day[key]++;
    }
  }
  const studentNames = new Map(students.map(student => [student.id, student.full_name]));
  const recentApplications = applications
    .filter(application => Number.isFinite(Date.parse(application.created_at)) && Date.parse(application.created_at) <= now)
    .slice().sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)).slice(0, 5)
    .map(application => ({ id: application.id, reference: application.application_no,
      name: studentNames.get(application.student_id) || "Unknown applicant",
      createdAt: application.created_at, status: application.status }));
  return { days, recentApplications };
}
