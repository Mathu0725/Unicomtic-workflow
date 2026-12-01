"use client";

export default function DateRangeFilter({ label, from, to, onChange }: {
  label: string; from: string; to: string; onChange: (from: string, to: string) => void;
}) {
  const input = "mt-1 block w-full min-w-0 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm";
  return <fieldset className="min-w-0 rounded-xl border border-slate-200 bg-white p-3">
    <legend className="px-1 text-xs font-semibold text-slate-700">{label} (Sri Lanka time)</legend>
    <div className="flex flex-wrap items-end gap-3">
      <label className="w-full min-w-0 text-xs font-semibold sm:w-auto sm:flex-1">From
        <input className={input} type="date" value={from} max={to || undefined} onChange={event => onChange(event.target.value, to)} />
      </label>
      <label className="w-full min-w-0 text-xs font-semibold sm:w-auto sm:flex-1">To
        <input className={input} type="date" value={to} min={from || undefined} onChange={event => onChange(from, event.target.value)} />
      </label>
      {(from || to) && <button type="button" className="min-h-10 rounded-lg px-2 text-xs font-semibold text-blue-700 underline" onClick={() => onChange("", "")}>Clear dates</button>}
    </div>
  </fieldset>;
}
