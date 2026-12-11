import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { checkWhatsAppConnection } from "../../src/lib/whatsapp/connection";

beforeEach(() => {
  vi.stubEnv("WHATSAPP_VERIFY_TOKEN", ""); vi.stubEnv("WHATSAPP_APP_SECRET", "");
  vi.stubEnv("WHATSAPP_MESSAGING_ACCOUNT_ID", ""); vi.stubEnv("WHATSAPP_PHONE_NUMBER_ID", ""); vi.stubEnv("WHATSAPP_ACCESS_TOKEN", "");
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
function configure() {
  vi.stubEnv("WHATSAPP_VERIFY_TOKEN", "verify-secret"); vi.stubEnv("WHATSAPP_APP_SECRET", "app-secret");
  vi.stubEnv("WHATSAPP_MESSAGING_ACCOUNT_ID", "12345"); vi.stubEnv("WHATSAPP_PHONE_NUMBER_ID", "98765"); vi.stubEnv("WHATSAPP_ACCESS_TOKEN", "access-secret");
}

it("reports missing settings without calling Meta or exposing values", async () => {
  const fetch = vi.fn(); vi.stubGlobal("fetch", fetch);
  const data = await checkWhatsAppConnection();
  expect(data.api.status).toBe("not_configured"); expect(data.webhook.status).toBe("not_configured");
  expect(data.credentials.every(item => !item.configured)).toBe(true); expect(fetch).not.toHaveBeenCalled();
});
it("checks Meta API and the linked phone but does not claim webhook delivery is verified", async () => {
  configure(); const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: [{ id: "98765" }] }))); vi.stubGlobal("fetch", fetch);
  const result = await checkWhatsAppConnection();
  expect(result.api.status).toBe("connected"); expect(result.phone.status).toBe("connected"); expect(result.webhook.status).toBe("not_verified");
  expect(result.credentials.every(item => item.configured)).toBe(true);
  expect(JSON.stringify(result)).not.toMatch(/verify-secret|app-secret|access-secret/);
  expect(String(fetch.mock.calls[0][0])).toMatch(/^https:\/\/graph\.facebook\.com\/v27\.0\/12345\/phone_numbers\?/);
  expect(fetch.mock.calls[0][1].headers.Authorization).toBe("Bearer access-secret");
  expect(fetch.mock.calls[0][1].redirect).toBe("error");
});
it("distinguishes an unlinked phone, an authorization failure, and a temporary failure", async () => {
  configure(); const fetch = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ data: [{ id: "111" }] }))).mockResolvedValueOnce(new Response("provider secret", { status: 403 })).mockResolvedValueOnce(new Response("", { status: 429 })); vi.stubGlobal("fetch", fetch);
  const unlinked = await checkWhatsAppConnection(); expect(unlinked.api.status).toBe("connected"); expect(unlinked.phone.status).toBe("needs_attention");
  const unauthorized = await checkWhatsAppConnection(); expect(unauthorized.api.status).toBe("needs_attention"); expect(JSON.stringify(unauthorized)).not.toContain("provider secret");
  expect((await checkWhatsAppConnection()).api.status).toBe("not_verified");
});
it("checks pages at the fixed Meta host and stops safely when pagination is incomplete", async () => {
  configure(); const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: [], paging: { next: "https://evil.example/steal", cursors: { after: "same" } } }))); vi.stubGlobal("fetch", fetch);
  const data = await checkWhatsAppConnection();
  expect(data.api.status).toBe("not_verified"); expect(data.phone.status).toBe("not_verified");
  expect(fetch).toHaveBeenCalledTimes(2); expect(String(fetch.mock.calls[1][0])).toMatch(/^https:\/\/graph\.facebook\.com\//);
});
