// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { createElement } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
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

it("previews and excludes invalid and duplicate numbers before applying the valid list", async () => {
  const { container } = render(createElement(SmsPage));
  fireEvent.change(screen.getByLabelText("Reminder type"), { target: { value: "direct" } });
  const file = new File(["Mobile\n0771234567\n+94771234567\nbad-number\n0712345678\n"], "phones.csv", { type: "text/csv" });
  fireEvent.change(screen.getByLabelText("Upload phone numbers (CSV or Excel)"), { target: { files: [file] } });
  await screen.findByText(/2 valid unique numbers · 1 duplicate rows · 1 invalid or missing/);
  expect(screen.getByText("2 rows excluded from the recipient list (1 invalid or missing, 1 duplicates).")).toBeTruthy();
  const preview = screen.getByRole("table", { name: "Imported phone number preview" });
  const valid = within(preview).getByText("0771234567").closest("tr")!;
  const duplicate = within(preview).getByText("+94771234567").closest("tr")!;
  const invalid = within(preview).getByText("bad-number").closest("tr")!;
  expect(valid.className).toContain("bg-green-50");
  expect(within(valid).getByText("Valid — included")).toBeTruthy();
  expect(duplicate.className).toContain("bg-red-50");
  expect(within(duplicate).getByText("Duplicate — excluded")).toBeTruthy();
  expect(invalid.className).toContain("bg-red-50");
  expect(within(invalid).getByText("Invalid — excluded")).toBeTruthy();
  expect((container.querySelector("textarea") as HTMLTextAreaElement).value).toBe("");
  fireEvent.click(screen.getByRole("button", { name: "Use 2 valid numbers (replaces current list)" }));
  expect((container.querySelector("textarea") as HTMLTextAreaElement).value).toBe("94771234567\n94712345678");
});
