/** A handful of pages needs no routing library: the path is the state. */
const listeners = new Set<() => void>()
const tell = () => {
  for (const listener of listeners) listener()
}

export function watchPath(listener: () => void): () => void {
  listeners.add(listener)
  window.addEventListener('popstate', listener)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('popstate', listener)
  }
}

export function navigate(
  path: string,
  { notice, replace }: { notice?: string; replace?: boolean } = {},
): void {
  history[replace ? 'replaceState' : 'pushState']({ notice }, '', path)
  tell()
}

export const currentNotice = (): string | undefined => history.state?.notice
