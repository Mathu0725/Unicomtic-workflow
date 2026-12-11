import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GET, POST } from "../../src/app/api/admin/whatsapp/media/route";
import { POST as uploadExample } from "../../src/app/api/admin/whatsapp/template-image/route";
import { submitTemplate } from "../../src/lib/whatsapp/template-submit";
import { transaction } from "../../src/lib/data/repository";
import { whatsAppState } from "../../src/lib/whatsapp/consent";
import { templatePayload } from "../../src/lib/whatsapp/send";
import { SESSION_COOKIE, signSession } from "../../src/lib/security/session";

let directory: string;
const cookie = (role = "admin") => `${SESSION_COOKIE}=${signSession({ email: "admin@example.com", name: "Admin", role })}`;
const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0]);
const upload = (bytes: Uint8Array, role = "admin") => { const form = new FormData(); form.set("file", new Blob([Uint8Array.from(bytes)], { type: "image/png" }), "image.png"); return new NextRequest("http://localhost/api/admin/whatsapp/media", { method: "POST", headers: { cookie: cookie(role) }, body: form }); };
beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), "wa-media-")); vi.stubEnv("DATA_DIR", directory); vi.stubEnv("SEED_DEMO_DATA", "false"); vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://mock.supabase.co"); vi.stubEnv("APP_SECRET", "test-app-secret-at-least-32-characters-long"); vi.stubEnv("WHATSAPP_PHONE_NUMBER_ID", "12345"); vi.stubEnv("WHATSAPP_ACCESS_TOKEN", "test-token");
});
afterEach(async () => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); await rm(directory, { recursive: true, force: true }); });

it("requires admin and rejects images with mismatched contents before calling Meta", async () => {
  vi.stubGlobal("fetch", vi.fn());
  expect((await POST(upload(png, "examiner"), undefined)).status).toBe(403);
  expect((await POST(upload(new Uint8Array([1, 2, 3])), undefined)).status).toBe(400);
  expect(fetch).not.toHaveBeenCalled();
});
it("uploads an image to Meta with the token in headers and records only its reference", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: "123456" }))));
  const response = await POST(upload(png), undefined); expect(response.status).toBe(200); expect((await response.json()).mediaId).toBe("123456");
  const [url, options] = vi.mocked(fetch).mock.calls[0]; expect(String(url)).toBe("https://graph.facebook.com/v27.0/12345/media"); expect(options?.headers).toEqual({ Authorization: "Bearer test-token" });
});
it("never sends the token to an arbitrary media download host", async () => {
  await transaction(db => { whatsAppState(db).incoming.push({ id: "message", contactId: "contact", at: new Date().toISOString(), type: "image", mediaId: "123456" }); });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ url: "https://evil.example/image", mime_type: "image/png" }))));
  const response = await GET(new NextRequest("http://localhost/api/admin/whatsapp/media?message=message", { headers: { cookie: cookie() } }), undefined);
  expect(response.status).toBe(502); expect(fetch).toHaveBeenCalledTimes(1);
});
it("forms an approved image header and a fixed website button without accepting a dynamic URL", () => {
  const base = { id: "1", name: "hello", language: "en_US", category: "UTILITY", status: "APPROVED", components: [{ type: "HEADER", format: "IMAGE" }, { type: "BODY", text: "Hi {{1}}" }, { type: "BUTTONS", buttons: [{ type: "URL", text: "Visit", url: "https://example.com/" }] }] };
  expect(templatePayload(base, ["Nila"], "1234").template.components).toEqual([{ type: "header", parameters: [{ type: "image", image: { id: "1234" } }] }, { type: "body", parameters: [{ type: "text", text: "Nila" }] }]);
  expect(() => templatePayload({ ...base, components: [base.components[0], base.components[1], { type: "BUTTONS", buttons: [{ type: "URL", text: "Visit", url: "https://example.com/{{1}}" }] }] }, ["Nila"], "1234")).toThrow();
});
it("encodes dynamic button values and refuses a dynamic hostname", () => {
  const template = { id: "1", name: "hello", language: "en_US", category: "UTILITY", status: "APPROVED", components: [{ type: "BODY", text: "Hello" }, { type: "BUTTONS", buttons: [{ type: "QUICK_REPLY", text: "OK" }, { type: "URL", text: "Visit", url: "https://example.com/student/{{1}}" }] }] };
  expect(templatePayload(template, [], undefined, ["R 1/2"]).template.components).toEqual([{ type: "button", sub_type: "url", index: "1", parameters: [{ type: "text", text: "R%201%2F2" }] }]);
  expect(() => templatePayload({ ...template, components: [template.components[0], { type: "BUTTONS", buttons: [{ type: "URL", text: "Visit", url: "https://{{1}}" }] }] }, [], undefined, ["evil.example"])).toThrow();
});
it("uploads a template example and uses its server-owned handle in a Meta submission", async () => {
  vi.stubEnv("WHATSAPP_APP_ID", "111"); vi.stubEnv("WHATSAPP_MESSAGING_ACCOUNT_ID", "54321");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ id: "upload:session?sig=abc" }))).mockResolvedValueOnce(new Response(JSON.stringify({ h: "secret-example-handle" }))).mockResolvedValueOnce(new Response(JSON.stringify({ id: "9988" }))));
  const response = await uploadExample(upload(png), undefined), result = await response.json();
  expect(response.status).toBe(200); expect(JSON.stringify(result)).not.toContain("secret-example-handle");
  expect(String(vi.mocked(fetch).mock.calls[0][0])).toContain("/111/uploads");
  expect(String(vi.mocked(fetch).mock.calls[1][0])).toContain("/upload:session?sig=abc");
  const payload = { requestId: crypto.randomUUID(), name: "image_example", language: "en_US", category: "UTILITY", body: "Hello", examples: [], buttons: [{ type: "URL", text: "Visit", url: "https://example.com/{{1}}", example: ["https://example.com/R1"] }], exampleImageId: result.exampleImageId };
  expect(await submitTemplate(payload, "admin@example.com")).toEqual({ status: "submitted" });
  const sent = JSON.parse(String(vi.mocked(fetch).mock.calls[2][1]?.body));
  expect(sent.components[0]).toEqual({ type: "HEADER", format: "IMAGE", example: { header_handle: ["secret-example-handle"] } });
  expect(sent.components[2].buttons[0].example).toEqual(["https://example.com/R1"]);
  await expect(submitTemplate({ ...payload, requestId: crypto.randomUUID(), name: "another" }, "other@example.com")).rejects.toThrow("Upload the template example image again");
});
it("does not follow a malicious resumable upload session URL", async () => {
  vi.stubEnv("WHATSAPP_APP_ID", "111"); vi.stubEnv("WHATSAPP_MESSAGING_ACCOUNT_ID", "54321");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: "https://evil.example/upload" }))));
  expect((await uploadExample(upload(png), undefined)).status).toBe(502); expect(fetch).toHaveBeenCalledTimes(1);
});
