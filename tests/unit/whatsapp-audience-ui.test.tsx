// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { WhatsAppAudience } from "../../src/components/whatsapp-center-tools";

vi.mock("../../src/lib/client/api", () => ({
  api: async (url: string) => {
    const query = new URL(url, "http://localhost").searchParams;
    const page = Number(query.get("page")), district = query.get("district");
    return {
      total: district ? 1 : 26, eligible: 0, excluded: district ? 1 : 26,
      page, pageSize: 25, pageCount: district ? 1 : 2,
      rows: [{ id: String(page), name: district ? "Filtered student" : `Student on page ${page}`, phone: "", reference: "REF", district: "Jaffna", eligible: false, reason: "Consent not confirmed" }],
      options: { intakes: [], districts: ["Jaffna"], workshops: [] },
    };
  },
}));
afterEach(cleanup);

it("loads one page at a time and returns to page one when filters change", async () => {
  render(<WhatsAppAudience />);
  expect(await screen.findByText("Student on page 1")).toBeTruthy();
  expect(screen.getByText("Showing 1–25 of 26")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  expect(await screen.findByText("Student on page 2")).toBeTruthy();
  expect(screen.getByText("Showing 26–26 of 26")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("District"), { target: { value: "Jaffna" } });
  expect(await screen.findByText("Filtered student")).toBeTruthy();
  expect(screen.getByText("Page 1 of 1")).toBeTruthy();
  expect((screen.getByRole("button", { name: "Next" }) as HTMLButtonElement).disabled).toBe(true);
});
