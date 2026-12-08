import { afterEach, expect, it, vi } from "vitest";
import { listMetaTemplates } from "../../src/lib/whatsapp/templates";

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
it("does not contact Meta without configuration", async () => {
  vi.stubEnv("WHATSAPP_ACCESS_TOKEN", ""); vi.stubEnv("WHATSAPP_MESSAGING_ACCOUNT_ID", "");
  const fetch = vi.fn(); vi.stubGlobal("fetch", fetch);
  expect(await listMetaTemplates()).toEqual({ configured: false, templates: [], truncated: false });
  expect(fetch).not.toHaveBeenCalled();
});
it("keeps the token in the authorization header and does not follow Meta paging URLs", async () => {
  vi.stubEnv("WHATSAPP_ACCESS_TOKEN", "secret-token"); vi.stubEnv("WHATSAPP_MESSAGING_ACCOUNT_ID", "12345");
  const fetch = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ data: [{ id: "id", name: "hello", language: "en", category: "UTILITY", status: "APPROVED", components: [{ type: "BODY", text: "Hello" }], secret: "not returned" }], paging: { next: "https://evil.example/steal", cursors: { after: "abc==" } } })))
    .mockResolvedValueOnce(new Response(JSON.stringify({ data: [] })));
  vi.stubGlobal("fetch", fetch);
  const result = await listMetaTemplates();
  expect(result.templates).toEqual([{ id: "id", name: "hello", language: "en", category: "UTILITY", status: "APPROVED", components: [{ type: "BODY", format: "", text: "Hello", buttons: undefined }] }]);
  expect(String(fetch.mock.calls[1][0])).toMatch(/^https:\/\/graph\.facebook\.com\//);
  expect(String(fetch.mock.calls[0][0])).not.toContain("secret-token");
  expect(fetch.mock.calls[0][1].headers.Authorization).toBe("Bearer secret-token");
  expect(fetch.mock.calls[0][1].redirect).toBe("error");
});
it("does not reveal a provider response or token on failure", async () => {
  vi.stubEnv("WHATSAPP_ACCESS_TOKEN", "secret-token"); vi.stubEnv("WHATSAPP_MESSAGING_ACCOUNT_ID", "12345");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("secret-token private provider detail", { status: 403 })));
  await expect(listMetaTemplates()).rejects.toThrow("Meta could not load templates");
});
