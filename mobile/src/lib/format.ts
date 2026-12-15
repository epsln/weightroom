import type { Units } from './api'

export const LB_PER_KG = 2.20462

export const toKg = (v: number, units: Units) => (units === 'lb' ? v / LB_PER_KG : v)
export const fromKg = (kg: number, units: Units) => (units === 'lb' ? kg * LB_PER_KG : kg)

/** kg -> display string rounded to 0.25 kg / 0.5 lb, without trailing zeros. */
export function fmtWeight(kg: number, units: Units): string {
  const step = units === 'lb' ? 0.5 : 0.25
  const v = Math.round(fromKg(kg, units) / step) * step
  return `${Number(v.toFixed(2))}`
}

/** Parse a user-typed number; accepts "," as the decimal separator. */
export function parseNum(s: string): number | null {
  const t = s.trim().replace(',', '.')
  if (!t) return null
  const n = Number(t)
  return Number.isFinite(n) ? n : null
}

export function fmtDuration(sec: number): string {
  const m = Math.floor(sec / 60)
  const s = Math.floor(sec % 60)
  if (m >= 60) return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}`
  return `${m}:${String(s).padStart(2, '0')}`
}

export function fmtDate(iso: string): string {
  return new Date(`${iso.slice(0, 10)}T00:00:00`).toLocaleDateString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  })
}

/** Local wall-clock time with its UTC offset, e.g. 2026-03-02T18:30:00+01:00. */
export function localIso(d: Date): string {
  const pad = (n: number) => String(Math.abs(n)).padStart(2, '0')
  const off = -d.getTimezoneOffset()
  const sign = off >= 0 ? '+' : '-'
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` +
    `${sign}${pad(Math.floor(off / 60))}:${pad(off % 60)}`
  )
}
