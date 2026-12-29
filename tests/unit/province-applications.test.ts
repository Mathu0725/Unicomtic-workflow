import { describe, expect, it, vi } from "vitest";
vi.mock("../../src/lib/jobs/outbox", () => ({ enqueue: vi.fn((_db, _type, key, payload) => ({ key, payload, status: "queued" })) }));
import { applicationProvince, queueProvinceApplication } from "../../src/lib/google/province-applications";
import { sheetTargetChanged } from "../../src/lib/google/job-target";

describe("province application exports", () => {
  const db: any = { integrations: { application_sheet_id: "sheet123" }, customForms: [{ id: "form", type: "application", google_sheets_config: { enabled: true, sheet_id: "form-sheet", sheet_name: "Responses", auto_sync: true } }] };
  const student: any = { full_name: "Test", district: "  jaffna ", email: "a@example.test", phone: "1", nic: "x" };
  const reg: any = { reference_no: "REG-1" };
  const app: any = { id: "id1", application_no: "APP-1", status: "submitted", ol_results: {}, al_results: {}, emergency_contact: {} };
  it("maps districts without defaulting unknown values to Western", () => {
    expect(applicationProvince("  jaffna ")).toBe("Northern");
    expect(applicationProvince("unknown")).toBeUndefined();
  });
  it("queues a stable application identity with all form answers", () => {
    const sub: any = { id: "sub", form_id: "form", data: { answer: "value" } };
    const job: any = queueProvinceApplication(db, student, reg, app, sub);
    expect(job.payload.sheetName).toBe("Responses - Northern");
    expect(job.payload.sheetId).toBe("form-sheet");
    expect(job.payload.provinceFormId).toBe("form");
    expect(job.payload.rows[0]).toEqual({ referenceNo: "APP-1", applicationId: "id1" });
    expect(job.payload).toMatchObject({ provinceView: true, provinceSourceTab: "Responses", province: "Northern" });
    expect(queueProvinceApplication(db, student, reg, app, sub)?.key).toBe(job.key);
    expect(sheetTargetChanged(db, { type: "sheet", payload: job.payload } as any)).toBe(false);
    expect(sheetTargetChanged({ ...db, customForms: [{ ...db.customForms[0], google_sheets_config: { ...db.customForms[0].google_sheets_config, sheet_id: "other" } }] } as any, { type: "sheet", payload: job.payload } as any)).toBe(true);
  });
  it("sends unknown districts for review and does not queue without a destination", () => {
    const sub: any = { id: "sub", form_id: "form", data: {} };
    const job: any = queueProvinceApplication(db, { ...student, district: "" }, reg, app, sub);
    expect(job.payload.sheetName).toBe("Responses - Needs review");
    expect(queueProvinceApplication({ integrations: {} } as any, student, reg, app)).toBeNull();
  });
  it("respects form sync settings and refuses to overwrite the main response tab", () => {
    const sub: any = { id: "sub", form_id: "form", data: {} };
    const changed = (config: object) => ({ ...db, customForms: [{ ...db.customForms[0], google_sheets_config: { ...db.customForms[0].google_sheets_config, ...config } }] });
    expect(queueProvinceApplication(changed({ disabled: true }), student, reg, app, sub)).toBeNull();
    expect(queueProvinceApplication(changed({ auto_sync: false }), student, reg, app, sub, true)).toBeNull();
    expect(queueProvinceApplication(changed({ auto_sync: false }), student, reg, app, sub)).not.toBeNull();
    expect(queueProvinceApplication(changed({ sheet_name: "Responses - Northern" }), student, reg, app, sub)).toBeNull();
    expect(queueProvinceApplication({ ...db, customForms: [] }, student, reg, app, sub)).toBeNull();
  });
  it("blocks older jobs queued to the global sheet when the application's form uses another sheet", () => {
    const legacy = { type: "sheet", payload: { provinceApplication: true, sheetId: "sheet123", sheetName: "Applications - Northern", rows: [{ applicationId: "id1" }] } } as any;
    expect(sheetTargetChanged({ ...db, formSubmissions: [{ application_id: "id1", form_id: "form" }] }, legacy)).toBe(true);
  });
});
