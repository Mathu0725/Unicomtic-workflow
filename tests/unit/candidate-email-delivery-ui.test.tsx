// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const urls = vi.hoisted(() => [] as string[]);
vi.mock("../../src/components/live-data", async importOriginal => {
  const original = await importOriginal<typeof import("../../src/components/live-data")>();
  return { ...original, useLiveData: (url: string) => {
    urls.push(url);
    return { loading: false, error: "", reload: vi.fn(), data: url.includes("/candidates?") ? {
      candidates: [{ id: "reg-1", stage: "registration", name: "Test Student", email: "student@example.com", reference: "REG-1", status: "registered", delivery: { sentCount: 0, sentWithoutDate: 0, pendingCount: 1, reviewCount: 0, lastSentAt: "2026-12-15T18:30:00Z", lastSentTo: "student@example.com" } }],
      statuses: ["registered"], filters: { intakes: [], forms: [], workshops: [] },
      deliveryTemplates: [{ id: "application_invitation", title: "Application invitation" }, { id: "registration_confirmation", title: "Registration confirmation" }],
      deliveryCounts: { total: 1, sent: 0, not_sent: 1, pending: 1, needs_review: 0 }, total: 1, pageSize: 20,
    } : { templates: [], accounts: [], variables: [] } };
  } };
});
vi.mock("../../src/components/email-attachments", () => ({ default: () => null }));
vi.mock("../../src/components/submission-recovery", () => ({ default: () => null }));
vi.mock("../../src/lib/client/submit", () => ({ pendingPayload: () => undefined, submitRequest: vi.fn() }));
import CandidateEmailComposer from "../../src/components/candidate-email-composer";

afterEach(() => { cleanup(); urls.length = 0; vi.useRealTimers(); });
const currentQuery = () => new URL(urls.filter(url => url.includes("/candidates?")).at(-1)!, "http://localhost").searchParams;

it("offers a Colombo Yesterday filter and sends template, dates and delivery status to the server", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  // Already Dec 17 in Sri Lanka, though still Dec 16 in UTC.
  vi.setSystemTime(new Date("2026-12-16T20:00:00Z"));
  render(<CandidateEmailComposer onQueued={async () => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Yesterday" }));
  fireEvent.change(screen.getByRole("combobox", { name: "Email sent status" }), { target: { value: "not_sent" } });
  expect(Object.fromEntries(currentQuery())).toMatchObject({ emailTemplate: "application_invitation", emailStatus: "not_sent", emailFrom: "2026-12-16", emailTo: "2026-12-16", page: "1" });
  expect(screen.getByText(/Last sent: 16\/12\/2026, 00:00:00/)).toBeTruthy();
  expect(screen.getByText(/queued \/ sending — check before sending again/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "All dates" }));
  expect(currentQuery().get("emailFrom")).toBe("");
  expect(currentQuery().get("emailTo")).toBe("");
});

it("clears old recipients when changing the history filter so they cannot stay selected invisibly", () => {
  render(<CandidateEmailComposer onQueued={async () => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Select this page" }));
  expect(screen.getByText("1 candidate records selected")).toBeTruthy();
  fireEvent.change(screen.getByRole("combobox", { name: "Email to check" }), { target: { value: "registration_confirmation" } });
  expect(screen.getByText("0 candidate records selected")).toBeTruthy();
  expect(currentQuery().get("emailTemplate")).toBe("registration_confirmation");
});
