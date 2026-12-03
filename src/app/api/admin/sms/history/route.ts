import { NextResponse } from "next/server";
import { z } from "zod";
import { route } from "@/lib/http";
import { getDb } from "@/lib/data/store";
import { smsState } from "@/lib/sms/core";

export const dynamic = "force-dynamic";
const querySchema = z.object({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  status: z.enum(["", "queued", "sending", "accepted", "failed", "uncertain", "skipped", "cancelled", "expired"]).default(""),
  kind: z.enum(["", "application_pending", "workshop_unbooked", "workshop_booked", "attendance_pending", "workshop_missed", "workshop_tomorrow", "direct"]).default(""),
  search: z.string().trim().max(100).default(""),
  campaign: z.string().max(200).default(""),
  studentId: z.string().max(200).default(""),
  from: z.string().regex(/^$|^\d{4}-\d{2}-\d{2}$/).default(""),
  to: z.string().regex(/^$|^\d{4}-\d{2}-\d{2}$/).default(""),
  export: z.enum(["", "csv"]).default(""),
});
const csvCell = (value: unknown) => {
  let text = String(value ?? "");
  if (/^[\s]*[=+@-]/.test(text) || /^[\t\r\n]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
};

export const GET = route(async req => {
  const input = querySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
  const db = getDb(), search = input.search.toLowerCase();
  const bookings = new Map(db.workshopBookings.map(b => [b.id, b]));
  const registrations = new Map(db.registrations.map(r => [r.id, r]));
  const students = new Map(db.students.map(s => [s.id, s]));
  const jobs = [...smsState(db).jobs].reverse().flatMap(job => {
    // Older jobs can be resolved by their stored registration or booking ID.
    const sourceId = job.candidateId.slice(job.candidateId.indexOf(":") + 1);
    const booking = !job.studentId && (job.kind === "workshop_booked" || job.kind === "workshop_missed" || job.kind === "workshop_tomorrow" || job.kind === "attendance_pending") ? bookings.get(sourceId) : undefined;
    const registration = !job.studentId && !booking && job.kind !== "direct" ? registrations.get(sourceId) : undefined;
    const studentId = job.studentId || booking?.student_id || registration?.student_id;
    const student = studentId ? students.get(studentId) : undefined;
    const localDay = new Date(Date.parse(job.createdAt) + 19800000).toISOString().slice(0, 10);
    if (input.status && job.status !== input.status || input.kind && job.kind !== input.kind || input.campaign && job.campaignId !== input.campaign || input.studentId && studentId !== input.studentId || input.from && localDay < input.from || input.to && localDay > input.to || search && !`${student?.full_name || ""} ${job.phone} ${job.campaignId}`.toLowerCase().includes(search)) return [];
    return [{ id: job.id, campaignId: job.campaignId, studentId: studentId || null, name: student?.full_name || (job.isTest ? "Test SMS" : job.kind === "direct" ? "Direct number" : "Student unavailable"), phone: `••••${job.phone.slice(-4)}`, kind: job.kind, createdAt: job.createdAt, status: job.status, segments: job.segments, error: job.error || "", providerId: job.providerId || "", isTest: !!job.isTest }];
  });
  if (input.export === "csv") {
    const rows = [["Created (UTC)", "Student", "Phone (masked)", "Type", "Status", "Units", "Campaign", "Details"], ...jobs.slice(0, 5000).map(j => [j.createdAt, j.name, j.phone, j.kind, j.status, j.segments, j.campaignId, j.error || j.providerId])];
    return new Response(rows.map(row => row.map(csvCell).join(",")).join("\r\n"), { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": "attachment; filename=\"sms-history.csv\"", "Cache-Control": "no-store", "X-Export-Truncated": String(jobs.length > 5000) } });
  }
  const pageSize = 50;
  return NextResponse.json({ success: true, total: jobs.length, page: input.page, pageSize, rows: jobs.slice((input.page - 1) * pageSize, input.page * pageSize) }, { headers: { "Cache-Control": "no-store" } });
}, true);
