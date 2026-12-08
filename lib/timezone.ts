import { formatInTimeZone, toZonedTime } from "date-fns-tz";

export const APP_TZ = process.env.APP_TZ || "Asia/Dubai";

export function dubaiNow(date: Date = new Date()): Date {
  return toZonedTime(date, APP_TZ);
}

export function dubaiDateKey(date: Date = new Date()): string {
  return formatInTimeZone(date, APP_TZ, "yyyyMMdd");
}

export function formatDubai(date: Date, pattern = "dd MMM yyyy, HH:mm"): string {
  return formatInTimeZone(date, APP_TZ, pattern);
}

export function startOfDubaiDay(date: Date = new Date()): Date {
  const key = dubaiDateKey(date);
  // Construct midnight Dubai as UTC instant
  const y = Number(key.slice(0, 4));
  const m = Number(key.slice(4, 6));
  const d = Number(key.slice(6, 8));
  // Asia/Dubai is UTC+4 year-round
  return new Date(Date.UTC(y, m - 1, d, -4, 0, 0, 0));
}

export function endOfDubaiDay(date: Date = new Date()): Date {
  const start = startOfDubaiDay(date);
  return new Date(start.getTime() + 24 * 60 * 60 * 1000 - 1);
}

export function dubaiDayRange(from: Date, to: Date): { start: Date; end: Date } {
  return { start: startOfDubaiDay(from), end: endOfDubaiDay(to) };
}

/** Parse `YYYY-MM-DD` as a Dubai civil calendar day (not UTC midnight). */
export function parseDubaiDateInput(ymd: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd.trim());
  if (!m) return new Date();
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  return new Date(Date.UTC(y, mo - 1, d, -4, 0, 0, 0));
}

/** Dubai calendar date as `YYYY-MM-DD` for date inputs. */
export function dubaiYmd(date: Date = new Date()): string {
  return formatInTimeZone(date, APP_TZ, "yyyy-MM-dd");
}

/** Previous Dubai calendar day (not wall-clock −24h). */
export function addDubaiDays(date: Date, days: number): Date {
  const start = startOfDubaiDay(date);
  return new Date(start.getTime() + days * 24 * 60 * 60 * 1000);
}

/** First calendar day of the current month in Asia/Dubai. */
export function startOfDubaiMonth(date: Date = new Date()): Date {
  const y = Number(formatInTimeZone(date, APP_TZ, "yyyy"));
  const m = Number(formatInTimeZone(date, APP_TZ, "MM"));
  return new Date(Date.UTC(y, m - 1, 1, -4, 0, 0, 0));
}
