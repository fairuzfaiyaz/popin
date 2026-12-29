import { useCallback, useEffect, useReducer, useRef } from 'react'
import {
  type ClientEvent,
  type CloseReason,
  HEARTBEAT,
  type Joined,
  type Member,
  type Message,
  type RoomInfo,
  type ServerEvent,
} from '../shared/protocol'
import { ApiError, api } from './api'

export type RoomState = {
  status: 'connecting' | 'online' | 'offline'
  me: number
  room: RoomInfo | null
  members: Member[]
  messages: Message[]
  more: boolean
  typing: Record<number, number>
  slowAt: number
}

export type Ending = CloseReason | 'gone' | 'removed' | 'blocked'

type Action =
  ServerEvent | { t: 'offline' } | { t: 'earlier'; messages: Message[]; more: boolean } | { t: 'quiet' }

const start: RoomState = {
  status: 'connecting',
  me: 0,
  room: null,
  members: [],
  messages: [],
  more: false,
  typing: {},
  slowAt: 0,
}

function reduce(state: RoomState, action: Action): RoomState {
  switch (action.t) {
    case 'welcome': {
      const { me, room, members, messages, more } = action
      return { ...state, status: 'online', me, room, members, messages, more, typing: {} }
    }
    case 'offline':
      return { ...state, status: 'offline' }
    case 'message': {
      if (state.messages.some((m) => m.id === action.message.id)) return state
      const { [action.message.memberId ?? 0]: _, ...typing } = state.typing
      return { ...state, typing, messages: [...state.messages, action.message] }
    }
    case 'earlier':
      return { ...state, more: action.more, messages: [...action.messages, ...state.messages] }
    case 'deleted':
      return { ...state, messages: state.messages.filter((m) => m.id !== action.id) }
    case 'members':
      return { ...state, members: action.members }
    case 'locked':
      return state.room ? { ...state, room: { ...state.room, locked: action.locked } } : state
    case 'typing':
      return { ...state, typing: { ...state.typing, [action.id]: Date.now() } }
    case 'quiet': {
      const recent = Object.entries(state.typing).filter(([, at]) => Date.now() - at < 4000)
      return { ...state, typing: Object.fromEntries(recent) }
    }
    case 'slow':
      return { ...state, slowAt: Date.now() }
    default:
      return state
  }
}

/** Keeps one live connection to a room, and quietly reconnects when it drops. */
export function useRoom(pass: Joined, onEnd: (why: Ending) => void) {
  const [state, dispatch] = useReducer(reduce, start)
  const socket = useRef<WebSocket>(null)
  const ended = useRef(onEnd)
  const unsent = useRef<ClientEvent[]>([])
  ended.current = onEnd

  useEffect(() => {
    let stopped = false
    let attempt = 0
    let retry: ReturnType<typeof setTimeout> | undefined
    let answered = true

    const stop = (why: Ending) => {
      if (stopped) return
      stopped = true
      ended.current(why)
    }

    const tellAway = () => {
      const ws = socket.current
      const event: ClientEvent = { t: 'away', away: document.hidden }
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(event))
    }

    const connect = async () => {
      clearTimeout(retry)
      if (stopped || (socket.current && socket.current.readyState <= WebSocket.OPEN)) return
      const ws = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/api/rooms/${pass.id}/socket`)
      socket.current = ws
      ws.onmessage = ({ data }) => {
        answered = true
        if (data === HEARTBEAT.pong) return
        const event = JSON.parse(data) as ServerEvent
        if (event.t === 'welcome') {
          attempt = 0
          if (document.hidden) tellAway()
          for (const late of unsent.current.splice(0)) ws.send(JSON.stringify(late))
        }
        if (event.t === 'closed') return stop(event.reason)
        if (event.t === 'removed') return stop('removed')
        dispatch(event)
      }
      ws.onclose = async () => {
        if (stopped || socket.current !== ws) return
        dispatch({ t: 'offline' })
        // A refused socket never says why, so ask the room itself.
        try {
          await api(`/rooms/${pass.id}`)
        } catch (error) {
          const code = error instanceof ApiError ? error.code : ''
          if (code === 'not-found') return stop('gone')
          if (code === 'signed-out') return stop('removed')
          if (code === 'blocked') return stop('blocked')
        }
        if (stopped) return
        retry = setTimeout(connect, Math.min(10_000, 400 * 2 ** attempt++) * (0.7 + Math.random() * 0.6))
      }
    }

    const beat = setInterval(() => {
      const ws = socket.current
      if (ws?.readyState !== WebSocket.OPEN) return
      if (!answered) {
        // The line is dead but the browser has not noticed: hang up and redial.
        socket.current = null
        ws.close()
        dispatch({ t: 'offline' })
        answered = true
        connect()
        return
      }
      answered = false
      ws.send(HEARTBEAT.ping)
    }, HEARTBEAT.everyMs)
    const quiet = setInterval(() => dispatch({ t: 'quiet' }), 2000)
    const wake = () => {
      tellAway()
      if (document.visibilityState === 'visible') connect()
    }
    document.addEventListener('visibilitychange', wake)
    window.addEventListener('online', wake)
    connect()
    return () => {
      stopped = true
      clearTimeout(retry)
      clearInterval(beat)
      clearInterval(quiet)
      document.removeEventListener('visibilitychange', wake)
      window.removeEventListener('online', wake)
      socket.current?.close()
      socket.current = null
    }
  }, [pass.id])

  const send = useCallback((event: ClientEvent): boolean => {
    if (socket.current?.readyState !== WebSocket.OPEN) {
      // The composer keeps what it could not send. A pressed button has nowhere to keep it, so it waits here.
      if (event.t !== 'text' && event.t !== 'code' && event.t !== 'typing') unsent.current.push(event)
      return false
    }
    socket.current.send(JSON.stringify(event))
    return true
  }, [])

  const first = state.messages[0]?.id
  const loadEarlier = useCallback(async () => {
    const page = await api<{ messages: Message[]; more: boolean }>(
      `/rooms/${pass.id}/messages?before=${first}`,
    )
    dispatch({ t: 'earlier', ...page })
  }, [pass.id, first])

  return { state, send, loadEarlier }
}
