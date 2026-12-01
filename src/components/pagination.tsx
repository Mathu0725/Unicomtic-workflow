"use client";

import { useEffect, useState } from "react";

const PAGE_SIZE = 25;

export function usePagination<T>(items: T[]) {
  const [requestedPage, setPage] = useState(1);
  const pageCount = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
  const page = Math.min(requestedPage, pageCount);
  useEffect(() => { if (requestedPage > pageCount) setPage(pageCount); }, [requestedPage, pageCount]);
  const start = (page - 1) * PAGE_SIZE;
  return { page, pageCount, total: items.length, start, items: items.slice(start, start + PAGE_SIZE), setPage };
}

export function Pagination({ page, pageCount, total, start, setPage }: {
  page: number; pageCount: number; total: number; start: number; setPage: (page: number) => void;
}) {
  return <nav aria-label="Pagination" className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-4 py-3 text-sm text-slate-600">
    <span aria-live="polite">{total ? `Showing ${start + 1}–${Math.min(start + PAGE_SIZE, total)} of ${total}` : "No records"}</span>
    <div className="flex items-center gap-2">
      <button type="button" className="min-h-10 rounded-lg border border-slate-300 px-3 font-semibold disabled:opacity-40" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
      <span>Page {page} of {pageCount}</span>
      <button type="button" className="min-h-10 rounded-lg border border-slate-300 px-3 font-semibold disabled:opacity-40" disabled={page >= pageCount} onClick={() => setPage(page + 1)}>Next</button>
    </div>
  </nav>;
}
