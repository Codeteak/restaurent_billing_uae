import { formatInTimeZone, toZonedTime } from "date-fns-tz";

export const APP_TZ = process.env.APP_TZ || "Asia/Dubai";

export function dubaiNow(date: Date = new Date()): Date {
  return toZonedTime(date, APP_TZ);
}

/**
 * The shop's BUSINESS DAY runs 05:00 → 05:00 (Dubai). The shop is open about
 * 3 PM – 3 AM, so a 1 AM bill belongs to the evening before: same day key,
 * invoice prefix, token sequence, daily report and closing report.
 *
 * Every "day" helper below works on business days, not calendar midnight.
 * `formatDubai` still prints the real clock time.
 */
export const BUSINESS_DAY_START_HOUR = 5;
const DAY_MS = 24 * 60 * 60 * 1000;
const START_SHIFT_MS = BUSINESS_DAY_START_HOUR * 60 * 60 * 1000;
/** Asia/Dubai is UTC+4 all year (no DST). */
const DUBAI_UTC_OFFSET_H = 4;

/** Business day of an instant as `yyyyMMdd` (01:30 on the 15th → the 14th). */
export function dubaiDateKey(date: Date = new Date()): string {
  return formatInTimeZone(new Date(date.getTime() - START_SHIFT_MS), APP_TZ, "yyyyMMdd");
}

export function formatDubai(date: Date, pattern = "dd MMM yyyy, HH:mm"): string {
  return formatInTimeZone(date, APP_TZ, pattern);
}

/** 05:00 Dubai on business date y-m-d, as a UTC instant. */
function businessStart(y: number, m: number, d: number): Date {
  return new Date(Date.UTC(y, m - 1, d, BUSINESS_DAY_START_HOUR - DUBAI_UTC_OFFSET_H, 0, 0, 0));
}

/** Start (05:00 Dubai) of the business day containing `date`. */
export function startOfDubaiDay(date: Date = new Date()): Date {
  const key = dubaiDateKey(date);
  return businessStart(Number(key.slice(0, 4)), Number(key.slice(4, 6)), Number(key.slice(6, 8)));
}

/** Last millisecond (04:59:59.999 next morning) of the business day containing `date`. */
export function endOfDubaiDay(date: Date = new Date()): Date {
  return new Date(startOfDubaiDay(date).getTime() + DAY_MS - 1);
}

export function dubaiDayRange(from: Date, to: Date): { start: Date; end: Date } {
  return { start: startOfDubaiDay(from), end: endOfDubaiDay(to) };
}

/** `YYYY-MM-DD` business date → an instant inside that business day (its 05:00 start). */
export function parseDubaiDateInput(ymd: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd.trim());
  if (!m) return new Date();
  return businessStart(Number(m[1]), Number(m[2]), Number(m[3]));
}

/** Business date as `YYYY-MM-DD` (for date inputs and "today"). */
export function dubaiYmd(date: Date = new Date()): string {
  const k = dubaiDateKey(date);
  return `${k.slice(0, 4)}-${k.slice(4, 6)}-${k.slice(6, 8)}`;
}

/** Same time of day `days` business days later (start of that business day). */
export function addDubaiDays(date: Date, days: number): Date {
  return new Date(startOfDubaiDay(date).getTime() + days * DAY_MS);
}

/** First business day of the current month (05:00 on the 1st). */
export function startOfDubaiMonth(date: Date = new Date()): Date {
  const k = dubaiDateKey(date);
  return businessStart(Number(k.slice(0, 4)), Number(k.slice(4, 6)), 1);
}

/** "Sun 14 Dec 2026" for a `yyyyMMdd` business date key. */
export function formatBusinessDate(key: string): string {
  const d = new Date(Date.UTC(Number(key.slice(0, 4)), Number(key.slice(4, 6)) - 1, Number(key.slice(6, 8)), 12));
  return formatInTimeZone(d, "UTC", "EEE dd MMM yyyy");
}

/** SQL expression for the business date key of a timestamp column (keep in step with dubaiDateKey). */
export const BUSINESS_DAY_SQL_INTERVAL = `${BUSINESS_DAY_START_HOUR} hours`;
