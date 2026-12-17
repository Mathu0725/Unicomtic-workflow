"use client";
import { useState } from "react";
import { pendingPayload, resolveSavedSubmission, submitRequest } from "@/lib/client/submit";
import { readJson, responseError } from "@/lib/client/api";
export default function SubmissionRecovery({ url, show, onResolved, actionClassName = "text-blue-800" }: { url: string; show: boolean; onResolved: (data: any) => void; actionClassName?: string }) {
    const [busy, setBusy] = useState(false), [error, setError] = useState(""), [canRetry, setCanRetry] = useState(false);
    const emailBatch = url === "/api/admin/email/manual";
    if (!show || pendingPayload(url) === undefined) return null;
    const resolve = async (retry = false) => {
        setBusy(true); setError(""); setCanRetry(false);
        try {
            const response = emailBatch && !retry ? await resolveSavedSubmission(url) : await submitRequest(url, pendingPayload(url));
            if (!response) { setCanRetry(true); setError("No saved batch receipt is available yet. Check again, or retry the original request with the same retry key."); return; }
            const data = await readJson(response);
            if (!response.ok || data.success === false) throw responseError(response, data);
            onResolved(data);
        }
        catch (e: any) { setError(e.message); }
        finally { setBusy(false); }
    };
    return <div className="my-4 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm space-y-2" role="status"><p>{emailBatch ? "The email batch may already be saved. Check its saved status before sending again." : "The earlier submission has an unknown outcome. Resolve it using the original answers and retry key before making another submission."}</p><button type="button" disabled={busy} className={`font-semibold underline ${actionClassName}`} onClick={() => void resolve()}>{busy ? "Checking original submission…" : emailBatch ? "Check saved email batch" : "Resolve pending submission"}</button>{emailBatch && canRetry && <button type="button" disabled={busy} className={`ml-4 font-semibold underline ${actionClassName}`} onClick={() => void resolve(true)}>Retry original email request</button>}{error && <p role="alert">{error}</p>}</div>;
}
