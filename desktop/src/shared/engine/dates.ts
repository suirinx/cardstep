// Pure calendar helpers on `YYYY-MM-DD` / `YYYY-MM` strings (UTC day arithmetic, no time zones).

export interface YearMonth {
  year: number
  month: number // 1..12
}

const DAY_MS = 86_400_000

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
}

export function daysInMonth(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28
  return [4, 6, 9, 11].includes(month) ? 30 : 31
}

export function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n)
}

export function formatYm(ym: YearMonth): string {
  return `${ym.year}-${pad2(ym.month)}`
}

export function formatDate(year: number, month: number, day: number): string {
  return `${year}-${pad2(month)}-${pad2(day)}`
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const YM_RE = /^(\d{4})-(\d{2})$/

export function isValidIsoDate(value: string): boolean {
  const m = DATE_RE.exec(value)
  if (!m) return false
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  return mo >= 1 && mo <= 12 && d >= 1 && d <= daysInMonth(y, mo)
}

export function isValidYm(value: string): boolean {
  const m = YM_RE.exec(value)
  if (!m) return false
  const mo = Number(m[2])
  return mo >= 1 && mo <= 12
}

export function parseDate(value: string): { year: number; month: number; day: number } {
  const m = DATE_RE.exec(value)
  if (!m || !isValidIsoDate(value)) throw new Error(`Invalid date: ${value}`)
  return { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) }
}

export function parseYm(value: string): YearMonth {
  const m = YM_RE.exec(value)
  if (!m || !isValidYm(value)) throw new Error(`Invalid year-month: ${value}`)
  return { year: Number(m[1]), month: Number(m[2]) }
}

export function ymOf(date: string): YearMonth {
  const { year, month } = parseDate(date)
  return { year, month }
}

export function addMonths(ym: YearMonth, delta: number): YearMonth {
  const zeroBased = ym.year * 12 + (ym.month - 1) + delta
  return { year: Math.floor(zeroBased / 12), month: (zeroBased % 12 + 12) % 12 + 1 }
}

export function compareYm(a: YearMonth, b: YearMonth): number {
  return a.year * 12 + a.month - (b.year * 12 + b.month)
}

/** Month-end clamping: day 31 in Feb -> 28/29, in Apr/Jun/Sep/Nov -> 30. */
export function clampDay(ym: YearMonth, day: number): number {
  return Math.min(Math.max(1, Math.trunc(day)), daysInMonth(ym.year, ym.month))
}

export function clampedDate(ym: YearMonth, day: number): string {
  return formatDate(ym.year, ym.month, clampDay(ym, day))
}

export function toDayNumber(date: string): number {
  const { year, month, day } = parseDate(date)
  return Math.round(Date.UTC(year, month - 1, day) / DAY_MS)
}

export function fromDayNumber(dayNumber: number): string {
  const d = new Date(dayNumber * DAY_MS)
  return formatDate(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate())
}

/** Whole days from `from` to `to` (positive when `to` is later). */
export function diffDays(from: string, to: string): number {
  return toDayNumber(to) - toDayNumber(from)
}

export function addDays(date: string, delta: number): string {
  return fromDayNumber(toDayNumber(date) + delta)
}

/** Adds whole years keeping month/day, clamping Feb 29 to Feb 28 in common years. */
export function addYears(date: string, delta: number): string {
  const { year, month, day } = parseDate(date)
  const ym = { year: year + delta, month }
  return clampedDate(ym, day)
}

/** Local calendar date of `now` in the host time zone. */
export function localToday(now: Date = new Date()): string {
  return formatDate(now.getFullYear(), now.getMonth() + 1, now.getDate())
}

/** Canonical sync timestamp `YYYY-MM-DDTHH:mm:ss.SSSZ` (always 3 ms digits, UTC). */
export function isoTimestamp(now: Date = new Date()): string {
  return now.toISOString()
}

export const TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
