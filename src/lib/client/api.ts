export class ApiError extends Error {
    constructor(message: string, public status = 0, public code = "NETWORK_ERROR", public requestId?: string, public fields?: Record<string, string[]>, public retryable = false) {
        super(requestId && status >= 500 ? `${message} Support reference: ${requestId}` : message);
        this.name = "ApiError";
    }
}
export function retryAfterMs(value: string | null, now = Date.now()) {
    if (!value) return 0;
    const delay = /^\d+(\.\d+)?$/.test(value) ? Number(value) * 1000 : Date.parse(value) - now;
    return Number.isFinite(delay) ? Math.max(0, delay) : 0;
}
export async function fetchWithTimeout(url: string, init: RequestInit = {}, timeoutMs = 30000) {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    let timedOut = false;
    if (init.signal?.aborted) cancel();
    else init.signal?.addEventListener("abort", cancel, { once: true });
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
    try {
        return await fetch(url, { cache: "no-store", ...init, signal: controller.signal });
    } catch (error: any) {
        if (init.signal?.aborted) throw error;
        const timeout = timedOut || ["TimeoutError", "AbortError"].includes(error?.name);
        const readOnly = !init.method || ["GET", "HEAD"].includes(init.method.toUpperCase());
        const timeoutMessage = readOnly
            ? "The server took too long to load this data. Please try loading it again. This read did not save any changes."
            : "The server took too long to respond. Your request may have been saved. Check its status before repeating this action.";
        throw new ApiError(timeout ? timeoutMessage : "Could not reach admissions. Check your connection and try again.", 0, timeout ? "REQUEST_TIMEOUT" : "NETWORK_ERROR");
    } finally {
        clearTimeout(timer);
        init.signal?.removeEventListener("abort", cancel);
    }
}
export async function readJson(response: Response, readOnly = false) {
    let data: any;
    try { data = await response.json(); }
    catch {
        const reference = response.headers.get("X-Request-ID") || response.headers.get("X-Vercel-ID") || undefined;
        const message = readOnly
            ? `Could not load admissions data (HTTP ${response.status || 502}). Reload this page. No changes were saved by this request.`
            : `Admissions returned an unreadable response (HTTP ${response.status || 502}). Your request may have been saved. Use Resolve pending submission before repeating it.`;
        throw new ApiError(message, response.status || 502, "INVALID_RESPONSE", reference);
    }
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new ApiError("Admissions returned an invalid response. Please try again later.", response.status, "INVALID_RESPONSE");
    return data;
}
export function responseError(response: Response, data: any) {
    return new ApiError(data.message || "Could not complete this request.", response.status, data.code, data.requestId || response.headers.get("X-Request-ID") || undefined, data.fieldErrors || data.errors, data.retryable === true);
}
/** Legacy callers can continue reading .json(); failures always reach their catch handler. */
export async function apiResponse(url: string, init: RequestInit = {}) {
    const readOnly = !init.method || ["GET", "HEAD"].includes(init.method.toUpperCase());
    for (let attempt = 0; ; attempt++) {
        const response = await fetchWithTimeout(url, init);
        let data: any;
        try { data = await readJson(response.clone(), readOnly); }
        catch (error) {
            if (readOnly && attempt === 0 && error instanceof ApiError && error.code === "INVALID_RESPONSE" && !init.signal?.aborted) continue;
            throw error;
        }
        if (!response.ok || data.success === false) {
            if (response.status === 401 && data.code === "SESSION_REQUIRED" && typeof window !== "undefined" && !url.startsWith("/api/auth/")) window.dispatchEvent(new Event("admissions:session-expired"));
            throw responseError(response, data);
        }
        return response;
    }
}
export async function api(url: string, body?: any, method = "POST", signal?: AbortSignal) {
    const response = await apiResponse(url, { ...(body === undefined ? {} : { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), signal });
    return readJson(response, body === undefined || ["GET", "HEAD"].includes(method.toUpperCase()));
}
