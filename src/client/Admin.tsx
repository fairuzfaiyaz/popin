import { useCallback, useEffect, useState } from 'react'
import { type AdminOverview, LIMITS, REPORT_REASONS, type Transcript } from '../shared/protocol'
import { ApiError, api } from './api'
import { ago, bytes, count, time } from './format'
import { MessageView } from './MessageView'
import { useNotify } from './notify'
import { follows } from './Room'
import { SITE_NAME } from './site'
import { ConfirmButton, ThemeButton } from './ui'

const REFRESH_MS = 5000

const since = (at: number) => (Date.now() - at < 60_000 ? 'just now' : `${ago(at)} ago`)

/** Loads now and every few seconds, but only while someone is looking. */
function usePolled<T>(path: string | null, onSignedOut: () => void) {
  const [data, setData] = useState<T | null>(null)
  const [problem, setProblem] = useState('')
  const [turn, setTurn] = useState(0)
  const refresh = useCallback(() => setTurn((n) => n + 1), [])
  useEffect(() => {
    if (!path) return
    let current = true
    const load = async () => {
      if (document.hidden) return
      try {
        const next = await api<T>(path)
        if (current) {
          setData(next)
          setProblem('')
        }
      } catch (error) {
        if (!current) return
        if (error instanceof ApiError && error.code === 'signed-out') return onSignedOut()
        if (error instanceof ApiError && error.code === 'not-found') setData(null)
        setProblem((error as Error).message)
      }
    }
    load()
    const timer = setInterval(load, REFRESH_MS)
    document.addEventListener('visibilitychange', load)
    return () => {
      current = false
      clearInterval(timer)
      document.removeEventListener('visibilitychange', load)
    }
  }, [path, turn, onSignedOut])
  return { data, problem, refresh }
}

export default function Admin() {
  const [signedIn, setSignedIn] = useState(true)
  const signedOut = useCallback(() => setSignedIn(false), [])
  useEffect(() => {
    document.title = `Admin · ${SITE_NAME}`
  }, [])
  return signedIn ? <Dashboard onSignedOut={signedOut} /> : <SignIn onDone={() => setSignedIn(true)} />
}

function SignIn({ onDone }: { onDone: () => void }) {
  const [password, setPassword] = useState('')
  const [problem, setProblem] = useState('')
  return (
    <main className="signin">
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          try {
            await api('/admin/session', { method: 'POST', body: { password } })
            onDone()
          } catch (error) {
            setProblem((error as Error).message)
          }
        }}
      >
        <h1>{SITE_NAME} admin</h1>
        <label htmlFor="password">Password</label>
        <input
          id="password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <button type="submit" className="primary" disabled={!password}>
          Sign in
        </button>
        <p role="status">{problem}</p>
      </form>
    </main>
  )
}

