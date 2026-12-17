import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { transaction, readDatabase } from "../../src/lib/data/repository";
import { signSession, SESSION_COOKIE } from "../../src/lib/security/session";
import { GET } from "../../src/app/api/admin/email/candidates/route";
import type { OutboxJob } from "../../src/lib/data/types";

let directory: string;
const job = (id: string, record: number, status: OutboxJob["status"], patch: Partial<OutboxJob> = {}): OutboxJob => ({
  id, key: `manual:${id}`, type: "email", status, attempts: 1,
  created_at: "2026-12-15T10:00:00Z",
  payload: { templateId: "application_invitation", to: `student${record}@example.com`, candidateMessage: { recordId: `reg-${record}` } },
  ...patch,
});
const request = (query = "", authenticated = true) => new NextRequest(`http://localhost/api/admin/email/candidates?${query}`, {
  headers: authenticated ? { cookie: `${SESSION_COOKIE}=${signSession({ email: "admin@example.com", name: "Admin", role: "admin" })}` } : {},
});
const query = "emailTemplate=application_invitation&emailFrom=2026-12-16&emailTo=2026-12-16";
const list = async (params = query) => {
  const response = await GET(request(params), undefined);
  expect(response.status).toBe(200);
  return response.json();
};

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), "tic-delivery-filters-"));
  vi.stubEnv("DATA_DIR", directory);
  vi.stubEnv("SEED_DEMO_DATA", "false");
  vi.stubEnv("APP_SECRET", "candidate-delivery-secret-at-least-32-characters");
  await transaction(db => {
    db.students = Array.from({ length: 8 }, (_, index) => ({ id: `student-${index + 1}`, full_name: `Student ${index + 1}`, email: `student${index + 1}@example.com`, district: "Jaffna" } as any));
    db.registrations = db.students.map((student, index) => ({ id: `reg-${index + 1}`, student_id: student.id, reference_no: `REG-${index + 1}`, status: "registered", campaign_id: "intake-1", created_at: `2026-12-10T0${index}:00:00Z` } as any));
    db.applications = [{ id: "app-1", registration_id: "reg-1", student_id: "student-1", application_no: "APP-1", status: "submitted", created_at: "2026-12-15T10:00:00Z" } as any];
    db.outbox = [
      // 00:00 and 23:59:59 on Dec 16 in Colombo, despite UTC dates.
      job("midnight", 1, "sent", { completed_at: "2026-12-15T18:30:00Z" }),
      job("end-of-day", 2, "sent", { completed_at: "2026-12-16T18:29:59Z" }),
      job("next-day", 3, "sent", { completed_at: "2026-12-16T18:30:00Z" }),
      job("queued", 4, "queued"),
      job("failed", 5, "failed"),
      job("other-template", 6, "sent", { completed_at: "2026-12-16T05:00:00Z", payload: { templateId: "registration_confirmation", to: "student6@example.com", candidateContext: { recordId: "reg-6" } } }),
      job("test-inbox", 7, "sent", { completed_at: "2026-12-16T05:00:00Z", payload: { templateId: "application_invitation", to: "student7@example.com", notificationEvent: "manual_test" } }),
    ];
  });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true });
});

it("filters provider acceptance by Colombo dates, not queued date or unrelated emails", async () => {
  const result = await list(`${query}&emailStatus=sent`);
  expect(result.candidates.map((item: any) => item.id)).toEqual(["reg-2", "reg-1"]);
  expect(result.deliveryCounts).toEqual({ total: 8, sent: 2, not_sent: 6, pending: 1, needs_review: 1 });
  expect(result.candidates[0].delivery.lastSentAt).toBe("2026-12-16T18:29:59Z");
  expect(JSON.stringify(result)).not.toContain("candidateMessage");
});

it("includes never-contacted candidates in Not sent and shows sends outside the selected dates", async () => {
  const result = await list(`${query}&emailStatus=not_sent`);
  expect(result.candidates.map((item: any) => item.id)).toEqual(["reg-8", "reg-7", "reg-6", "reg-5", "reg-4", "reg-3"]);
  expect(result.candidates.find((item: any) => item.id === "reg-3").delivery).toMatchObject({ sentCount: 0, lastSentAt: "2026-12-16T18:30:00Z" });
  const allDates = await list("emailTemplate=application_invitation&emailStatus=not_sent");
  expect(allDates.candidates.some((item: any) => item.id === "reg-3")).toBe(false);
  expect((await list(`${query}&emailStatus=pending`)).candidates.map((item: any) => item.id)).toEqual(["reg-4"]);
  expect((await list(`${query}&emailStatus=needs_review`)).candidates.map((item: any) => item.id)).toEqual(["reg-5"]);
});

