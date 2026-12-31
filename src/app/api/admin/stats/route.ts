import { NextResponse } from "next/server";
import { route } from "@/lib/http";
import { getDb } from "@/lib/data/store";
import { SRI_LANKA_DISTRICTS } from "@/lib/constants/sri-lanka-districts";
import { dashboardActivity, dashboardRegistrations } from "@/lib/admissions/dashboard";
import { applicationProvince } from "@/lib/google/province-applications";
export const dynamic = "force-dynamic";
export const GET = route(async () => {
    const db = getDb(), today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Colombo" });
    const registrations = dashboardRegistrations(db.registrations, db.students);
    return NextResponse.json({ success: true, unknownApplicationDistricts: db.applications.filter(a => !applicationProvince(db.students.find(s => s.id === a.student_id)?.district)).length, activity: dashboardActivity(registrations, db.applications, db.students), stats: { registrations: registrations.length, applications: db.applications.length, todayApplications: db.applications.filter(a => new Date(a.created_at).toLocaleDateString("en-CA", { timeZone: "Asia/Colombo" }) === today).length, attended: db.attendance.filter(a => ["attended", "late"].includes(a.status)).length, selected: db.selectionDecisions.filter(d => d.final_status === "selected").length, interviews: db.interviewCandidates.length, examsPassed: db.examResults.filter(r => r.is_passed).length, emailsSent: db.outbox.filter(j => j.type === "email" && j.status === "sent").length, jobsPending: db.outbox.filter(j => ["queued", "sending"].includes(j.status)).length, jobsFailed: db.outbox.filter(j => ["failed", "uncertain", "blocked"].includes(j.status)).length }, forms: db.customForms.map(f => ({ id: f.id, title: f.title, type: f.type, submissions: db.formSubmissions.filter(s => s.form_id === f.id).length })), workshops: db.workshops.map(w => ({ ...w, bookings: db.workshopBookings.filter(b => b.workshop_id === w.id && b.status === "confirmed").length })), districts: SRI_LANKA_DISTRICTS.map(d => {
            const students = new Set(db.students.filter(s => s.district?.trim().toLowerCase() === d.name.toLowerCase()).map(s => s.id));
            return { district: d.name, province: d.province,
                registrations: registrations.filter(r => students.has(r.student_id)).length,
                applications: db.applications.filter(a => students.has(a.student_id)).length,
                attendance: db.attendance.filter(a => students.has(a.student_id) && ["attended", "late"].includes(a.status)).length,
                passed: db.examResults.filter(r => students.has(r.student_id) && r.is_passed).length };
        }) });
}, true, { projection: "dashboard", readFields: ["registrations", "applications", "students", "attendance", "selectionDecisions", "interviewCandidates", "examResults", "outbox", "customForms", "formSubmissions", "workshops", "workshopBookings"] });