function Dashboard({ onSignedOut }: { onSignedOut: () => void }) {
  const { data, problem, refresh } = usePolled<AdminOverview>('/admin/overview', onSignedOut)
  const [selected, setSelected] = useState<string | null>(null)
  const alerts = useNotify('/admin/push', false)
  if (!data) return <main className="admin">{problem && <p>{problem}</p>}</main>
  const act = (path: string, method: string, body?: unknown) =>
    api(`/admin${path}`, { method, body }).then(refresh, refresh)
  const open = data.rooms.filter((room) => !room.heldUntil)
  const people = open.reduce((n, room) => n + room.people, 0)
  return (
    <main className={selected ? 'admin reading' : 'admin'}>
      <header>
        <h1>{SITE_NAME} admin</h1>
        <label className="switch">
          <input
            id="paused"
            type="checkbox"
            checked={data.paused}
            onChange={(e) => act('/paused', 'PUT', { paused: e.target.checked })}
          />
          <span>Pause new rooms</span>
        </label>
        {alerts.possible && (
          <label className="switch" title={alerts.hint}>
            <input
              id="alerts"
              type="checkbox"
              checked={alerts.on}
              onChange={(e) => alerts.turn(e.target.checked)}
            />
            <span>Notify me of reports</span>
          </label>
        )}
        <ThemeButton />
        <button
          type="button"
          onClick={() => api('/admin/session', { method: 'DELETE' }).finally(onSignedOut)}
        >
          Sign out
        </button>
      </header>
      <dl className="figures">
        <div>
          <dt>Rooms open</dt>
          <dd>{open.length}</dd>
        </div>
        <div>
          <dt>People online</dt>
          <dd>{people}</dd>
        </div>
        <div>
          <dt>Storage used</dt>
          <dd>
            {bytes(data.bytes)} <small>of {bytes(LIMITS.siteBytes)}</small>
          </dd>
        </div>
        <div>
          <dt>Wrong numbers this hour</dt>
          <dd>{data.wrongPins}</dd>
        </div>
      </dl>
      <div className="split">
        <section className="list">
          {data.reports.length > 0 && (
            <>
              <h2>Reports</h2>
              <ul className="reports">
                {data.reports.map((report) => (
                  <li key={report.id}>
                    <p>
                      <b>{REPORT_REASONS[report.reason]}</b> in {report.pin}
                      <small>{since(report.at)}</small>
                    </p>
                    {report.note && <p className="said">{report.note}</p>}
                    <div>
                      <button type="button" onClick={() => setSelected(report.roomId)}>
                        Read room
                      </button>
                      <button type="button" onClick={() => act(`/reports/${report.id}`, 'DELETE')}>
                        Dismiss
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
              <h2>Rooms</h2>
            </>
          )}
          {data.rooms.length === 0 && <p className="none">No rooms are open right now.</p>}
          <ul>
            {data.rooms.map((room) => (
              <li key={room.id}>
                <button
                  type="button"
                  aria-pressed={room.id === selected}
                  onClick={() => setSelected(room.id)}
                >
                  <b className="number">{room.pin}</b>
                  <span>
                    <b>
                      {room.heldUntil
                        ? 'Closed, kept for you'
                        : room.people
                          ? count(room.people, 'person', 'people')
                          : 'Empty'}
                    </b>
                    <small>
                      {room.heldUntil
                        ? `erased in ${Math.max(1, Math.round((room.heldUntil - Date.now()) / 3_600_000))} h`
                        : room.emptySince
                          ? `for ${ago(room.emptySince)}`
                          : `open ${ago(room.createdAt)}`}{' '}
                      · {count(room.messages, 'message')} · {bytes(room.bytes)}
                    </small>
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {data.blocks.length > 0 && (
            <>
              <h2>Blocked networks</h2>
              <ul className="blocks">
                {data.blocks.map((block) => (
                  <li key={block.net}>
                    <code>{block.net.slice(0, 8)}</code> until {time(block.until)}
                    <button type="button" onClick={() => act(`/blocks/${block.net}`, 'DELETE')}>
                      Unblock
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
        {selected ? (
          <RoomReader
            key={selected}
            id={selected}
            onSignedOut={onSignedOut}
            onBack={() => setSelected(null)}
            act={act}
          />
        ) : (
          <section className="reader empty">
            <p>Choose a room to read it.</p>
          </section>
        )}
      </div>
    </main>
  )
}

type ReaderProps = {
  id: string
  onSignedOut: () => void
  onBack: () => void
  act: (path: string, method: string, body?: unknown) => Promise<void>
}

function RoomReader({ id, onSignedOut, onBack, act }: ReaderProps) {
  const [before, setBefore] = useState<number | null>(null)
  const { data, problem, refresh } = usePolled<Transcript>(
    `/admin/rooms/${id}${before ? `?before=${before}` : ''}`,
    onSignedOut,
  )
  if (!data) {
    return (
      <section className="reader empty">
        <p>{problem && 'This room has closed.'}</p>
      </section>
    )
  }
  const here = (path: string, method: string, body?: unknown) =>
    act(`/rooms/${id}${path}`, method, body).then(refresh)
  return (
    <section className="reader">
      <header>
        <button type="button" className="back" onClick={onBack}>
          Back
        </button>
        <h2>Room {data.room.pin}</h2>
        <ConfirmButton
          confirm="Close and erase?"
          onConfirm={() => act(`/rooms/${id}`, 'DELETE').then(onBack)}
        >
          Close room
        </ConfirmButton>
      </header>
      <ul className="people">
        {data.members
          .filter((m) => m.net)
          .map((m) => (
            <li key={m.id}>
              <span className={m.online ? 'name' : 'name away'}>{m.name}</span>
              <ConfirmButton
                confirm="Block for a day?"
                onConfirm={() => here('/block', 'POST', { net: m.net })}
              >
                Block
              </ConfirmButton>
            </li>
          ))}
      </ul>
      <div className="log">
        <div className="pages">
          {data.more && (
            <button type="button" onClick={() => setBefore(data.messages[0]!.id)}>
              Earlier
            </button>
          )}
          {before && (
            <button type="button" onClick={() => setBefore(null)}>
              Latest
            </button>
          )}
        </div>
        <ol>
          {data.messages.map((m, i) => (
            <MessageView
              key={m.id}
              message={m}
              mine={false}
              follows={follows(data.messages[i - 1], m)}
              fileBase={`/api/admin/rooms/${id}/files`}
              onDelete={(message) => here(`/messages/${message}`, 'DELETE')}
            />
          ))}
        </ol>
      </div>
    </section>
  )
}
