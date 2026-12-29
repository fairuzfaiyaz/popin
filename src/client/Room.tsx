import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Joined, Member, Message, RoomInfo } from '../shared/protocol'
import { BigNumber } from './BigNumber'
import { Composer } from './Composer'
import { bytes, count } from './format'
import { MessageView } from './MessageView'
import { quietRoom, useNotify } from './notify'
import { dropPass, savePass } from './passes'
import { ReportForm } from './ReportForm'
import { SITE_NAME } from './site'
import { ConfirmButton, CopyButton, Icon, Qr, ThemeButton } from './ui'
import { type Ending, useRoom } from './useRoom'
import { useUploads } from './useUploads'

const ENDINGS: Record<Ending, string> = {
  empty: 'That room was empty for 10 minutes and erased itself.',
  gone: 'That room has closed.',
  kept: 'That room has closed.',
  owner: 'The host ended that room. Everything in it is erased.',
  admin: 'That room was closed by the site admin.',
  removed: 'You were removed from that room.',
  blocked: 'You have been blocked for a day.',
}

export function Room({ pass, onLeave }: { pass: Joined; onLeave: (notice?: string) => void }) {
  const end = useCallback(
    (why: Ending) => {
      dropPass(pass.pin)
      onLeave(ENDINGS[why])
    },
    [pass.pin, onLeave],
  )
  const { state, send, loadEarlier } = useRoom(pass, end)
  const { uploads, add, cancel } = useUploads(pass.id)
  const [panel, setPanel] = useState(false)
  const [dropping, setDropping] = useState(false)
  const depth = useRef(0)
  const { room, members, me, status } = state
  const self = members.find((m) => m.id === me)
  const online = members.filter((m) => m.online)
  const typing = members.filter((m) => m.id !== me && state.typing[m.id])
  const waiting = room && online.length < 2 && !state.messages.some((m) => m.kind !== 'note') ? room : null
  const key = room?.key
  useEffect(() => {
    if (key && key !== pass.key) savePass({ ...pass, key })
  }, [key, pass])
  useUnreadTitle(pass.pin, state.messages, me)

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: dropping files is a shortcut for the attach button
    <div
      className="room"
      onDragEnter={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return
        depth.current++
        setDropping(true)
      }}
      onDragLeave={() => {
        if (dropping && --depth.current <= 0) setDropping(false)
      }}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault()
        depth.current = 0
        setDropping(false)
        add(Array.from(e.dataTransfer.files))
      }}
    >
      <header className="bar">
        <b className="number">{pass.pin}</b>
        <span className="status" role="status">
          {status === 'online' ? `${count(online.length, 'person', 'people')} here` : 'Reconnecting…'}
        </span>
        <button type="button" onClick={() => setPanel(true)}>
          <Icon name="people" /> Invite
        </button>
      </header>

      <aside className={`side ${panel ? 'shown' : ''} ${waiting ? 'alone' : ''}`} aria-label="Room">
        <button type="button" className="shut" onClick={() => setPanel(false)}>
          <Icon name="close" />
          <span className="hidden">Close</span>
        </button>
        {room && (
          <SidePanel
            room={room}
            members={members}
            self={self}
            onRename={(name) => send({ t: 'rename', name })}
            onLock={(locked) => send({ t: 'lock', locked })}
            onKick={(id) => send({ t: 'kick', id })}
            onEnd={() => send({ t: 'end' })}
            onLeave={() => {
              quietRoom(pass.id)
              onLeave()
            }}
          />
        )}
      </aside>

      <main className="chat">
        {!waiting && (
          <b className="ghost" aria-hidden="true">
            {pass.pin}
          </b>
        )}
        <Log
          messages={state.messages}
          me={me}
          owner={self?.owner ?? false}
          fileBase={`/api/rooms/${pass.id}/files`}
          onDelete={(id) => send({ t: 'delete', id })}
          more={state.more}
          loadEarlier={loadEarlier}
          waiting={waiting}
        />
        <div className="foot">
          {uploads.length > 0 && (
            <ul className="uploads">
              {uploads.map((u) => (
                <li key={u.key} className={u.problem ? 'failed' : ''}>
                  <span className="name">{u.name}</span>
                  <span className="size">{u.problem ?? `${bytes(u.sent)} of ${bytes(u.size)}`}</span>
                  <button type="button" onClick={() => cancel(u.key)}>
                    {u.problem ? 'Dismiss' : 'Cancel'}
                  </button>
                  {!u.problem && <progress value={u.sent} max={u.size} aria-label={`Uploading ${u.name}`} />}
                </li>
              ))}
            </ul>
          )}
          <p className="typing" aria-live="polite">
            {status === 'offline'
              ? 'No connection. Reconnecting…'
              : Date.now() - state.slowAt < 4000
                ? 'Slow down a little: that last one was not sent.'
                : typing.length === 1
                  ? `${typing[0]!.name} is typing…`
                  : typing.length > 1
                    ? `${typing.length} people are typing…`
                    : ''}
          </p>
          <Composer online={status === 'online'} send={send} addFiles={add} />
        </div>
        {dropping && <div className="dropzone">Drop to share with the room</div>}
      </main>
    </div>
  )
}

