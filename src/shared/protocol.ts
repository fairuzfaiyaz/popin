/** Everything both sides must agree on: limits, message shapes, error codes. */

export const MB = 1024 * 1024
export const LIMITS = {
  fileBytes: 100 * MB,
  roomBytes: 500 * MB,
  /** Kept under the 5 GB a free Cloudflare account can store. */
  siteBytes: 4 * 1024 * MB,
  /** Files travel and are stored in pieces, so no request or row gets large. */
  partBytes: 1920 * 1024,
  textChars: 20_000,
  nameChars: 24,
  peoplePerRoom: 50,
  /** Few live rooms keeps a random 4-digit guess unlikely to land. */
  activeRooms: 300,
  pageSize: 60,
  noteChars: 500,
} as const

export const EMPTY_ROOM_MS = 10 * 60_000

/** How long a reported room is kept for the admin after it would have been erased. */
export const HOLD_MS = 24 * 60 * 60_000

export const HEARTBEAT = { ping: 'ping', pong: 'pong', everyMs: 30_000, staleMs: 150_000 } as const

export type Member = { id: number; name: string; owner: boolean; online: boolean }

export type FileInfo = { id: string; name: string; type: string; size: number }

export type Message = {
  id: number
  at: number
  memberId: number | null
  name: string
} & (
  | { kind: 'text'; body: string }
  | { kind: 'code'; body: string; lang: string }
  | { kind: 'file'; file: FileInfo }
  | { kind: 'note'; body: string }
)

export type RoomInfo = { id: string; pin: string; key: string; locked: boolean; createdAt: number }

export type CloseReason = 'empty' | 'owner' | 'admin' | 'kept'

export type ServerEvent =
  | {
      t: 'welcome'
      me: number
      room: RoomInfo
      members: Member[]
      messages: Message[]
      more: boolean
    }
  | { t: 'message'; message: Message }
  | { t: 'deleted'; id: number }
  | { t: 'members'; members: Member[] }
  | { t: 'locked'; locked: boolean }
  | { t: 'typing'; id: number }
  | { t: 'slow' }
  | { t: 'removed' }
  | { t: 'closed'; reason: CloseReason }

export type ClientEvent =
  | { t: 'text'; body: string }
  | { t: 'code'; body: string; lang: string }
  | { t: 'typing' }
  | { t: 'rename'; name: string }
  | { t: 'delete'; id: number }
  | { t: 'lock'; locked: boolean }
  | { t: 'kick'; id: number }
  | { t: 'end' }
  /** The page has gone out of sight, or come back. */
  | { t: 'away'; away: boolean }

export type JoinRequest = { pin: string } | { key: string }

export type ErrorCode =
  | 'bad-request'
  | 'not-found'
  | 'locked'
  | 'full'
  | 'too-many-tries'
  | 'too-many-rooms'
  | 'too-many-reports'
  | 'site-full'
  | 'paused'
  | 'blocked'
  | 'no-space'
  | 'signed-out'
  | 'wrong-password'

export type Failure = { error: ErrorCode; retryAt?: number }
/** `key` is only filled in once the room itself has said it. */
export type Joined = { id: string; pin: string; key?: string }

export const REPORT_REASONS = {
  illegal: 'Something illegal',
  abuse: 'Threats or harassment',
  spam: 'Spam, scam or malware',
  other: 'Something else',
} as const
export type ReportReason = keyof typeof REPORT_REASONS
export type ReportRequest = { reason: ReportReason; note: string }
export type Report = ReportRequest & { id: number; roomId: string; pin: string; at: number }

/** Where a browser wants its notifications sent. */
export type PushTarget = { endpoint: string; p256dh: string; auth: string }

export type AdminRoom = {
  id: string
  pin: string
  createdAt: number
  people: number
  messages: number
  bytes: number
  emptySince: number | null
  /** Set once a reported room has closed and is only kept for the admin. */
  heldUntil: number | null
}
export type AdminOverview = {
  paused: boolean
  rooms: AdminRoom[]
  bytes: number
  wrongPins: number
  blocks: { net: string; until: number }[]
  reports: Report[]
}
export type Transcript = {
  room: RoomInfo
  members: (Member & { net: string })[]
  messages: Message[]
  more: boolean
}
