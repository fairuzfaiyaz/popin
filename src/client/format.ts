import { MB } from '../shared/protocol'

const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
export const time = (at: number) => clock.format(at)

export function bytes(n: number): string {
  if (n >= 1024 * MB) return `${(n / 1024 / MB).toFixed(1)} GB`
  if (n >= MB) return `${(n / MB).toFixed(n >= 10 * MB ? 0 : 1)} MB`
  return n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`
}

export function ago(at: number, now = Date.now()): string {
  const m = Math.floor((now - at) / 60_000)
  if (m < 1) return 'just now'
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`
}

export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
