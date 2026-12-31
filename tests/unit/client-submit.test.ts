import { afterEach, expect, it, vi } from "vitest";
import { submitRequest, pendingPayload } from "../../src/lib/client/submit";
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("submits when newer AbortSignal methods are unavailable", async () => {
    vi.stubGlobal("AbortSignal", {});
    vi.stubGlobal("crypto", { getRandomValues: (bytes: Uint8Array) => bytes.fill(6) });
    const fetch = vi.fn().mockResolvedValue(new Response('{"success":true}'));
    vi.stubGlobal("fetch", fetch);
    await expect(submitRequest("/api/forms/older-browser-test", { name: "Applicant" })).resolves.toMatchObject({ status: 200 });
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0][1].headers["Idempotency-Key"]).toHaveLength(48);
});

it("reuses one submission key for a confirmed busy-server response", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("crypto", { getRandomValues: (bytes: Uint8Array) => bytes.fill(7) });
    const fetch = vi.fn().mockResolvedValueOnce(new Response('{"success":false,"code":"DATABASE_BUSY","retryable":true}', { status: 503, headers: { "retry-after": "2" } })).mockResolvedValue(new Response('{"success":true}', { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    const pending = submitRequest("/api/forms/client-retry-test", { email: "applicant@example.com" });
    await vi.runAllTimersAsync();
    expect((await pending).status).toBe(200);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(new Set(fetch.mock.calls.map(call => call[1].headers["Idempotency-Key"])).size).toBe(1);
});
it("does not automatically retry a network failure with an unknown outcome", async () => {
    vi.stubGlobal("crypto", { getRandomValues: (bytes: Uint8Array) => bytes.fill(12) });
    const fetch = vi.fn().mockRejectedValueOnce(new TypeError("fetch failed"));
    vi.stubGlobal("fetch", fetch);
    const url = "/api/forms/network-unknown", original = { fullName: "Applicant" };
    await expect(submitRequest(url, original)).rejects.toMatchObject({ code: "NETWORK_ERROR" });
    expect(fetch).toHaveBeenCalledOnce();
    expect(pendingPayload(url)).toEqual(original);
    await expect(submitRequest(url, { fullName: "Changed" })).rejects.toMatchObject({ code: "SUBMISSION_UNRESOLVED" });
});
it("does not automatically retry an unrecognized proxy 503", async () => {
    vi.stubGlobal("crypto", { getRandomValues: (bytes: Uint8Array) => bytes.fill(13) });
    const fetch = vi.fn().mockResolvedValue(new Response("Service unavailable", { status: 503 }));
    vi.stubGlobal("fetch", fetch);
    const url = "/api/forms/proxy-unknown", original = { fullName: "Applicant" };
    expect((await submitRequest(url, original)).status).toBe(503);
    expect(fetch).toHaveBeenCalledOnce();
    expect(pendingPayload(url)).toEqual(original);
});
it("does not retry a genuine duplicate/validation rejection", async () => {
    vi.stubGlobal("crypto", { getRandomValues: (bytes: Uint8Array) => bytes.fill(8) });
    const fetch = vi.fn().mockResolvedValue(new Response("{}", { status: 409 }));
    vi.stubGlobal("fetch", fetch);
    expect((await submitRequest("/api/forms/client-duplicate-test", { name: "Applicant" })).status).toBe(409);
    expect(fetch).toHaveBeenCalledTimes(1);
});
it("holds an unknown submission's original payload and key until it is resolved", async () => {
    vi.stubGlobal("crypto", { getRandomValues: (bytes: Uint8Array) => bytes.fill(9) });
    const fetch = vi.fn().mockResolvedValueOnce(new Response('{"success":false,"retryable":false}', { status: 503 })).mockResolvedValue(new Response('{"success":true,"referenceNo":"REG-RECOVERED"}'));
    vi.stubGlobal("fetch", fetch);
    const url = "/api/forms/unknown-outcome", original = { fullName: "Applicant One" };
    await submitRequest(url, original);
    await expect(submitRequest(url, { fullName: "Changed Answer" })).rejects.toMatchObject({ code: "SUBMISSION_UNRESOLVED" });
    expect(pendingPayload(url)).toEqual(original);
    await submitRequest(url, pendingPayload(url));
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[0][1].headers["Idempotency-Key"]).toBe(fetch.mock.calls[1][1].headers["Idempotency-Key"]);
    expect(pendingPayload(url)).toBeUndefined();
});
it("keeps recovery available when a proxy returns HTML with HTTP 200", async () => {
    vi.stubGlobal("crypto", { getRandomValues: (bytes: Uint8Array) => bytes.fill(10) });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("<html>gateway page</html>")));
    const url = "/api/forms/html-success-unknown", original = { fullName: "Applicant" };
    await submitRequest(url, original);
    expect(pendingPayload(url)).toEqual(original);
});
it("does not automatically retry an unconfirmed commit and preserves the original request for recovery", async () => {
    vi.stubGlobal("crypto", { getRandomValues: (bytes: Uint8Array) => bytes.fill(11) });
    const fetch = vi.fn().mockResolvedValueOnce(new Response('{"success":false,"code":"COMMIT_UNCONFIRMED","retryable":true}', { status: 503 })).mockResolvedValueOnce(new Response('{"success":true,"referenceNo":"APP-RECOVERED"}'));
    vi.stubGlobal("fetch", fetch);
    const url = "/api/forms/unconfirmed-commit", original = { fullName: "Applicant" };
    expect((await submitRequest(url, original)).status).toBe(503);
    expect(fetch).toHaveBeenCalledOnce();
    expect(pendingPayload(url)).toEqual(original);
    expect((await submitRequest(url, original)).status).toBe(200);
    expect(fetch.mock.calls[0][1].headers["Idempotency-Key"]).toBe(fetch.mock.calls[1][1].headers["Idempotency-Key"]);
    expect(pendingPayload(url)).toBeUndefined();
});
