import { afterEach, beforeEach, expect, it, vi } from "vitest";

const url = "/api/admin/email/manual";
const receipt = { success: true, found: true, status: 200, result: { success: true, batchId: "saved-batch", recipientCount: 82, message: "82 emails saved to the delivery queue." } };
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
beforeEach(() => vi.resetModules());
afterEach(() => vi.unstubAllGlobals());

it("recovers a committed email batch after a network timeout without another POST", async () => {
  const fetch = vi.fn().mockRejectedValueOnce(new DOMException("timeout", "TimeoutError")).mockResolvedValueOnce(json(receipt));
  vi.stubGlobal("fetch", fetch);
  const { submitRequest, pendingPayload } = await import("../../src/lib/client/submit");
  const result = await submitRequest(url, { subject: "Application form" });
  expect(await result.json()).toEqual(receipt.result);
  expect(result.headers.get("Idempotency-Replayed")).toBe("true");
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls[0][1].method).toBe("POST");
  expect(fetch.mock.calls[1][0]).toBe(`${url}/status`);
  expect(fetch.mock.calls[1][1].method).toBeUndefined();
  expect(fetch.mock.calls[1][1].headers["Idempotency-Key"]).toBe(fetch.mock.calls[0][1].headers["Idempotency-Key"]);
  expect(pendingPayload(url)).toBeUndefined();
});

it("keeps the original request when no receipt exists and supports a later read-only check", async () => {
  const fetch = vi.fn().mockRejectedValueOnce(new TypeError("network error")).mockResolvedValueOnce(json({ success: true, found: false })).mockResolvedValueOnce(json(receipt));
  vi.stubGlobal("fetch", fetch);
  const { submitRequest, pendingPayload, resolveSavedSubmission } = await import("../../src/lib/client/submit");
  const original = { subject: "Application form" };
  await expect(submitRequest(url, original)).rejects.toMatchObject({ code: "NETWORK_ERROR" });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(pendingPayload(url)).toEqual(original);
  await expect(submitRequest(url, { subject: "Changed" })).rejects.toMatchObject({ code: "SUBMISSION_UNRESOLVED" });
  const response = await resolveSavedSubmission(url);
  expect(await response!.json()).toEqual(receipt.result);
  expect(fetch.mock.calls.filter(call => call[1].method === "POST")).toHaveLength(1);
  expect(pendingPayload(url)).toBeUndefined();
});

it("does not clear recovery or automatically resend when the status read also fails", async () => {
  const fetch = vi.fn().mockRejectedValue(new TypeError("offline"));
  vi.stubGlobal("fetch", fetch);
  const { submitRequest, pendingPayload } = await import("../../src/lib/client/submit");
  await expect(submitRequest(url, { subject: "Application form" })).rejects.toMatchObject({ code: "NETWORK_ERROR" });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(pendingPayload(url)).toEqual({ subject: "Application form" });
});

it("checks a saved receipt after an unreadable success or gateway failure", async () => {
  for (const status of [200, 504]) {
    vi.resetModules();
    const fetch = vi.fn().mockResolvedValueOnce(new Response("<html>gateway</html>", { status })).mockResolvedValueOnce(json(receipt));
    vi.stubGlobal("fetch", fetch);
    const { submitRequest } = await import("../../src/lib/client/submit");
    expect(await (await submitRequest(url, { subject: "Application form" })).json()).toEqual(receipt.result);
    expect(fetch).toHaveBeenCalledTimes(2);
  }
});

it("keeps definitive validation errors and successful sends as single requests", async () => {
  const fetch = vi.fn().mockResolvedValueOnce(json({ success: false, message: "Invalid recipient" }, 400)).mockResolvedValueOnce(json(receipt.result));
  vi.stubGlobal("fetch", fetch);
  const { submitRequest, pendingPayload } = await import("../../src/lib/client/submit");
  expect((await submitRequest(url, { subject: "Invalid" })).status).toBe(400);
  expect(pendingPayload(url)).toBeUndefined();
  expect((await submitRequest(url, { subject: "Valid" })).status).toBe(200);
  expect(fetch).toHaveBeenCalledTimes(2);
});
