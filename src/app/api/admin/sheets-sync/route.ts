import { NextResponse } from "next/server";
import { getDb } from "@/lib/data/store";
import { route, RequestError } from "@/lib/http";
import { queueSheet } from "@/lib/jobs/outbox";
import { queueProvinceApplication } from "@/lib/google/province-applications";
export const dynamic = "force-dynamic";
export const GET = route(async () => {
    const db = getDb();
    return NextResponse.json({ success: true, syncJobs: db.outbox.filter(j => j.type === "sheet").reverse().map(j => ({ ...j, sync_type: j.payload.sheetName, total_synced: j.status === "sent" ? j.payload.rows.length : 0, triggered_by: "portal", error_message: j.error })), isServiceAccountConfigured: Boolean(db.integrations.google), registrationSheetId: db.integrations.registration_sheet_id, applicationSheetId: db.integrations.application_sheet_id });
}, true);
export const POST = route(async (req) => {
    const { syncType } = await req.json(), db = getDb(), applications = syncType === "applications";
    if (!["registrations", "applications", "province-applications"].includes(syncType)) throw new RequestError("Choose registrations or applications to export.");
    if (syncType === "province-applications") {
        if (!db.integrations.application_sheet_id) throw new RequestError("Configure the applications spreadsheet in Google Integrations first.");
        const counts = { pending: 0, exported: 0, attention: 0, missing: 0 };
        for (const app of db.applications) {
            const student = db.students.find(s => s.id === app.student_id);
            const reg = db.registrations.find(r => r.id === app.registration_id);
            if (!student || !reg) { counts.missing++; continue; }
            const sub = db.formSubmissions.find(s => s.application_id === app.id);
            const job = queueProvinceApplication(db, student, reg, app, sub)!;
            if (job.status === "sent") counts.exported++; else if (["queued", "sending"].includes(job.status)) counts.pending++; else counts.attention++;
        }
        return NextResponse.json({ success: true, ...counts, message: `${counts.pending} queued or pending, ${counts.exported} already exported, ${counts.attention} need repair, ${counts.missing} missing linked records. Check synchronization history for details.` });
    }
    const id = applications ? db.integrations.application_sheet_id : db.integrations.registration_sheet_id;
    if (!id)
        throw new RequestError("Configure the admissions spreadsheet in Google Integrations first.");
    const items = applications ? db.applications : db.registrations;
    const counts = { pending: 0, exported: 0, attention: 0 };
    for (const item of items) {
        const student = db.students.find(s => s.id === item.student_id)!;
        const job = queueSheet(db, id, applications ? "Applications" : "Registrations", { referenceNo: "application_no" in item ? item.application_no : item.reference_no, fullName: student.full_name, email: student.email, phone: student.phone, district: student.district, status: item.status, createdAt: item.created_at });
        if (job.status === "sent") counts.exported++; else if (["queued", "sending"].includes(job.status)) counts.pending++; else counts.attention++;
    }
    return NextResponse.json({ success: true, ...counts, message: `${counts.pending} pending exports, ${counts.exported} previously exported, ${counts.attention} needing repair. See Email Center for provider status.` });
}, true, { conflictRetries: 8 });
