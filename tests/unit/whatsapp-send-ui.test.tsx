// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { WhatsAppReply, WhatsAppTestMessage } from "../../src/components/whatsapp-send";

const mock = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("../../src/lib/client/api", () => ({ api: mock.api, ApiError: class extends Error { status = 0; code = "NETWORK_ERROR"; } }));
afterEach(() => { cleanup(); sessionStorage.clear(); mock.api.mockReset(); });

it("requires consent and sends only the selected single-number template test", async () => {
  mock.api.mockResolvedValue({ status: "accepted" });
  render(<WhatsAppTestMessage templates={[{ id: "123", name: "hello", language: "en_US", category: "UTILITY", status: "APPROVED", components: [{ type: "BODY", text: "Hello {{1}}" }] }]} />);
  fireEvent.click(screen.getByText("Send a test to one number"));
  const button = screen.getByRole("button", { name: "Send one test message" }) as HTMLButtonElement;
  fireEvent.change(screen.getByLabelText("Recipient WhatsApp number"), { target: { value: "0771234567" } });
  fireEvent.change(screen.getByLabelText("Approved template"), { target: { value: "123" } });
  fireEvent.change(screen.getByLabelText("Value for {{1}}"), { target: { value: "Nila" } });
  expect(button.disabled).toBe(true);
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(button);
  await waitFor(() => expect(mock.api).toHaveBeenCalledTimes(1));
  expect(mock.api.mock.calls[0][1]).toMatchObject({ kind: "template_test", phone: "0771234567", templateId: "123", parameters: ["Nila"], consentAttested: true });
  expect(await screen.findByText(/Accepted by Meta/)).toBeTruthy();
});

it("keeps a send reference after a lost response and does not submit a duplicate", async () => {
  mock.api.mockRejectedValue(new Error("network lost"));
  render(<WhatsAppReply contactId="contact" lastInboundAt={new Date().toISOString()} onAccepted={() => {}} />);
  fireEvent.change(screen.getByLabelText("Reply message"), { target: { value: "Hello" } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(await screen.findByText(/result is unknown/)).toBeTruthy();
  expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
  expect(sessionStorage.getItem("whatsapp-reply:contact")).toBeTruthy();
  expect(mock.api).toHaveBeenCalledTimes(1);
});

it("disables free-form replies outside the customer-service window", () => {
  render(<WhatsAppReply contactId="contact" lastInboundAt={new Date(Date.now() - 25 * 3600000).toISOString()} onAccepted={() => {}} />);
  expect(screen.getByText(/24-hour reply window is closed/)).toBeTruthy();
  expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
});
