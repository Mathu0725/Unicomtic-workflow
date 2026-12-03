// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SmsCampaigns } from "../../src/components/sms-campaigns";
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("shows worker warnings and lets an administrator pause or cancel a queued campaign", () => {
  const run = vi.fn().mockResolvedValue({ success: true });
  vi.stubGlobal("confirm", vi.fn().mockReturnValue(true));
  render(<SmsCampaigns campaigns={[{ id: "campaign", kind: "direct", createdAt: "2026-12-03T00:00:00Z", paused: false, counts: { queued: 2, accepted: 1 }, total: 3, units: 3 }]} worker={{ lastProcessedAt: null, lastErrorAt: null, providerRetryAt: null, pending: 2, oldestPendingAt: "2026-12-03T00:00:00Z", stale: true }} unitPrice={2} busy={false} run={run} reload={() => {}} />);
  expect(screen.getByText(/worker has not processed them recently/)).toBeTruthy();
  expect(screen.getByText(/Estimated campaign total LKR 6.00/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Pause campaign" }));
  expect(run).toHaveBeenCalledWith({ action: "pause_campaign", campaignId: "campaign" });
  fireEvent.click(screen.getByRole("button", { name: "Cancel remaining" }));
  expect(run).toHaveBeenCalledWith({ action: "cancel_campaign", campaignId: "campaign" });
});
