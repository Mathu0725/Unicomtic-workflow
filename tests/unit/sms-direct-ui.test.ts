// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { createElement } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import SmsPage from "../../src/app/admin/sms/page";

const mocks = vi.hoisted(() => ({ data: { configured: true, settings: {}, recipients: [], campaigns: [], workshops: [], jobs: [], templates: [
  { id: "shared", name: "Shared message", kind: "application_pending", body: "Please contact us.", active: true, updatedAt: "now" },
  { id: "personal", name: "Personal message", kind: "application_pending", body: "Hello {{name}}", active: true, updatedAt: "now" },
] }, reload: vi.fn() }));
vi.mock("../../src/components/live-data", () => ({
  api: vi.fn(), buttonClass: "button", inputClass: "input", panelClass: "panel",
  Notice: ({ children }: any) => createElement("div", null, children),
  useLiveData: () => mocks,
}));
afterEach(cleanup);

it("offers compatible existing templates and a direct-template creation path", () => {
  render(createElement(SmsPage));
  fireEvent.change(screen.getByLabelText("Reminder type"), { target: { value: "direct" } });
  expect(screen.getByRole("option", { name: "Shared message" })).toBeTruthy();
  expect(screen.queryByRole("option", { name: "Personal message" })).toBeNull();
  expect(screen.getByLabelText("Upload phone numbers (CSV or Excel)")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Create a direct-number template" }));
  expect((screen.getByLabelText("Reminder type") as HTMLSelectElement).value).toBe("direct");
});

it("requires an explicit action before applying valid imported numbers", async () => {
  const { container } = render(createElement(SmsPage));
  fireEvent.change(screen.getByLabelText("Reminder type"), { target: { value: "direct" } });
  const file = new File(["Mobile\n0771234567\nbad-number\n"], "phones.csv", { type: "text/csv" });
  fireEvent.change(screen.getByLabelText("Upload phone numbers (CSV or Excel)"), { target: { files: [file] } });
  await screen.findByText(/1 valid unique numbers · 0 duplicate rows · 1 invalid or missing/);
  expect((container.querySelector("textarea") as HTMLTextAreaElement).value).toBe("");
  fireEvent.click(screen.getByRole("button", { name: "Use 1 valid numbers (replaces current list)" }));
  expect((container.querySelector("textarea") as HTMLTextAreaElement).value).toBe("94771234567");
});
