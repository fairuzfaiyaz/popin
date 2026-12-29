import { type ReactNode, useEffect, useRef, useState } from 'react'
import { encode } from 'uqr'
import { toggleTheme } from './theme'

const PATHS = {
  attach:
    'M19 11.500 12.200 18.300a4.300 4.300 0 0 1-6.100-6.100l7.300-7.300a2.900 2.900 0 0 1 4.100 4.100l-7.200 7.200a1.450 1.450 0 0 1-2.050-2.050L14.500 8',
  code: 'm8 7-5 5 5 5M16 7l5 5-5 5M13.500 5l-3 14',
  send: 'M12 19V5M6 11l6-6 6 6',
  close: 'm6 6 12 12M18 6 6 18',
  people:
    'M9 11.500a3.500 3.500 0 1 0 0-7 3.500 3.500 0 0 0 0 7ZM2.500 19.500c.5-3.500 3-5.500 6.500-5.500s6 2 6.500 5.500M16 5a3.200 3.200 0 0 1 0 6.200M18 14.300c2 .7 3.200 2.500 3.500 5.200',
  file: 'M6 3h8l5 5v13H6ZM14 3v5h5',
  trash: 'M4 7h16M9 7V4h6v3M6.500 7l1 13h9l1-13',
  theme:
    'M12 3.500a8.500 8.500 0 1 0 0 17ZM12 3.500a8.500 8.500 0 0 1 0 17M12 8.500h5.500M12 12h8M12 15.500h5.500',
  down: 'M12 5v13M6 12l6 6 6-6',
} as const

export function Icon({ name }: { name: keyof typeof PATHS }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  )
}

export function ThemeButton() {
  return (
    <button type="button" className="theme" title="Switch between light and dark" onClick={toggleTheme}>
      <Icon name="theme" />
      <span className="hidden">Switch between light and dark</span>
    </button>
  )
}

export function Qr({ text, label }: { text: string; label: string }) {
  const { data, size } = encode(text, { ecc: 'M', border: 2 })
  const path = data.flatMap((row, y) => row.map((on, x) => (on ? `M${x} ${y}h1v1h-1z` : ''))).join('')
  return (
    <svg
      className="qr"
      viewBox={`0 0 ${size} ${size}`}
      role="img"
      aria-label={label}
      shapeRendering="crispEdges"
    >
      <path d={path} />
    </svg>
  )
}

export function CopyButton({
  text,
  children,
  className,
}: {
  text: string
  children: ReactNode
  className?: string
}) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const copy = async () => {
    setState(
      await navigator.clipboard.writeText(text).then(
        () => 'copied' as const,
        () => 'failed' as const,
      ),
    )
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setState('idle'), 1600)
  }
  return (
    <button type="button" className={className} onClick={copy}>
      <span aria-live="polite">
        {state === 'idle' ? children : state === 'copied' ? 'Copied' : "Couldn't copy"}
      </span>
    </button>
  )
}

/** A destructive button that asks once, in place, instead of opening a dialog. */
export function ConfirmButton({
  children,
  confirm,
  onConfirm,
  className,
}: {
  children: ReactNode
  confirm: string
  onConfirm: () => void
  className?: string
}) {
  const [asking, setAsking] = useState(false)
  useEffect(() => {
    if (!asking) return
    const timer = setTimeout(() => setAsking(false), 4000)
    return () => clearTimeout(timer)
  }, [asking])
  return (
    <button
      type="button"
      className={`${className ?? ''} ${asking ? 'danger' : ''}`}
      onBlur={() => setAsking(false)}
      onClick={() => {
        if (asking) onConfirm()
        setAsking(!asking)
      }}
    >
      {asking ? confirm : children}
    </button>
  )
}
