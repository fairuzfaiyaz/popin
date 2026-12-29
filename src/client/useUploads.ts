import { useCallback, useEffect, useRef, useState } from 'react'
import { LIMITS } from '../shared/protocol'
import { ApiError, api } from './api'

export type Upload = { key: number; name: string; size: number; sent: number; problem?: string }

const PARALLEL = 3
const TRIES = 4
let nextKey = 1

/** Sends files in pieces, a few at a time, retrying a piece rather than the whole file. */
export function useUploads(roomId: string) {
  const [uploads, setUploads] = useState<Upload[]>([])
  const stops = useRef(new Map<number, AbortController>())

  // Leaving the room stops what was still on its way.
  useEffect(() => {
    const running = stops.current
    return () => {
      for (const stop of running.values()) stop.abort()
    }
  }, [])

  const add = useCallback(
    (files: Iterable<File>) => {
      for (const file of files) {
        const key = nextKey++
        const patch = (change: Partial<Upload>) =>
          setUploads((all) => all.map((u) => (u.key === key ? { ...u, ...change } : u)))
        const tooBig = file.size > LIMITS.fileBytes && 'Files can be up to 100 MB.'
        const problem = tooBig || (file.size === 0 && 'This file is empty.') || undefined
        setUploads((all) => [...all, { key, name: file.name, size: file.size, sent: 0, problem }])
        if (problem) continue
        const stop = new AbortController()
        stops.current.set(key, stop)
        sendFile(roomId, file, stop.signal, (sent) => patch({ sent }))
          .then(() => setUploads((all) => all.filter((u) => u.key !== key)))
          .catch((error: Error) => {
            if (!stop.signal.aborted) patch({ problem: error.message })
          })
          .finally(() => stops.current.delete(key))
      }
    },
    [roomId],
  )

  const cancel = useCallback((key: number) => {
    stops.current.get(key)?.abort()
    setUploads((all) => all.filter((u) => u.key !== key))
  }, [])

  return { uploads, add, cancel }
}

async function sendFile(roomId: string, file: File, signal: AbortSignal, onProgress: (sent: number) => void) {
  const base = `/rooms/${roomId}/files`
  const { id } = await api<{ id: string }>(base, {
    method: 'POST',
    signal,
    body: { name: file.name || 'file', type: file.type, size: file.size },
  })
  try {
    const parts = Math.ceil(file.size / LIMITS.partBytes)
    let next = 0
    let sent = 0
    const worker = async () => {
      while (next < parts) {
        const n = next++
        const part = file.slice(n * LIMITS.partBytes, (n + 1) * LIMITS.partBytes)
        await retry(() => api(`${base}/${id}/parts/${n}`, { method: 'PUT', body: part, signal }), signal)
        sent += part.size
        onProgress(sent)
      }
    }
    await Promise.all(Array.from({ length: PARALLEL }, worker))
    await retry(() => api(`${base}/${id}/finish`, { method: 'POST', signal }), signal)
  } catch (error) {
    // Frees the space at once instead of waiting for the room to tidy up.
    api(`${base}/${id}`, { method: 'DELETE' }).catch(() => {})
    throw error
  }
}

async function retry<T>(task: () => Promise<T>, signal: AbortSignal): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await task()
    } catch (error) {
      const temporary = error instanceof ApiError && ['offline', 'server'].includes(error.code)
      if (!temporary || signal.aborted || attempt === TRIES) throw error
      await new Promise((done) => setTimeout(done, 500 * 2 ** attempt))
    }
  }
}
