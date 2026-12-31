import { stableJson } from "../json";
import { ApiError, fetchWithTimeout, readJson, responseError, retryAfterMs } from "./api";

const pending = new Map<string, { body: string; key: string; unresolved?: boolean }>();
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const manualEmailUrl = "/api/admin/email/manual";
function restore(url: string) {
    if (pending.has(url)) return;
    try {
        const saved = JSON.parse(sessionStorage.getItem(`admissions_retry:${url}`) || "null");
        if (saved?.expires > Date.now() && typeof saved.body === "string" && saved.body.length <= (url === "/api/admin/email/manual" ? 3 * 1024 * 1024 : 128 * 1024) && /^[a-f0-9]{48}$/.test(saved.key)) pending.set(url, { body: saved.body, key: saved.key, unresolved: saved.unresolved === true });
    } catch { }
}
function persist(url: string) {
    const saved = pending.get(url);
    if (saved) try { sessionStorage.setItem(`admissions_retry:${url}`, JSON.stringify({ ...saved, expires: Date.now() + 86400000 })); } catch { }
}

async function retryKey(url: string, body: string) {
    restore(url);
    const previous = pending.get(url);
    if (previous?.body === body) return previous.key;
    if (previous?.unresolved) throw new ApiError("The earlier submission has an unknown outcome. Use Resolve pending submission before editing and submitting again.", 409, "SUBMISSION_UNRESOLVED");
    let fingerprint = "";
    if (globalThis.crypto?.subtle) {
        const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
        fingerprint = Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
    }
    const storageKey = `admissions_retry:${url}`;
    if (fingerprint) {
        try {
            const saved = JSON.parse(sessionStorage.getItem(storageKey) || "null");
            if (saved?.fingerprint === fingerprint && saved.expires > Date.now()) {
                pending.set(url, { body, key: saved.key });
                return saved.key as string;
            }
        } catch { /* Private browsing may disable sessionStorage. */ }
    }
    const key = Array.from(crypto.getRandomValues(new Uint8Array(24)), byte => byte.toString(16).padStart(2, "0")).join("");
    pending.set(url, { body, key });
    if (fingerprint) {
        try { sessionStorage.setItem(storageKey, JSON.stringify({ fingerprint, key, expires: Date.now() + 86400000 })); } catch { }
    }
    return key;
}

/** Read-only recovery: this never submits the original message again. */
export async function resolveSavedSubmission(url: string): Promise<Response | undefined> {
    restore(url);
    const saved = pending.get(url);
    if (url !== manualEmailUrl || !saved?.unresolved) return;
    const response = await fetchWithTimeout(`${url}/status`, { headers: { "Idempotency-Key": saved.key } }, 15000);
    const data = await readJson(response, true);
    if (!response.ok || data.success === false) throw responseError(response, data);
    if (!data.found) return;
    if (data.result?.success !== true || !Number.isInteger(data.status) || data.status < 200 || data.status >= 300)
        throw new ApiError("The saved email receipt could not be read. Check again before sending.", 502, "INVALID_RESPONSE");
    // Do not clear a newer request if the user has changed sessions while checking.
    if (pending.get(url)?.key === saved.key) {
        saved.unresolved = false;
        persist(url);
    }
    return new Response(JSON.stringify(data.result), { status: data.status, headers: { "Content-Type": "application/json", "Idempotency-Replayed": "true" } });
}

export async function submitRequest(url: string, payload: unknown) {
    const body = stableJson(payload), key = await retryKey(url, body);
    if (url === manualEmailUrl && pending.get(url)?.unresolved) {
        const saved = await resolveSavedSubmission(url);
        if (saved) return saved;
    }
    pending.set(url, { body, key, unresolved: true });
    persist(url);
    for (let attempt = 0;; attempt++) {
        try {
            const response = await fetchWithTimeout(url, {
                method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": key }, body,
            });
            let data: any;
            try { data = await response.clone().json(); } catch { }
            if (response.ok && data?.success === true || response.status >= 400 && response.status < 500 && response.status !== 429 && data?.success === false) pending.get(url)!.unresolved = false;
            persist(url);
            if (url === manualEmailUrl) {
                if (pending.get(url)?.unresolved) {
                    const saved = await resolveSavedSubmission(url).catch(() => undefined);
                    if (saved) return saved;
                }
                return response;
            }
            // Only retry responses that confirm the handler did not commit.
            // A proxy 503, unreadable response, or failed connection may hide
            // a completed commit; leave those for explicit recovery.
            const safeToRetry = data?.success === false && data?.retryable === true &&
                (response.status === 429 && data?.code === "RATE_LIMITED" || response.status === 503 && data?.code === "DATABASE_BUSY");
            if (!safeToRetry || attempt >= 3) return response;
            const wait = retryAfterMs(response.headers.get("retry-after"));
            if (wait > 10000) return response;
            await sleep(Math.max(500 * 2 ** attempt, wait) + Math.random() * 300);
        } catch (error) {
            if (url === manualEmailUrl) {
                const saved = await resolveSavedSubmission(url).catch(() => undefined);
                if (saved) return saved;
                throw error;
            }
            throw error;
        }
    }
}
export function pendingPayload(url: string): unknown | undefined {
    restore(url);
    const attempt = pending.get(url);
    return attempt?.unresolved ? JSON.parse(attempt.body) : undefined;
}
