// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
const recovery = vi.hoisted(() => ({ check: vi.fn(), submit: vi.fn() }));
vi.mock("../../src/lib/client/submit", () => ({ pendingPayload: () => ({ subject: "Original" }), resolveSavedSubmission: recovery.check, submitRequest: recovery.submit }));
import SubmissionRecovery from "../../src/components/submission-recovery";
afterEach(() => { cleanup(); vi.resetAllMocks(); });

it("checks a saved email batch without resending and only offers an explicit retry after no receipt was found", async () => {
  recovery.check.mockResolvedValue(undefined);
  recovery.submit.mockResolvedValue(new Response(JSON.stringify({ success: true, batchId: "original-batch" })));
  const resolved = vi.fn();
  render(<SubmissionRecovery url="/api/admin/email/manual" show onResolved={resolved} />);
  expect(screen.queryByRole("button", { name: "Retry original email request" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Check saved email batch" }));
  const retry = await screen.findByRole("button", { name: "Retry original email request" });
  expect(recovery.submit).not.toHaveBeenCalled();
  fireEvent.click(retry);
  await vi.waitFor(() => expect(resolved).toHaveBeenCalledWith({ success: true, batchId: "original-batch" }));
  expect(recovery.submit).toHaveBeenCalledWith("/api/admin/email/manual", { subject: "Original" });
});

it("keeps retry hidden if the saved-status read failed", async () => {
  recovery.check.mockRejectedValue(new Error("Status unavailable"));
  render(<SubmissionRecovery url="/api/admin/email/manual" show onResolved={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Check saved email batch" }));
  expect(await screen.findByRole("alert")).toHaveProperty("textContent", "Status unavailable");
  expect(screen.queryByRole("button", { name: "Retry original email request" })).toBeNull();
  expect(recovery.submit).not.toHaveBeenCalled();
});
