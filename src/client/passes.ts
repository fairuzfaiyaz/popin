import type { Joined } from '../shared/protocol'

/**
 * Remembers which rooms this browser has entered, so a refresh goes straight back
 * in. The secret itself is an HttpOnly cookie that scripts cannot read.
 */
const STORE = 'passes'

function read(): Joined[] {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE) ?? '[]')
    return Array.isArray(saved) ? saved : []
  } catch {
    return []
  }
}

export const findPass = (pin: string) => read().find((pass) => pass.pin === pin)
export const findPassByKey = (key: string) => read().find((pass) => pass.key === key)

export function savePass(pass: Joined): void {
  localStorage.setItem(
    STORE,
    JSON.stringify([pass, ...read().filter((p) => p.pin !== pass.pin)].slice(0, 20)),
  )
}

export function dropPass(pin: string): void {
  localStorage.setItem(STORE, JSON.stringify(read().filter((pass) => pass.pin !== pin)))
}
