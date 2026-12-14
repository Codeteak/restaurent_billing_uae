"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ActivityEntry, ActivityFilter, ActivityKind } from "@/lib/audit/describe";
import { getJson } from "@/lib/api/client";
import { addDubaiDays, dubaiYmd } from "@/lib/timezone";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ListSkeleton } from "@/components/pos/PageSkeleton";

type Page = {
  entries: ActivityEntry[];
  nextCursor: string | null;
  users: Array<{ id: string; name: string; role: string }>;
};

const FILTERS: Array<{ id: ActivityFilter; label: string }> = [
  { id: "all", label: "Everything" },
  { id: "logins", label: "Logins" },
  { id: "edits", label: "Bill changes" },
  { id: "voids", label: "Cancelled bills" },
  { id: "returns", label: "Returns" },
  { id: "discounts", label: "Discounts" },
  { id: "sessions", label: "Sessions & cash" },
];

const KIND_STYLE: Record<ActivityKind, string> = {
  login: "bg-sky-100 text-sky-900",
  failed: "bg-orange-100 text-orange-900",
  switch: "bg-sky-100 text-sky-900",
  logout: "bg-slate-100 text-slate-700",
  edit: "bg-amber-100 text-amber-900",
  void: "bg-red-100 text-red-900",
  return: "bg-violet-100 text-violet-900",
  discount: "bg-emerald-100 text-emerald-900",
  session: "bg-teal-100 text-teal-900",
};

/** Admin: who did what and when (shop time), in plain English. */
export function ActivityClient() {
  const today = dubaiYmd();
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [type, setType] = useState<ActivityFilter>("all");
  const [userId, setUserId] = useState("");
  const [entries, setEntries] = useState<ActivityEntry[]>([]);
  const [users, setUsers] = useState<Page["users"]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef(0);

  const params = useCallback(
    (cursor?: string | null) => ({ from, to, type, userId: userId || null, cursor: cursor ?? null }),
    [from, to, type, userId]
  );

  useEffect(() => {
    const id = ++requestId.current;
    getJson<Page>("/api/activity", params(), { fresh: true })
      .then((res) => {
        if (id !== requestId.current) return;
        setEntries(res.entries);
        setUsers(res.users);
        setNextCursor(res.nextCursor);
        setError(null);
      })
      .catch((e) => {
        if (id !== requestId.current) return;
        setError(e instanceof Error ? e.message : "Could not load activity");
        setEntries([]);
        setNextCursor(null);
      })
      .finally(() => {
        if (id === requestId.current) setLoading(false);
      });
  }, [params]);

  const changeFilter = (fn: () => void) => {
    setLoading(true);
    fn();
  };

  const loadMore = async () => {
    if (!nextCursor) return;
    setLoadingMore(true);
    try {
      const res = await getJson<Page>("/api/activity", params(nextCursor), { fresh: true });
      setEntries((prev) => [...prev, ...res.entries]);
      setNextCursor(res.nextCursor);
    } catch {
      setError("Could not load more — try again");
    } finally {
      setLoadingMore(false);
    }
  };

  const yesterday = dubaiYmd(addDubaiDays(new Date(), -1));

  return (
    <div className="p-3 sm:p-4 space-y-3 overflow-y-auto min-h-0 flex-1">
      <div>
        <h1 className="text-xl font-semibold">Activity log</h1>
        <p className="text-sm text-muted-foreground">
          Who logged in, who changed a bill, who cancelled a bill and who returned items. Times are shop time.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant={from === today && to === today ? "default" : "outline"}
          className="h-10"
          onClick={() => changeFilter(() => (setFrom(today), setTo(today)))}
        >
          Today
        </Button>
        <Button
          variant={from === yesterday && to === yesterday ? "default" : "outline"}
          className="h-10"
          onClick={() => changeFilter(() => (setFrom(yesterday), setTo(yesterday)))}
        >
          Yesterday
        </Button>
        <label className="flex items-center gap-1 text-sm">
          From
          <Input
            type="date"
            className="h-10 w-[150px]"
            value={from}
            max={today}
            onChange={(e) => e.target.value && changeFilter(() => setFrom(e.target.value))}
          />
        </label>
        <label className="flex items-center gap-1 text-sm">
          To
          <Input
            type="date"
            className="h-10 w-[150px]"
            value={to}
            max={today}
            onChange={(e) => e.target.value && changeFilter(() => setTo(e.target.value))}
          />
        </label>
        <select
          className="h-10 rounded-md border bg-white px-2 text-sm"
          value={userId}
          onChange={(e) => changeFilter(() => setUserId(e.target.value))}
          aria-label="Person"
        >
          <option value="">Everyone</option>
          {users.map((u) => (
            <option key={u.id} value={u.id}>
              {u.name} ({u.role === "ADMIN" ? "Admin" : "Cashier"})
            </option>
          ))}
        </select>
      </div>

      <div className="flex flex-wrap gap-1.5">
        {FILTERS.map((f) => (
          <Button
            key={f.id}
            variant={type === f.id ? "default" : "outline"}
            className="h-9 text-xs"
            onClick={() => changeFilter(() => setType(f.id))}
          >
            {f.label}
          </Button>
        ))}
      </div>

      {error && (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      )}

      {loading ? (
        <ListSkeleton rows={6} />
      ) : entries.length === 0 && !error ? (
        <p className="text-center text-muted-foreground py-12">Nothing happened in this period.</p>
      ) : (
        <ul className="space-y-2">
          {entries.map((e) => (
            <li key={e.id} className="rounded-lg border bg-white p-3">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className={cn("rounded px-1.5 py-0.5 font-semibold", KIND_STYLE[e.kind])}>{e.title}</span>
                <span className="text-muted-foreground tabular-nums">{e.timeLabel}</span>
                <span className="text-muted-foreground">
                  · {e.who}
                  {e.role ? ` (${e.role})` : ""}
                </span>
              </div>
              <p className="mt-1 text-sm">{e.summary}</p>
              {e.details.length > 0 && (
                <ul className="mt-1 list-disc ps-5 text-sm text-slate-700 space-y-0.5">
                  {e.details.map((d, i) => (
                    <li key={i}>{d}</li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}

      {nextCursor && !loading && (
        <div className="flex justify-center">
          <Button variant="outline" className="h-11" disabled={loadingMore} onClick={loadMore}>
            {loadingMore ? "Loading…" : "Show older"}
          </Button>
        </div>
      )}
    </div>
  );
}
