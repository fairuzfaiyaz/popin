import { useEffect, useRef, useState } from 'react'
import type { Joined, JoinRequest } from '../shared/protocol'
import { api } from './api'
import { BigNumber } from './BigNumber'
import { InstallButton } from './install'
import { dropPass, findPass, findPassByKey, savePass } from './passes'
import { currentNotice, navigate } from './router'
import { SITE_NAME } from './site'
import { ThemeButton } from './ui'

const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches

export function Home({ pin: given = '', inviteKey }: { pin?: string; inviteKey?: string }) {
  const [pin, setPin] = useState(given)
  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState(false)
  const [typing, setTyping] = useState(false)
  const [refusals, setRefusals] = useState(0)
  const [problem, setProblem] = useState(currentNotice() ?? '')
  const input = useRef<HTMLInputElement>(null)
  const started = useRef(false)
  const idle = useIdleNumber(!pin && !typing)

  useEffect(() => {
    document.title = `${SITE_NAME}: chat rooms that erase themselves`
    // An invitation walks in by itself, once, even if React runs effects twice.
    if (started.current) return
    started.current = true
    if (inviteKey !== undefined) enter({ key: inviteKey })
    else if (given) enter({ pin: given })
  }, [])

  // With a keyboard at hand, just typing the number is enough.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) input.current?.focus()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  async function enter(by: JoinRequest | 'new') {
    setBusy(true)
    setProblem('')
    try {
      const joined =
        by === 'new'
          ? await api<Joined>('/rooms', { method: 'POST' })
          : ((await comeBack(by)) ?? (await api<Joined>('/join', { method: 'POST', body: by })))
      savePass(joined)
      setPin(joined.pin)
      input.current?.blur()
      if (!calm()) {
        if (by === 'new' || 'key' in by) await pause(450)
        setOpen(true)
        await pause(620)
      }
      navigate(`/r/${joined.pin}`, { replace: by !== 'new' && 'key' in by })
    } catch (error) {
      const { code } = error as { code?: string }
      const invited = by !== 'new' && 'key' in by && code !== 'offline'
      setProblem(
        invited && (code === 'not-found' || code === 'bad-request')
          ? 'This invitation no longer works. The room has closed.'
          : (error as Error).message,
      )
      setRefusals((n) => n + 1)
      setPin('')
      setBusy(false)
      if (by !== 'new' && !invited) input.current?.focus()
    }
  }

  function type(value: string) {
    const digits = value.replace(/\D/g, '').slice(0, 4)
    setPin(digits)
    setProblem('')
    if (digits.length === 4) enter({ pin: digits })
  }

  return (
    <main className={`home ${typing ? 'typing' : ''} ${open ? 'open' : ''}`}>
      <BigNumber
        text={pin || typing ? pin.padEnd(4, '_') : idle}
        refusals={refusals}
        entering={open}
        aim={(pin || typing) && !open ? Math.min(pin.length, 3) : null}
        layout={String(typing)}
      />
      <input
        ref={input}
        id="pin"
        name="pin"
        className="pin"
        value={pin}
        onChange={(e) => type(e.target.value)}
        onFocus={() => setTyping(true)}
        onBlur={() => setTyping(false)}
        readOnly={busy}
        inputMode="numeric"
        autoComplete="off"
        aria-label="Room number, 4 digits"
        aria-describedby="problem"
      />
      <header>
        <b className="wordmark">{SITE_NAME.toLowerCase()}</b>
        <ThemeButton />
        <button type="button" className="primary" disabled={busy} onClick={() => enter('new')}>
          Create a room
        </button>
      </header>
      <h1 className="hidden">{SITE_NAME}: chat rooms that erase themselves</h1>
      <footer>
        <div>
          <button type="button" className="join" disabled={busy} onClick={() => input.current?.focus()}>
            Join with a number
          </button>
          <p id="problem" className="pitch" role="status">
            {problem || 'Chat, code and files on any device. The room erases itself when everyone leaves.'}
          </p>
        </div>
        <p className="fine">
          <span className="promise">No account needed. Admins can read what is shared here.</span>{' '}
          <a
            href="/rules"
            onClick={(e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey) return
              e.preventDefault()
              navigate('/rules')
            }}
          >
            Rules
          </a>
          <InstallButton />
        </p>
      </footer>
    </main>
  )
}

/** Someone already in the room returns as themselves, not as a second guest without their old rights. */
async function comeBack(by: JoinRequest): Promise<Joined | undefined> {
  const pass = 'key' in by ? findPassByKey(by.key) : findPass(by.pin)
  if (!pass) return
  try {
    await api(`/rooms/${pass.id}`)
    return pass
  } catch (error) {
    const { code } = error as { code?: string }
    if (code !== 'not-found' && code !== 'signed-out') throw error
    dropPass(pass.pin)
  }
}

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))

/** Rolls through numbers while nobody is typing, one digit at a time. */
function useIdleNumber(active: boolean): string {
  const [number, setNumber] = useState('4821')
  useEffect(() => {
    if (!active || calm()) return
    let place = 0
    const timer = setInterval(() => {
      if (document.hidden) return
      const at = place++ % 4
      setNumber((n) => {
        const next = (Number(n[at]) + 1 + Math.floor(Math.random() * 8)) % 10
        return n.slice(0, at) + next + n.slice(at + 1)
      })
    }, 1300)
    return () => clearInterval(timer)
  }, [active])
  return number
}
