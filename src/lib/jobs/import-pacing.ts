import type { OutboxJob } from "../data/types";

/** Imported confirmation batches have their own one-minute dispatch limit. */
export function importEmailReadyAt(jobs: OutboxJob[], job: OutboxJob, now: number) {
  const batch = job.payload?.importBatchId;
  if (job.type !== "email" || typeof batch !== "string" || !batch) return now;
  let readyAt = now;
  for (const other of jobs) {
    if (other.type !== "email" || other.payload?.importBatchId !== batch) continue;
    const lastAttempt = Date.parse(other.last_attempt_at || "");
    if (Number.isFinite(lastAttempt)) readyAt = Math.max(readyAt, lastAttempt + 60_000);
    if (other.status === "sending") readyAt = Math.max(readyAt, Date.parse(other.lease_until || "") || now + 120_000);
  }
  return readyAt;
}
