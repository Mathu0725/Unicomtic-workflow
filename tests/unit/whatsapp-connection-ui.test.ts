// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { createElement } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import WhatsAppConnectionStatus from "../../src/components/whatsapp-connection";

const mocks = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("../../src/lib/client/api", () => ({ api: mocks.api }));
afterEach(() => { cleanup(); mocks.api.mockReset(); });

it("shows account, phone and webhook as separate checks and lets an admin retry", async () => {
  mocks.api.mockResolvedValue({ checkedAt: "2026-12-11T03:00:00.000Z", credentials: [{ key: "WHATSAPP_APP_SECRET", label: "Meta app secret", configured: true }], api: { status: "connected", message: "Meta accepted the account." }, phone: { status: "connected", message: "Phone ID belongs to the account." }, webhook: { status: "not_verified", message: "Send a test message." } });
  render(createElement(WhatsAppConnectionStatus));
  const panel = await screen.findByRole("region", { name: "WhatsApp connection status" });
  expect(within(panel).getAllByText("Connected")).toHaveLength(2);
  expect(within(panel).getByText("Not verified")).toBeTruthy();
  expect(within(panel).getByText("Send a test message.")).toBeTruthy();
  fireEvent.click(within(panel).getByRole("button", { name: "Check connection" }));
  expect(mocks.api).toHaveBeenCalledTimes(2);
});
