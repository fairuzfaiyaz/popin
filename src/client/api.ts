import type { ErrorCode, Failure } from '../shared/protocol'

export class ApiError extends Error {
  constructor(
    readonly code: ErrorCode | 'offline' | 'server',
    readonly retryAt?: number,
  ) {
    super(explain(code, retryAt))
  }
}

export async function api<T>(
  path: string,
  init: { method?: string; body?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  const isBlob = init.body instanceof Blob
  let response: Response
  try {
    response = await fetch(`/api${path}`, {
      method: init.method ?? 'GET',
      signal: init.signal,
      headers: init.body && !isBlob ? { 'Content-Type': 'application/json' } : {},
      body: isBlob ? (init.body as Blob) : init.body === undefined ? undefined : JSON.stringify(init.body),
    })
  } catch (error) {
    if (init.signal?.aborted) throw error
    throw new ApiError('offline')
  }
  const data = await response.json().catch(() => null)
  if (response.ok) return data as T
  const failure = data as Failure | null
  throw new ApiError(failure?.error ?? 'server', failure?.retryAt)
}

function explain(code: ApiError['code'], retryAt?: number): string {
  const wait = retryAt ? ` Try again in ${minutes(retryAt - Date.now())}.` : ''
  switch (code) {
    case 'not-found':
      return 'No room has that number. It may have closed already.'
    case 'locked':
      return 'This room is locked. Ask the person who opened it to let you in.'
    case 'full':
      return 'This room is full.'
    case 'too-many-tries':
      return `Too many wrong tries.${wait}`
    case 'too-many-rooms':
      return `You have opened a lot of rooms.${wait}`
    case 'too-many-reports':
      return `You have sent a lot of reports.${wait}`
    case 'site-full':
      return 'Every room is taken right now. Try again in a few minutes.'
    case 'paused':
      return 'New rooms are paused for now. You can still join one.'
    case 'blocked':
      return 'You have been blocked from this site for a day.'
    case 'no-space':
      return 'There is no space left for this file. Delete an older one first.'
    case 'signed-out':
      return 'You are no longer signed in.'
    case 'wrong-password':
      return 'That password is not right.'
    case 'offline':
      return 'No connection. Check your internet and try again.'
    default:
      return 'Something went wrong on our side. Try again.'
  }
}

function minutes(ms: number): string {
  const n = Math.max(1, Math.ceil(ms / 60_000))
  if (n > 90) return `${Math.ceil(n / 60)} hours`
  return n === 1 ? 'a minute' : `${n} minutes`
}