it("connects registration and application records, preserves historical addresses, and resolves direct recipients", async () => {
  await transaction(db => {
    db.students[0].email = "changed@example.com";
    db.outbox.push(job("direct", 8, "sent", { completed_at: "2026-12-16T08:00:00Z", payload: { to: " STUDENT8@example.com ", templateId: "application_invitation" } }));
  });
  const applications = await list(`${query}&emailStatus=sent&stage=application`);
  expect(applications.candidates).toHaveLength(1);
  expect(applications.candidates[0]).toMatchObject({ id: "app-1", email: "changed@example.com", delivery: { lastSentTo: "student1@example.com" } });
  expect((await list(`${query}&emailStatus=sent`)).candidates.map((item: any) => item.id)).toContain("reg-8");
});

it("keeps accepted sends visible after a failed retry and marks scheduled retries for review", async () => {
  await transaction(db => {
    db.outbox.push(job("later-failure", 1, "failed"));
    db.outbox.find(item => item.id === "queued")!.error = "Temporary provider failure; retry scheduled";
  });
  expect((await list(`${query}&emailStatus=sent`)).candidates.map((item: any) => item.id)).toContain("reg-1");
  expect((await list(`${query}&emailStatus=needs_review`)).candidates.map((item: any) => item.id)).toEqual(["reg-5", "reg-4", "reg-1"]);
  expect((await list(`${query}&emailStatus=pending`)).candidates[0].delivery).toMatchObject({ pendingCount: 1, reviewCount: 1 });
});

it("excludes staff alerts, sheet jobs and unresolved record identities even when addresses match", async () => {
  await transaction(db => {
    db.outbox.push(
      job("staff", 8, "sent", { completed_at: "2026-12-16T08:00:00Z", payload: { to: "student8@example.com", candidateContext: { recordId: "reg-8" }, templateId: "application_invitation", notificationEvent: "staff_alert" } }),
      job("sheet", 8, "sent", { type: "sheet", completed_at: "2026-12-16T08:00:00Z" }),
      job("deleted", 8, "sent", { completed_at: "2026-12-16T08:00:00Z", payload: { to: "student8@example.com", templateId: "application_invitation", candidateMessage: { recordId: "deleted" } } }),
    );
  });
  expect((await list(`${query}&emailStatus=sent`)).total).toBe(2);
});

it("does not call an accepted email with a missing send date Not sent", async () => {
  await transaction(db => db.outbox.push(job("unknown-date", 8, "sent")));
  expect((await list(`${query}&emailStatus=not_sent`)).candidates.some((item: any) => item.id === "reg-8")).toBe(false);
  expect((await list(`${query}&emailStatus=needs_review`)).candidates.find((item: any) => item.id === "reg-8").delivery.sentWithoutDate).toBe(1);
  expect((await list("emailTemplate=application_invitation&emailStatus=sent")).candidates.some((item: any) => item.id === "reg-8")).toBe(true);
});

it("matches reusable form campaign history by submission and includes archived templates", async () => {
  await transaction(db => {
    db.customEmailTemplates.push({ id: "archived", title: "Application form link", is_active: false } as any);
    db.formSubmissions.push({ id: "sub-8", form_id: "form-1", registration_id: "reg-8", reference_no: "REG-8" } as any);
    db.outbox.push(job("campaign", 8, "sent", { completed_at: "2026-12-16T08:00:00Z", payload: { sourceId: "sub-8", templateId: "custom:archived", to: "student8@example.com", notificationEvent: "form_campaign" } }));
  });
  const result = await list("emailTemplate=custom:archived&emailStatus=sent&form=form-1");
  expect(result.candidates.map((item: any) => item.id)).toEqual(["reg-8"]);
  expect(result.deliveryTemplates).toContainEqual({ id: "custom:archived", title: "Application form link (archived)" });
});

it("filters and counts before pagination while combining intake and search", async () => {
  await transaction(db => {
    for (let i = 9; i <= 31; i++) {
      db.students.push({ id: `student-${i}`, full_name: `Student ${i}`, email: `student${i}@example.com` } as any);
      db.registrations.push({ id: `reg-${i}`, student_id: `student-${i}`, reference_no: `REG-${i}`, status: "registered", campaign_id: "intake-2", created_at: "2026-12-14T00:00:00Z" } as any);
    }
  });
  const result = await list(`${query}&emailStatus=not_sent&intake=intake-2&page=2`);
  expect(result.total).toBe(23);
  expect(result.candidates).toHaveLength(3);
  expect(result.deliveryCounts).toMatchObject({ total: 23, not_sent: 23, sent: 0 });
  expect((await list(`${query}&emailStatus=sent&search=student2`)).total).toBe(1);
});

it("validates dates and statuses and keeps the read authenticated and side-effect free", async () => {
  for (const invalid of ["emailFrom=2026-02-30", "emailFrom=2026-12-17&emailTo=2026-12-16", "emailStatus=delivered", "emailTo=not-a-date"]) {
    expect((await GET(request(invalid), undefined)).status).toBe(400);
  }
  expect((await GET(request(query, false), undefined)).status).toBe(401);
  const before = await readDatabase();
  await list();
  expect((await readDatabase()).outbox).toEqual(before.outbox);
});
