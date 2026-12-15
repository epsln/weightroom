/** Calendar helpers on ISO `YYYY-MM-DD` dates (local calendar days, computed in UTC). */
import { addDays } from './estimate'

const parse = (iso: string) => new Date(`${iso.slice(0, 10)}T00:00:00Z`)
const fmt = (d: Date) => d.toISOString().slice(0, 10)

/** Monday = 0 ... Sunday = 6, like Python's `date.weekday()`. */
export function weekday(iso: string): number {
  return (parse(iso).getUTCDay() + 6) % 7
}

export function mondayOf(iso: string): string {
  return addDays(iso, -weekday(iso))
}

export function isoCalendar(iso: string): { year: number; week: number } {
  // The ISO year is the year of the week's Thursday.
  const thursday = parse(addDays(iso, 3 - weekday(iso)))
  const year = thursday.getUTCFullYear()
  const jan1 = Date.UTC(year, 0, 1)
  return { year, week: Math.floor((thursday.getTime() - jan1) / 86_400_000 / 7) + 1 }
}

/** Monday of ISO week `week` of `year`. */
export function fromIsoCalendar(year: number, week: number): string {
  const jan4 = fmt(new Date(Date.UTC(year, 0, 4)))
  return addDays(mondayOf(jan4), (week - 1) * 7)
}

/** Today on the phone's calendar. */
export function todayLocal(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`
}
