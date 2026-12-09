import { NextResponse } from "next/server";

/** Short private cache: dedupes rapid tab flips; clients guard against stale overwrites. */
export const READ_CACHE_CONTROL = "private, max-age=5, stale-while-revalidate=30";

type Timings = { name: string; dur: number }[];

/** Measure one server phase for the `Server-Timing` header. */
export async function timed<T>(timings: Timings, name: string, fn: () => Promise<T>): Promise<T> {
  const t0 = performance.now();
  try {
    return await fn();
  } finally {
    timings.push({ name, dur: performance.now() - t0 });
  }
}

function serverTimingHeader(timings: Timings, totalMs: number): string {
  return [...timings, { name: "total", dur: totalMs }]
    .map((t) => `${t.name};dur=${t.dur.toFixed(1)}`)
    .join(", ");
}

function statusForError(e: unknown): { status: number; error: string } {
  const message = e instanceof Error ? e.message : "Request failed";
  if (message === "UNAUTHORIZED") return { status: 401, error: "Unauthorized" };
  if (message === "FORBIDDEN") return { status: 403, error: "Forbidden" };
  if (/invalid|cannot exceed|range/i.test(message)) return { status: 400, error: message };
  return { status: 500, error: "Request failed" };
}

/**
 * Wrap a read-only GET handler: JSON body, private short cache,
 * `Server-Timing` (db vs total) and auth error → 401/403 mapping.
 */
export async function jsonRead<T>(
  run: (timings: Timings) => Promise<T | null>,
  opts?: { notFound?: string }
): Promise<NextResponse> {
  const started = performance.now();
  const timings: Timings = [];
  try {
    const data = await run(timings);
    const total = performance.now() - started;
    if (data === null) {
      return NextResponse.json(
        { error: opts?.notFound ?? "Not found" },
        {
          status: 404,
          headers: { "Server-Timing": serverTimingHeader(timings, total), "Cache-Control": "no-store" },
        }
      );
    }
    return NextResponse.json(data, {
      headers: {
        "Cache-Control": READ_CACHE_CONTROL,
        "Server-Timing": serverTimingHeader(timings, total),
      },
    });
  } catch (e) {
    const { status, error } = statusForError(e);
    return NextResponse.json(
      { error },
      {
        status,
        headers: {
          "Cache-Control": "no-store",
          "Server-Timing": serverTimingHeader(timings, performance.now() - started),
        },
      }
    );
  }
}
