const colomboDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Colombo", year: "numeric", month: "2-digit", day: "2-digit",
});

export function inDateRange(timestamp: string | undefined | null, from: string, to: string) {
  if (!from && !to) return true;
  if (!timestamp) return false;
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return false;
  const parts = Object.fromEntries(colomboDate.formatToParts(date).map(part => [part.type, part.value]));
  const day = `${parts.year}-${parts.month}-${parts.day}`;
  return (!from || day >= from) && (!to || day <= to);
}

export function newestFirst(a: string | undefined | null, b: string | undefined | null) {
  const first = a ? Date.parse(a) : NaN;
  const second = b ? Date.parse(b) : NaN;
  return (Number.isFinite(second) ? second : -Infinity) - (Number.isFinite(first) ? first : -Infinity) || 0;
}
