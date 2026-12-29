import { useCallback, useEffect, useState } from 'react'
import type { PushTarget } from '../shared/protocol'
import { api } from './api'

/** Notifications are off until someone turns them on, and then stay on for every room they enter. */
const WANTED = 'notify'
const isIphone = /iPhone|iPad/.test(navigator.userAgent)
const canNotify = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window

export const isInstalled = () =>
  matchMedia('(display-mode: standalone)').matches ||
  (navigator as { standalone?: boolean }).standalone === true

const wanted = () => localStorage.getItem(WANTED) === 'on' && Notification.permission === 'granted'

async function subscription(): Promise<PushTarget> {
  const { key } = await api<{ key: string }>('/push-key')
  await navigator.serviceWorker.register('/sw.js')
  const { pushManager } = await navigator.serviceWorker.ready
  const make = () => pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
  const made = await make().catch(async (error: unknown) => {
    // One left over from an older site key can never work again, so replace it.
    const old = await pushManager.getSubscription()
    if (!old) throw error
    await old.unsubscribe()
    return make()
  })
  const { endpoint, keys } = made.toJSON()
  return { endpoint: endpoint!, p256dh: keys!.p256dh!, auth: keys!.auth! }
}

async function silence(path: string): Promise<void> {
  const worker = await navigator.serviceWorker.getRegistration()
  const endpoint = (await worker?.pushManager.getSubscription())?.endpoint
  if (endpoint) await api(path, { method: 'DELETE', body: { endpoint } })
}

/** Leaving a room also stops its notifications. */
export function quietRoom(id: string): void {
  if (canNotify && wanted()) silence(`/rooms/${id}/push`).catch(() => {})
}

/** A switch for one place that can notify: a room, or the admin page. */
export function useNotify(path: string, remember: boolean) {
  const store = remember ? WANTED : `${WANTED}-admin`
  const [on, setOn] = useState(
    () => canNotify && localStorage.getItem(store) === 'on' && Notification.permission === 'granted',
  )
  const [problem, setProblem] = useState('')

  const enable = useCallback(async () => {
    try {
      await api(path, { method: 'POST', body: await subscription() })
      setProblem('')
    } catch (error) {
      console.warn(error)
      setOn(false)
      setProblem('This browser would not turn them on.')
    }
  }, [path])

  // Turned on in an earlier room, or the browser has renewed its address since.
  useEffect(() => {
    if (on) enable()
  }, [on, enable])

  const turn = async (next: boolean) => {
    if (!next) {
      localStorage.removeItem(store)
      setOn(false)
      await silence(path).catch(() => {})
      // With nothing left that wants them, rooms entered earlier go quiet too.
      if (localStorage.getItem(WANTED) || localStorage.getItem(`${WANTED}-admin`)) return
      const worker = await navigator.serviceWorker.getRegistration()
      await (await worker?.pushManager.getSubscription())?.unsubscribe()
      return
    }
    if ((await Notification.requestPermission()) !== 'granted') {
      return setProblem('They are blocked for this site in your browser settings.')
    }
    localStorage.setItem(store, 'on')
    setOn(true)
  }

  const hint = !canNotify && isIphone ? 'On an iPhone, add Popin to your Home Screen first.' : ''
  return { possible: canNotify, on, turn, hint: problem || hint }
}
