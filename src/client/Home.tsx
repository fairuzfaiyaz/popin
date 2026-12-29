import { useEffect, useRef, useState } from 'react'
import type { Joined, JoinRequest } from '../shared/protocol'
import { api } from './api'
import { savePass } from './passes'
import { currentNotice, navigate } from './router'
import { SITE_NAME } from './site'

const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches

export function Home({ pin: given = '', inviteKey }: { pin?: string; inviteKey?: string }) {
  const [pin, setPin] = useState(given)
  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState(false)
  const [problem, setProblem] = useState(currentNotice() ?? '')
  const input = useRef<HTMLInputElement>(null)
  const started = useRef(false)

  useEffect(() => {
    document.title = `${SITE_NAME}: chat rooms that erase themselves`
    // An invitation opens the door by itself, once, even if React runs effects twice.
    if (started.current) return
    started.current = true
    if (inviteKey !== undefined) enter({ key: inviteKey })
    else if (given) enter({ pin: given })
  }, [])

  async function enter(by: JoinRequest | 'new') {
    setBusy(true)
    setProblem('')
    try {
      const joined =
        by === 'new'
          ? await api<Joined>('/rooms', { method: 'POST' })
          : await api<Joined>('/join', { method: 'POST', body: by })
      savePass(joined)
      setPin(joined.pin)
      setOpen(true)
      if (!calm()) await new Promise((done) => setTimeout(done, 620))
      navigate(`/r/${joined.pin}`, { replace: by !== 'new' && 'key' in by })
    } catch (error) {
      const invited = by !== 'new' && 'key' in by && (error as { code?: string }).code !== 'offline'
      setProblem(
        invited && ['not-found', 'bad-request'].includes((error as { code: string }).code)
          ? 'This invitation no longer works. The room has closed.'
          : (error as Error).message,
      )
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
    <main className="home">
      <section className="pitch">
        <p className="wordmark">{SITE_NAME}</p>
        <h1>
          <span>Open a room.</span> <span>Share its number.</span>
        </h1>
        <p>
          Talk, paste code and swap files from any phone or computer. Ten minutes after the last person
          leaves, the room erases itself.
        </p>
        <button type="button" className="primary" disabled={busy} onClick={() => enter('new')}>
          Open a room
        </button>
        <p className="fine">
          No account needed. The people who run this site can read what is shared here, so keep passwords and
          private details out of it.
        </p>
      </section>

      <section className="street" aria-label="Join a room">
        <div className={open ? 'frame open' : 'frame'}>
          <div className="inside" />
          <form className="door" onSubmit={(e) => e.preventDefault()}>
            <span className="panel" />
            <span className="panel" />
            <label className="join">
              <span className="hint">Got a number? Type it here.</span>
              <span className={problem ? 'plate entry wrong' : 'plate entry'}>
                <input
                  ref={input}
                  id="pin"
                  name="pin"
                  value={pin}
                  onChange={(e) => type(e.target.value)}
                  readOnly={busy}
                  inputMode="numeric"
                  autoComplete="off"
                  aria-label="Room number, 4 digits"
                  aria-describedby="problem"
                />
                {[0, 1, 2, 3].map((i) => (
                  <span key={i} className={i === pin.length ? 'cell next' : 'cell'} aria-hidden="true">
                    {pin[i]}
                  </span>
                ))}
              </span>
            </label>
            <p id="problem" className="problem" role="status">
              {problem || (busy && !open ? 'Knocking…' : '')}
            </p>
            <span className="knob" />
            <span className="panel tall" />
            <span className="panel tall" />
          </form>
        </div>
        <div className="step" />
      </section>
    </main>
  )
}
