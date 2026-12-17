const colomboDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Colombo", year: "numeric", month: "2-digit", day: "2-digit",
});

export function colomboCalendarDay(value: string | number | Date) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  const parts = Object.fromEntries(colomboDate.formatToParts(date).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function inDateRange(timestamp: string | undefined | null, from: string, to: string) {
  if (!from && !to) return true;
  if (!timestamp) return false;
  const day = colomboCalendarDay(timestamp);
  if (!day) return false;
  return (!from || day >= from) && (!to || day <= to);
}

export function newestFirst(a: string | undefined | null, b: string | undefined | null) {
  const first = a ? Date.parse(a) : NaN;
  const second = b ? Date.parse(b) : NaN;
  return (Number.isFinite(second) ? second : -Infinity) - (Number.isFinite(first) ? first : -Infinity) || 0;
}