const inviteLink = (room: RoomInfo) => `${location.origin}/j#${room.key}`

function Invite({ room }: { room: RoomInfo }) {
  return (
    <div className="invite">
      <b className="number">{room.pin}</b>
      <Qr text={inviteLink(room)} label="QR code that opens this room" />
      <CopyButton className="wide" text={inviteLink(room)}>
        Copy invite link
      </CopyButton>
    </div>
  )
}

type SideProps = {
  room: RoomInfo
  members: Member[]
  self: Member | undefined
  onRename: (name: string) => void
  onLock: (locked: boolean) => void
  onKick: (id: number) => void
  onEnd: () => void
  onLeave: () => void
}

function SidePanel({ room, members, self, onRename, onLock, onKick, onEnd, onLeave }: SideProps) {
  const shown = members.filter((m) => m.online || m.id === self?.id)
  return (
    <>
      <Invite room={room} />
      <section>
        <h2>In the room</h2>
        <ul className="people">
          {shown.map((m) => (
            <li key={m.id}>
              {m.id === self?.id ? (
                <NameField name={m.name} onRename={onRename} />
              ) : (
                <span className="name">{m.name}</span>
              )}
              {m.owner && <span className="tag">opened it</span>}
              {self?.owner && m.id !== self.id && (
                <ConfirmButton confirm="Remove and lock?" onConfirm={() => onKick(m.id)}>
                  Remove
                </ConfirmButton>
              )}
            </li>
          ))}
        </ul>
      </section>
      <section className="doorstep">
        {self?.owner ? (
          <label className="switch">
            <input
              id="lock"
              type="checkbox"
              checked={room.locked}
              onChange={(e) => onLock(e.target.checked)}
            />
            <span>
              Lock the room
              <small>{room.locked ? 'Nobody new can come in.' : 'Anyone with the number can come in.'}</small>
            </span>
          </label>
        ) : (
          room.locked && <p>The room is locked. Nobody new can come in.</p>
        )}
        <NotifySwitch path={`/rooms/${room.id}/push`} />
        <div className="exits">
          <button type="button" onClick={onLeave}>
            Leave
          </button>
          <ThemeButton />
          {self?.owner && (
            <ConfirmButton confirm="Erase everything?" onConfirm={onEnd}>
              End room
            </ConfirmButton>
          )}
        </div>
        <p className="fine">
          Erased 10 minutes after everyone leaves. The people who run {SITE_NAME} can read what is shared
          here.{' '}
          <a href="/rules" target="_blank" rel="noopener">
            Rules
          </a>
        </p>
        <ReportForm roomId={room.id} />
      </section>
    </>
  )
}

function NotifySwitch({ path }: { path: string }) {
  const { possible, on, turn, hint } = useNotify(path, true)
  if (!possible) return hint && <p className="fine">{hint}</p>
  return (
    <label className="switch">
      <input id="notify" type="checkbox" checked={on} onChange={(e) => turn(e.target.checked)} />
      <span>
        Notify me
        <small role="status">{hint || 'When someone writes and you are elsewhere.'}</small>
      </span>
    </label>
  )
}

