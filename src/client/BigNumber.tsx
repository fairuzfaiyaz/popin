import { type CSSProperties, useEffect, useRef, useState } from 'react'
import type { GlassNumber } from './glass'
import { watchTheme } from './theme'

const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches

/** How long the digits take to rise into place, as in the CSS. */
const RISE_MS = 620

/** False without a graphics card: drawing glass on the processor would freeze the page for seconds. */
let capable: boolean | undefined
function canDrawGlass(): boolean {
  if (capable === undefined) {
    const probe = document
      .createElement('canvas')
      .getContext('webgl2', { failIfMajorPerformanceCaveat: true })
    // Not every browser owns up to the caveat, but the name of the renderer gives it away.
    const named = probe?.getExtension('WEBGL_debug_renderer_info')
    const renderer = String(probe?.getParameter(named?.UNMASKED_RENDERER_WEBGL ?? probe.RENDERER))
    capable = probe !== null && !/swiftshader|llvmpipe|softpipe|software|basic render/i.test(renderer)
    probe?.getExtension('WEBGL_lose_context')?.loseContext()
  }
  return capable
}

/** The page itself plays the home page's opening before any script arrives. This is how far it has got, in ms. */
function openingTime(): number {
  const time = document.querySelector('.shell .flat')?.getAnimations()[0]?.currentTime
  return typeof time === 'number' ? time : 0
}

type Props = {
  /** Four characters: digits, `_` for a place still to fill. */
  text: string
  /** Change it to make the bubble shake its head. */
  refusals?: number
  entering?: boolean
  /** The digit the bubble should hover over, or null for the whole number. */
  aim?: number | null
  /** Change it when the digits have been laid out differently. */
  layout?: string
}

/**
 * The room number at full size with glass in front of it. Plain text under a flat
 * bubble until the 3D code is ready, and for good on devices that cannot draw it.
 */
export function BigNumber({ text, refusals = 0, entering = false, aim = null, layout }: Props) {
  const holder = useRef<HTMLDivElement>(null)
  const row = useRef<HTMLDivElement>(null)
  const glass = useRef<GlassNumber>(null)
  const latest = useRef(text)
  const aimed = useRef(aim)
  const [drawn, setDrawn] = useState(false)
  const [since] = useState(openingTime)

  useEffect(() => {
    if (!canDrawGlass()) return
    let gone = false
    let stopWatching = () => {}
    Promise.all([
      import('./glass').then(async (glass) => {
        await glass.prepareGlass()
        return glass
      }),
      document.fonts.load('600 100px "Geist Variable"', '0123456789'),
      // The digits finish rising before the glass takes over from them.
      calm() || new Promise((done) => setTimeout(done, RISE_MS - since)),
    ])
      .then(([{ createGlassNumber }]) => {
        if (gone || !holder.current) return
        const boxes = () => [...row.current!.querySelectorAll('span')].map((el) => el.getBoundingClientRect())
        const made = createGlassNumber(holder.current, boxes, {
          calm: calm(),
          grown: aimed.current === null,
          onLost: () => {
            glass.current?.dispose()
            glass.current = null
            setDrawn(false)
          },
        })
        glass.current = made
        made.show(latest.current)
        made.aim(aimed.current)
        stopWatching = watchTheme(made.recolor)
        setDrawn(true)
      })
      .catch(() => {})
    return () => {
      gone = true
      stopWatching()
      glass.current?.dispose()
      glass.current = null
    }
  }, [])

  useEffect(() => {
    const before = latest.current.replace(/\D/g, '').length
    latest.current = text
    glass.current?.show(text)
    const typed = text.replace(/\D/g, '').length
    if (typed > before) glass.current?.tap(typed - 1)
  }, [text])
  useEffect(() => {
    if (refusals) glass.current?.refuse()
  }, [refusals])
  useEffect(() => {
    if (entering) glass.current?.enter()
  }, [entering])
  useEffect(() => glass.current?.arrange(), [layout])
  useEffect(() => {
    aimed.current = aim
    glass.current?.aim(aim)
  }, [aim, layout])

  return (
    <div
      ref={holder}
      className={drawn ? 'bignumber drawn' : 'bignumber'}
      style={{ '--since': `${-since}ms` } as CSSProperties}
      aria-hidden="true"
    >
      <div ref={row} className="digits">
        {[0, 1, 2, 3].map((i) => (
          <span key={i} className={text[i] === '_' ? 'empty' : undefined}>
            {text[i]}
          </span>
        ))}
        {aim === null && (
          <svg className="flat" viewBox="-1.76 -1.335 3.47 3.17">
            <title>Speech bubble</title>
            <rect x="-1.3" y="-.95" width="2.6" height="1.9" rx=".85" />
            <path d="M-1.68 0Q-1.7 1-1.58 1.72-1.05 1.34-.1 1.32L0 .5Z" />
          </svg>
        )}
      </div>
    </div>
  )
}
