import { useState, useSyncExternalStore } from 'react'
import { isInstalled } from './notify'
import { SITE_NAME } from './site'

type InstallPrompt = Event & { prompt: () => Promise<unknown> }

let offer: InstallPrompt | null = null
const listeners = new Set<() => void>()
const set = (next: InstallPrompt | null) => {
  offer = next
  for (const listener of listeners) listener()
}
// The browser makes this offer once, early, so it has to be caught before the page is drawn.
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault()
  set(e as InstallPrompt)
})
window.addEventListener('appinstalled', () => set(null))

const watch = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
const isIphone = /iPhone|iPad/.test(navigator.userAgent)

/** Only there when this browser can really install the site. */
export function InstallButton() {
  const ready = useSyncExternalStore(watch, () => offer)
  const [told, setTold] = useState(false)
  if (isInstalled() || (!ready && !isIphone)) return null
  if (told) return <span role="status">Tap Share, then “Add to Home Screen”.</span>
  return (
    <button
      type="button"
      className="plain"
      onClick={() => {
        if (!ready) return setTold(true)
        // An offer can only be used once.
        ready.prompt()
        set(null)
      }}
    >
      Install {SITE_NAME}
    </button>
  )
}
