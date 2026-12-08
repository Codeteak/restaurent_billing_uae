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

/** First calendar day of the current month in Asia/Dubai. */
export function startOfDubaiMonth(date: Date = new Date()): Date {
  const y = Number(formatInTimeZone(date, APP_TZ, "yyyy"));
  const m = Number(formatInTimeZone(date, APP_TZ, "MM"));
  return new Date(Date.UTC(y, m - 1, 1, -4, 0, 0, 0));
}