function NameField({ name, onRename }: { name: string; onRename: (name: string) => void }) {
  const [value, setValue] = useState(name)
  useEffect(() => setValue(name), [name])
  const save = () => (value.trim() ? onRename(value.trim()) : setValue(name))
  return (
    <form
      className="rename"
      onSubmit={(e) => {
        e.preventDefault()
        save()
      }}
    >
      <input
        id="nickname"
        value={value}
        maxLength={24}
        aria-label="Your name in this room"
        autoComplete="off"
        onFocus={(e) => e.target.select()}
        onBlur={save}
        onChange={(e) => setValue(e.target.value)}
      />
      <span className="tag">you</span>
    </form>
  )
}

type LogProps = {
  messages: Message[]
  me: number
  owner: boolean
  fileBase: string
  onDelete: (id: number) => void
  more: boolean
  loadEarlier: () => Promise<void>
  waiting: RoomInfo | null
}

function Log({ messages, me, owner, fileBase, onDelete, more, loadEarlier, waiting }: LogProps) {
  const box = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  const fromBottom = useRef(0)
  const [loading, setLoading] = useState(false)
  const last = messages.at(-1)

  const settle = useCallback(() => {
    if (pinned.current && box.current) box.current.scrollTop = box.current.scrollHeight
  }, [])

  useLayoutEffect(() => {
    if (last?.memberId === me) pinned.current = true
    settle()
  }, [last?.id])

  // Older messages arrive above, so keep the same line under the reader's eye.
  useLayoutEffect(() => {
    if (fromBottom.current && box.current)
      box.current.scrollTop = box.current.scrollHeight - fromBottom.current
    fromBottom.current = 0
  }, [messages[0]?.id])

  useEffect(() => {
    const watch = new ResizeObserver(settle)
    watch.observe(box.current!)
    return () => watch.disconnect()
  }, [settle])

  return (
    <div
      className="log"
      ref={box}
      onScroll={(e) => {
        const el = e.currentTarget
        pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
      }}
    >
      {more && (
        <button
          type="button"
          className="earlier"
          disabled={loading}
          onClick={() => {
            fromBottom.current = box.current!.scrollHeight - box.current!.scrollTop
            setLoading(true)
            loadEarlier()
              .catch(() => {})
              .finally(() => setLoading(false))
          }}
        >
          {loading ? 'Loading…' : 'Show earlier messages'}
        </button>
      )}
      {waiting && (
        <div className="waiting">
          <BigNumber text={waiting.pin} aim={2} />
          <div className="hand">
            <Qr text={inviteLink(waiting)} label="QR code that opens this room" />
            <div>
              <h1>Your room is open</h1>
              <p>
                Share the number <b>{waiting.pin}</b>, or let people scan the code.
              </p>
              <CopyButton className="primary" text={inviteLink(waiting)}>
                Copy invite link
              </CopyButton>
            </div>
          </div>
        </div>
      )}
      <ol aria-live="polite">
        {messages.map((m, i) => (
          <MessageView
            key={m.id}
            message={m}
            mine={m.memberId === me}
            follows={follows(messages[i - 1], m)}
            fileBase={fileBase}
            onDelete={owner || m.memberId === me ? onDelete : undefined}
            onSettled={settle}
          />
        ))}
      </ol>
    </div>
  )
}

export function follows(before: Message | undefined, m: Message): boolean {
  return (
    !!before &&
    m.memberId !== null &&
    before.memberId === m.memberId &&
    before.name === m.name &&
    m.at - before.at < 180_000
  )
}

function useUnreadTitle(pin: string, messages: Message[], me: number) {
  const seen = useRef(0)
  const last = messages.at(-1)?.id ?? 0
  useEffect(() => {
    const update = () => {
      if (!document.hidden || !seen.current) seen.current = last
      const unread = messages.filter(
        (m) => m.id > seen.current && m.memberId !== null && m.memberId !== me,
      ).length
      document.title = `${unread ? `(${unread}) ` : ''}Room ${pin} · ${SITE_NAME}`
    }
    update()
    document.addEventListener('visibilitychange', update)
    return () => document.removeEventListener('visibilitychange', update)
  }, [pin, messages, me, last])
}
