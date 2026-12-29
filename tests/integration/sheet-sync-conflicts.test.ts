import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const storage = vi.hoisted(() => ({ data: null as any, version: 0, conflicts: 0, calls: 0, uncertain: false }));
vi.mock("../../src/lib/supabase/admin", () => ({ createAdminClient: () => ({
  from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { version: storage.version, data: structuredClone(storage.data) }, error: null }) }) }) }),
  rpc: async (_name: string, args: any) => {
    storage.calls++;
    if (storage.uncertain) return { data: null, error: { message: "connection interrupted" } };
    if (storage.conflicts-- > 0) {
      storage.version++;
      storage.data.integrations.admin_notification_email = "concurrent@example.test";
      return { data: false, error: null };
    }
    if (args.expected_version !== storage.version) return { data: false, error: null };
    storage.data = structuredClone(args.next_data);
    storage.version++;
    return { data: true, error: null };
  },
}) }));
import { initialDatabase } from "../../src/lib/data/repository";
import { POST as syncForm } from "../../src/app/api/admin/forms/[id]/responses/route";
import { POST as syncAdmissions } from "../../src/app/api/admin/sheets-sync/route";
import { signSession, SESSION_COOKIE } from "../../src/lib/security/session";

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://real-project.supabase.co");
  vi.stubEnv("APP_SECRET", "sheet-conflict-test-secret-at-least-32-characters");
  vi.stubEnv("SEED_DEMO_DATA", "false");
  storage.data = initialDatabase();
  storage.data.integrations.application_sheet_id = "sheet123";
  storage.data.formSubmissions.push({ id: "submission1", form_id: "form-app-2025", reference_no: "R1", data: { name: "Test" }, created_at: new Date().toISOString() });
  storage.version = 1; storage.calls = 0; storage.conflicts = 1; storage.uncertain = false;
});

it("does not replay a commit when its result is uncertain", async () => {
  storage.uncertain = true;
  const response = await syncForm(request("/api/admin/forms/form-app-2025/responses"), { params: { id: "form-app-2025" } });
  expect(response.status).toBe(503);
  expect((await response.json()).code).toBe("COMMIT_UNCONFIRMED");
  expect(storage.calls).toBe(1);
});
afterEach(() => vi.unstubAllEnvs());

function request(url: string, body?: object) {
  return new NextRequest(`http://localhost${url}`, { method: "POST", headers: { Cookie: `${SESSION_COOKIE}=${signSession({ email: "admin@example.test", name: "Admin", role: "super_admin" })}`, ...(body ? { "Content-Type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
}

it("retries a form export after a concurrent commit without losing changes or duplicating jobs", async () => {
  const response = await syncForm(request("/api/admin/forms/form-app-2025/responses"), { params: { id: "form-app-2025" } });
  expect(response.status).toBe(200);
  expect(storage.calls).toBe(2);
  expect(storage.data.integrations.admin_notification_email).toBe("concurrent@example.test");
  expect(storage.data.outbox.filter((j: any) => j.type === "sheet")).toHaveLength(1);
  const second = await syncForm(request("/api/admin/forms/form-app-2025/responses"), { params: { id: "form-app-2025" } });
  expect(second.status).toBe(200);
  expect(storage.data.outbox.filter((j: any) => j.type === "sheet")).toHaveLength(1);
});

it("retries the province export queue after a concurrent commit", async () => {
  storage.data.students.push({ id: "student1", district: "Jaffna", full_name: "Test", email: "test@example.test", phone: "1", nic: "1" });
  storage.data.registrations.push({ id: "reg1", reference_no: "REG-1" });
  storage.data.applications.push({ id: "app1", student_id: "student1", registration_id: "reg1", application_no: "APP-1", ol_results: {}, al_results: {}, emergency_contact: {} });
  storage.data.formSubmissions[0].application_id = "app1";
  const response = await syncAdmissions(request("/api/admin/sheets-sync", { syncType: "province-applications" }), {});
  expect(response.status).toBe(200);
  expect(storage.calls).toBe(2);
  expect(storage.data.integrations.admin_notification_email).toBe("concurrent@example.test");
  expect(storage.data.outbox.filter((j: any) => j.payload.provinceApplication)).toHaveLength(1);
});
