// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import WhatsAppAutomationsPanel from "../../src/components/whatsapp-automations";

const mock = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("../../src/lib/client/api", () => ({ api: mock.api }));
afterEach(() => { cleanup(); mock.api.mockReset(); });

it("shows all automations off by default", async () => {
  mock.api.mockImplementation(async (url: string) => url.endsWith("/automations") ? { settings: {}, workerReady: false, counts: {}, recent: [] } : { templates: [] });
  render(<WhatsAppAutomationsPanel />);
  expect(await screen.findByText("Registration confirmation")).toBeTruthy();
  expect(screen.getAllByText("OFF")).toHaveLength(4);
  expect(screen.getByText(/Use Campaigns to prepare and explicitly launch/)).toBeTruthy();
  expect(screen.getByText(/not recently active/)).toBeTruthy();
});

it("allows switching off even when Meta templates cannot load", async () => {
  const revision = "d887d335-a35f-41e2-8dc4-aae96a333517";
  mock.api.mockImplementation(async (url: string, body?: unknown) => {
    if (url.endsWith("/templates")) throw new Error("Meta offline");
    if (body) return { success: true };
    return { settings: { registration_confirmation: { enabled: true, templateId: "123", fields: [], days: 1, revision, enabledAt: new Date().toISOString() } }, workerReady: true, counts: {}, recent: [] };
  });
  render(<WhatsAppAutomationsPanel />);
  expect(await screen.findByText(/You can still turn an enabled automation off/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Turn off" }));
  await waitFor(() => expect(mock.api).toHaveBeenCalledWith("/api/admin/whatsapp/automations", { action: "disable", kind: "registration_confirmation", expectedRevision: revision }));
});
