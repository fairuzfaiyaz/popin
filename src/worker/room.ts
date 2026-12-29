import { DurableObject, exports } from 'cloudflare:workers'
import {
  type ClientEvent,
  type CloseReason,
  EMPTY_ROOM_MS,
  type ErrorCode,
  type Failure,
  HEARTBEAT,
  HOLD_MS,
  LIMITS,
  type Member,
  type Message,
  type PushTarget,
  type RoomInfo,
  type ServerEvent,
  type Transcript,
} from '../shared/protocol'
import { randomToken, sha256 } from './crypto'
import { fileHeaders, parseRange } from './files'
import { type PushKeys, push } from './push'
import { clientEvent, newFile, pushTarget } from './schema'

const CHECK_MS = 5 * 60_000
const UPLOAD_MS = 60 * 60_000
/** At most one notification per person in this time, however busy the room. */
const PUSH_GAP_MS = 15_000
/** A free Worker may make 50 requests at a time; the rest is left for everything else. */
const PUSH_MAX = 40
const PUSH_TABLE = `CREATE TABLE IF NOT EXISTS pushes (
  endpoint TEXT PRIMARY KEY, member_id INTEGER NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL,
  site TEXT NOT NULL
) WITHOUT ROWID;`

type MemberRow = { id: number; name: string; owner: number; net: string }
type MessageRow = {
  id: number
  at: number
  member_id: number | null
  name: string
  kind: Message['kind']
  body: string
  lang: string | null
}
type FileRow = { id: string; member_id: number; name: string; type: string; size: number; ready: number }

/**
 * One chat room, with everything shared in it. Lives while someone is connected,
 * then erases itself ten minutes after the last person has gone.
 */
export class Room extends DurableObject<Env> {
  private sql = this.ctx.storage.sql
  private info: RoomInfo | undefined
  private heldUntil: number | undefined
  private budgets = new Map<number, { left: number; at: number }>()
  private pushedAt = new Map<number, number>()
  private keys: PushKeys | undefined

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.info = ctx.storage.kv.get<RoomInfo>('info')
    this.heldUntil = ctx.storage.kv.get<number>('heldUntil')
    // Rooms opened before notifications existed do not have it yet.
    if (this.info) this.sql.exec(PUSH_TABLE)
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(HEARTBEAT.ping, HEARTBEAT.pong))
  }

  // ---- Called by the Worker -------------------------------------------------

  async open(info: { id: string; pin: string; key: string; net: string }): Promise<string> {
    this.sql.exec(`
      CREATE TABLE members (
        id INTEGER PRIMARY KEY, token TEXT NOT NULL, name TEXT NOT NULL,
        owner INTEGER NOT NULL, net TEXT NOT NULL, seen INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, member_id INTEGER,
        name TEXT NOT NULL, kind TEXT NOT NULL, body TEXT NOT NULL, lang TEXT
      );
      CREATE TABLE files (
        id TEXT PRIMARY KEY, member_id INTEGER NOT NULL, name TEXT NOT NULL, type TEXT NOT NULL,
        size INTEGER NOT NULL, ready INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL
      ) WITHOUT ROWID;
      CREATE TABLE parts (
        file_id TEXT NOT NULL, n INTEGER NOT NULL, data BLOB NOT NULL, UNIQUE (file_id, n)
      );
      ${PUSH_TABLE}
    `)
    this.save({ id: info.id, pin: info.pin, key: info.key, locked: false, createdAt: Date.now() })
    await this.ctx.storage.setAlarm(Date.now() + EMPTY_ROOM_MS)
    return this.addMember(info.net, true)
  }

  async join(net: string): Promise<{ token: string; pin: string } | Failure> {
    if (!this.info || this.heldUntil) return { error: 'not-found' }
    if (this.info.locked) return { error: 'locked' }
    if (this.onlineIds().size >= LIMITS.peoplePerRoom) return { error: 'full' }
    return { token: await this.addMember(net, false), pin: this.info.pin }
  }

  transcript(before?: number): Transcript | null {
    if (!this.info) return null
    const online = this.onlineIds()
    const members = this.sql
      .exec<MemberRow>('SELECT id, name, owner, net FROM members ORDER BY id')
      .toArray()
      .map((m) => ({ ...toMember(m, online), net: m.net }))
    return { room: this.info, members, ...this.page(before) }
  }

  async adminDelete(id: number): Promise<void> {
    if (this.info) await this.deleteMessage(id)
  }

  /** Removes everyone in this room who shares the network, not only one tab. */
  async adminRemove(net: string): Promise<void> {
    if (!this.info) return
    for (const { id } of this.sql
      .exec<{ id: number }>('SELECT id FROM members WHERE net = ?', net)
      .toArray()) {
      this.removeMember(id)
    }
    await this.peopleChanged()
  }

  async isMember(token: string): Promise<boolean> {
    return !this.heldUntil && !!(await this.memberFor(token))
  }

  markReported(): void {
    if (this.info) this.ctx.storage.kv.put('reported', true)
  }

  /** The admin has dealt with every report, so nothing is kept back any more. */
  async clearReported(): Promise<void> {
    if (this.heldUntil) return this.close('admin')
    if (this.info) this.ctx.storage.kv.delete('reported')
  }

  async close(reason: CloseReason): Promise<void> {
    if (!this.info) return
    if (reason !== 'admin' && !this.heldUntil && this.ctx.storage.kv.get('reported')) return this.hold()
    const { id } = this.info
    this.broadcast({ t: 'closed', reason })
    this.info = undefined
    for (const ws of this.ctx.getWebSockets()) ws.close(4001, 'closed')
    await this.ctx.storage.deleteAlarm()
    await this.ctx.storage.deleteAll()
    await this.directory.removeRoom(id)
  }

  /** Shuts a reported room to everyone but the admin, who gets a day to look before it is erased. */
  private async hold(): Promise<void> {
    this.heldUntil = Date.now() + HOLD_MS
    this.ctx.storage.kv.put('heldUntil', this.heldUntil)
    this.sql.exec('DELETE FROM pushes')
    this.broadcast({ t: 'closed', reason: 'kept' })
    for (const ws of this.ctx.getWebSockets()) ws.close(4001, 'closed')
    await this.ctx.storage.setAlarm(this.heldUntil)
    await this.report(0, Date.now())
    await this.directory.holdRoom(this.info!.id, this.heldUntil)
  }

  // ---- Members' own requests ------------------------------------------------

  override async fetch(request: Request): Promise<Response> {
    if (!this.info || this.heldUntil) return failure('not-found', 404)
    const me = await this.memberFor(request.headers.get('X-Room-Token'))
    if (!me) return failure('signed-out', 401)

    const url = new URL(request.url)
    const [resource, id, action, part] = url.pathname.split('/').slice(4)
    const route = `${request.method} ${[resource, id && ':id', action, part && ':n'].filter(Boolean).join('/')}`
    switch (route) {
      case 'GET ':
        return Response.json({ ok: true })
      case 'GET socket':
        return this.welcome(request, me)
      case 'POST push':
        return this.addPush(request, me)
      case 'DELETE push':
        return this.removePush(request, me)
      case 'GET messages':
        return Response.json(this.page(Number(url.searchParams.get('before')) || undefined))
      case 'POST files':
        return this.startFile(request, me)
      case 'PUT files/:id/parts/:n':
        return this.savePart(request, me, id!, Number(part))
      case 'POST files/:id/finish':
        return this.finishFile(me, id!)
      case 'DELETE files/:id':
        return this.cancelFile(me, id!)
      case 'GET files/:id':
      case 'HEAD files/:id':
        return this.sendFile(request, id!, url.searchParams.has('download'))
      default:
        return failure('not-found', 404)
    }
  }

  /** The admin's way in to a file; the Worker has already checked who is asking. */
  adminFile(id: string, range: string | null, download: boolean): Response {
    const headers = new Headers(range ? { Range: range } : {})
    return this.sendFile(new Request('https://room/', { headers }), id, download)
  }

  private async welcome(request: Request, me: MemberRow): Promise<Response> {
    if (request.headers.get('Upgrade') !== 'websocket') return failure('bad-request', 426)
    const { 0: client, 1: server } = new WebSocketPair()
    const isNew = !this.sql.exec('SELECT 1 FROM members WHERE id = ? AND seen = 1', me.id).toArray().length
    this.ctx.acceptWebSocket(server)
    server.serializeAttachment({ member: me.id, since: Date.now() })
    const { messages, more } = this.page()
    send(server, {
      t: 'welcome',
      me: me.id,
      room: this.info!,
      members: this.members(),
      messages,
      more,
    })
    if (isNew) {
      this.sql.exec('UPDATE members SET seen = 1 WHERE id = ?', me.id)
      this.post(null, '', { kind: 'note', body: `${me.name} ${me.owner ? 'opened the room' : 'came in'}` })
    }
    await this.peopleChanged()
    return new Response(null, { status: 101, webSocket: client })
  }

  override async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    if (!this.info || this.heldUntil || typeof raw !== 'string') return
    const me = this.member(memberOf(ws))
    if (!me) return
    if (!this.spend(me.id)) return send(ws, { t: 'slow' })
    let event: ClientEvent
    try {
      event = clientEvent.parse(JSON.parse(raw))
    } catch {
      return
    }
    if (event.t === 'away') {
      ws.serializeAttachment({ ...(ws.deserializeAttachment() as Seat), away: event.away })
      return
    }
    await this.handle(event, me)
  }

  private async handle(event: ClientEvent, me: MemberRow): Promise<void> {
    switch (event.t) {
      case 'text':
        return this.post(me.id, me.name, { kind: 'text', body: event.body })
      case 'code':
        return this.post(me.id, me.name, { kind: 'code', body: event.body, lang: event.lang })
      case 'typing':
        return this.broadcast({ t: 'typing', id: me.id }, me.id)
      case 'rename':
        if (!event.name || event.name === me.name) return
        this.sql.exec('UPDATE members SET name = ? WHERE id = ?', event.name, me.id)
        this.post(null, '', { kind: 'note', body: `${me.name} is now ${event.name}` })
        return this.broadcast({ t: 'members', members: this.members() })
      case 'delete': {
        const [row] = this.sql.exec<{ member_id: number | null }>(
          'SELECT member_id FROM messages WHERE id = ?',
          event.id,
        )
        if (row && row.member_id !== null && (row.member_id === me.id || me.owner))
          await this.deleteMessage(event.id)
        return
      }
      case 'lock':
        if (!me.owner || event.locked === this.info!.locked) return
        return this.setLocked(event.locked)
      case 'kick': {
        const target = this.member(event.id)
        if (!me.owner || !target || target.owner) return
        this.removeMember(target.id)
        this.post(null, '', { kind: 'note', body: `${target.name} was removed` })
        // They still know the PIN, so the door has to close behind them.
        this.setLocked(true)
        return this.peopleChanged()
      }
      case 'end':
        if (me.owner) await this.close('owner')
    }
  }

  override async webSocketClose(ws: WebSocket): Promise<void> {
    if (this.info && !this.heldUntil) await this.peopleChanged(ws)
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    if (this.info && !this.heldUntil) await this.peopleChanged(ws)
  }

  // ---- Lifetime -------------------------------------------------------------

  override async alarm(): Promise<void> {
    if (!this.info) return
    const now = Date.now()
    if (this.heldUntil) {
      if (now >= this.heldUntil) return this.close('admin')
      return this.ctx.storage.setAlarm(this.heldUntil)
    }
    // Phones that lose signal never say goodbye; missing heartbeats give them away.
    let lastSeen = 0
    const gone = this.ctx.getWebSockets().filter((ws) => {
      const seen = this.lastSeen(ws)
      lastSeen = Math.max(lastSeen, seen)
      return now - seen > HEARTBEAT.staleMs
    })
    for (const ws of gone) ws.close(4000, 'gone')
    await this.dropAbandonedUploads(now)

    const emptySince = this.ctx.storage.kv.get<number>('emptySince')
    if (this.onlineIds(gone).size === 0) {
      const since = emptySince ?? (lastSeen || now)
      if (now - since >= EMPTY_ROOM_MS) return this.close('empty')
      this.ctx.storage.kv.put('emptySince', since)
      await this.ctx.storage.setAlarm(since + EMPTY_ROOM_MS)
      return this.report(0, since)
    }
    await this.ctx.storage.setAlarm(now + CHECK_MS)
    if (gone.length) this.broadcast({ t: 'members', members: this.members(gone) })
  }

  private async peopleChanged(leaving?: WebSocket): Promise<void> {
    const gone = leaving ? [leaving] : []
    const people = this.onlineIds(gone).size
    const wasEmpty = this.ctx.storage.kv.get<number>('emptySince')
    if (people === 0) {
      const since = wasEmpty ?? Date.now()
      this.ctx.storage.kv.put('emptySince', since)
      await this.ctx.storage.setAlarm(since + EMPTY_ROOM_MS)
      return this.report(0, since)
    }
    if (wasEmpty !== undefined) this.ctx.storage.kv.delete('emptySince')
    const alarm = await this.ctx.storage.getAlarm()
    if (wasEmpty !== undefined || alarm === null || alarm > Date.now() + CHECK_MS) {
      await this.ctx.storage.setAlarm(Date.now() + CHECK_MS)
    }
    this.broadcast({ t: 'members', members: this.members(gone) })
    await this.report(people, null)
  }

  private async report(people: number, emptySince: number | null): Promise<void> {
    if (!this.info) return
    const { n } = this.sql
      .exec<{ n: number }>("SELECT COUNT(*) AS n FROM messages WHERE kind != 'note'")
      .one()
    await this.directory.reportRoom(this.info.id, people, n, emptySince)
  }

  // ---- Messages -------------------------------------------------------------

  private post(
    memberId: number | null,
    name: string,
    content:
      | { kind: 'text' | 'note'; body: string }
      | { kind: 'code'; body: string; lang: string }
      | { kind: 'file'; body: string },
  ): void {
    const row = this.sql
      .exec<MessageRow>(
        `INSERT INTO messages (at, member_id, name, kind, body, lang) VALUES (?, ?, ?, ?, ?, ?)
         RETURNING id, at, member_id, name, kind, body, lang`,
        Date.now(),
        memberId,
        name,
        content.kind,
        content.body,
        'lang' in content ? content.lang : null,
      )
      .one()
    const message = this.toMessage(row)
    this.broadcast({ t: 'message', message })
    if (message.kind !== 'note') this.ctx.waitUntil(this.notify(message))
  }

  private page(before = Number.MAX_SAFE_INTEGER): { messages: Message[]; more: boolean } {
    const rows = this.sql
      .exec<MessageRow>(
        `SELECT id, at, member_id, name, kind, body, lang FROM messages
         WHERE id < ? ORDER BY id DESC LIMIT ?`,
        before,
        LIMITS.pageSize + 1,
      )
      .toArray()
    const more = rows.length > LIMITS.pageSize
    return {
      messages: rows
        .slice(0, LIMITS.pageSize)
        .reverse()
        .map((row) => this.toMessage(row)),
      more,
    }
  }

  private toMessage(row: MessageRow): Message {
    const base = { id: row.id, at: row.at, memberId: row.member_id, name: row.name }
    if (row.kind === 'code') return { ...base, kind: 'code', body: row.body, lang: row.lang ?? 'text' }
    if (row.kind !== 'file') return { ...base, kind: row.kind, body: row.body }
    const { id, name, type, size } = this.file(row.body)!
    return { ...base, kind: 'file', file: { id, name, type, size } }
  }

  private async deleteMessage(id: number): Promise<void> {
    const [row] = this.sql.exec<{ kind: string; body: string }>(
      'SELECT kind, body FROM messages WHERE id = ?',
      id,
    )
    if (!row) return
    this.sql.exec('DELETE FROM messages WHERE id = ?', id)
    this.broadcast({ t: 'deleted', id })
    if (row.kind === 'file') await this.dropFile(row.body)
  }

  // ---- Files ----------------------------------------------------------------

  private async startFile(request: Request, me: MemberRow): Promise<Response> {
    const parsed = newFile.safeParse(await request.json().catch(() => null))
    if (!parsed.success) return failure('bad-request', 400)
    const { name, type, size } = parsed.data
    const id = randomToken()
    // Written first so that uploads started together all count towards the room's limit.
    this.sql.exec(
      'INSERT INTO files (id, member_id, name, type, size, at) VALUES (?, ?, ?, ?, ?, ?)',
      id,
      me.id,
      name,
      type,
      size,
      Date.now(),
    )
    const { used } = this.sql.exec<{ used: number }>('SELECT SUM(size) AS used FROM files').one()
    if (used > LIMITS.roomBytes || !(await this.directory.reserve(this.info!.id, size))) {
      this.sql.exec('DELETE FROM files WHERE id = ?', id)
      return failure('no-space', 507)
    }
    return Response.json({ id })
  }

  private async savePart(request: Request, me: MemberRow, id: string, n: number): Promise<Response> {
    const file = this.file(id)
    if (!file || file.ready || file.member_id !== me.id) return failure('not-found', 404)
    const expected = partSize(file.size, n)
    if (!expected || Number(request.headers.get('Content-Length')) !== expected)
      return failure('bad-request', 400)
    const data = await request.arrayBuffer()
    if (data.byteLength !== expected) return failure('bad-request', 400)
    if (!this.file(id)) return failure('not-found', 404)
    this.sql.exec('INSERT OR REPLACE INTO parts (file_id, n, data) VALUES (?, ?, ?)', id, n, data)
    return Response.json({ ok: true })
  }

  private async finishFile(me: MemberRow, id: string): Promise<Response> {
    const file = this.file(id)
    if (!file || file.member_id !== me.id) return failure('not-found', 404)
    if (file.ready) return Response.json({ ok: true })
    const { n } = this.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM parts WHERE file_id = ?', id).one()
    if (n !== Math.ceil(file.size / LIMITS.partBytes)) return failure('bad-request', 409)
    this.sql.exec('UPDATE files SET ready = 1 WHERE id = ?', id)
    this.post(me.id, me.name, { kind: 'file', body: id })
    return Response.json({ ok: true })
  }

  private async cancelFile(me: MemberRow, id: string): Promise<Response> {
    const file = this.file(id)
    if (file && !file.ready && file.member_id === me.id) await this.dropFile(id)
    return Response.json({ ok: true })
  }

  private sendFile(request: Request, id: string, download: boolean): Response {
    const file = this.info && this.file(id)
    if (!file?.ready) return failure('not-found', 404)
    const headers = fileHeaders(file, download)
    const range = parseRange(request.headers.get('Range'), file.size)
    if (range === 'invalid') {
      return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${file.size}` } })
    }
    const { start, end } = range ?? { start: 0, end: file.size - 1 }
    if (range) headers.set('Content-Range', `bytes ${start}-${end}/${file.size}`)
    const status = range ? 206 : 200
    if (request.method === 'HEAD') {
      headers.set('Content-Length', String(end - start + 1))
      return new Response(null, { status, headers })
    }

    // Reads one piece at a time, as fast as the reader takes them, to stay small in memory.
    let at = start
    const stream = new ReadableStream<Uint8Array>({
      pull: (controller) => {
        const n = Math.floor(at / LIMITS.partBytes)
        const [part] = this.info
          ? this.sql.exec<{ data: ArrayBuffer }>('SELECT data FROM parts WHERE file_id = ? AND n = ?', id, n)
          : []
        if (!part) return controller.error(new Error('This file was deleted'))
        const offset = at - n * LIMITS.partBytes
        const bytes = new Uint8Array(part.data).subarray(offset, offset + end - at + 1)
        at += bytes.byteLength
        controller.enqueue(bytes)
        if (at > end) controller.close()
      },
    })
    return new Response(stream.pipeThrough(new FixedLengthStream(end - start + 1)), { status, headers })
  }

  private file(id: string): FileRow | undefined {
    return this.sql
      .exec<FileRow>('SELECT id, member_id, name, type, size, ready FROM files WHERE id = ?', id)
      .toArray()[0]
  }

  private async dropFile(id: string): Promise<void> {
    const file = this.file(id)
    if (!file || !this.info) return
    this.sql.exec('DELETE FROM parts WHERE file_id = ?', id)
    this.sql.exec('DELETE FROM files WHERE id = ?', id)
    await this.directory.release(this.info.id, file.size)
  }

  private async dropAbandonedUploads(now: number): Promise<void> {
    const old = this.sql
      .exec<{ id: string }>('SELECT id FROM files WHERE ready = 0 AND at < ?', now - UPLOAD_MS)
      .toArray()
    for (const { id } of old) await this.dropFile(id)
  }

  // ---- Notifications --------------------------------------------------------

  private async addPush(request: Request, me: MemberRow): Promise<Response> {
    const parsed = pushTarget.safeParse(await request.json().catch(() => null))
    if (!parsed.success) return failure('bad-request', 400)
    const { endpoint, p256dh, auth } = parsed.data
    this.sql.exec(
      'INSERT OR REPLACE INTO pushes (endpoint, member_id, p256dh, auth, site) VALUES (?, ?, ?, ?, ?)',
      endpoint,
      me.id,
      p256dh,
      auth,
      new URL(request.url).origin,
    )
    return Response.json({ ok: true })
  }

  private async removePush(request: Request, me: MemberRow): Promise<Response> {
    const { endpoint } = await request.json<{ endpoint: unknown }>()
    this.sql.exec('DELETE FROM pushes WHERE endpoint = ? AND member_id = ?', String(endpoint), me.id)
    return Response.json({ ok: true })
  }

  /** Reaches everyone who asked for it and does not have the room in front of them. */
  private async notify(message: Message): Promise<void> {
    const now = Date.now()
    const looking = new Set(
      this.ctx
        .getWebSockets()
        .filter((ws) => ws.readyState === WebSocket.OPEN && !(ws.deserializeAttachment() as Seat).away)
        .map(memberOf),
    )
    const targets = this.sql
      .exec<PushTarget & { member_id: number; site: string }>(
        'SELECT endpoint, member_id, p256dh, auth, site FROM pushes WHERE member_id IS NOT ?',
        message.memberId,
      )
      .toArray()
      .filter((t) => !looking.has(t.member_id) && now - (this.pushedAt.get(t.member_id) ?? 0) >= PUSH_GAP_MS)
      .slice(0, PUSH_MAX)
    if (!targets.length || !this.info) return
    for (const { member_id } of targets) this.pushedAt.set(member_id, now)

    const { pin } = this.info
    const body = message.kind === 'file' ? `Sent ${message.file.name}` : message.body
    const short = body.length > 140 ? `${body.slice(0, 140)}…` : body
    const notice = { title: `${message.name} in ${pin}`, body: short, url: `/r/${pin}`, tag: `room-${pin}` }
    this.keys ??= await this.directory.pushKeys()
    const keys = this.keys
    await Promise.all(
      targets.map(async (target) => {
        const alive = await push(target, notice, keys, target.site).catch(() => true)
        if (!alive && this.info) this.sql.exec('DELETE FROM pushes WHERE endpoint = ?', target.endpoint)
      }),
    )
  }

  // ---- People ---------------------------------------------------------------

  private async addMember(net: string, owner: boolean): Promise<string> {
    const token = randomToken()
    const hash = await sha256(token)
    this.sql.exec(
      `INSERT INTO members (token, name, owner, net)
       VALUES (?, 'Guest ' || (SELECT COALESCE(MAX(id), 0) + 1 FROM members), ?, ?)`,
      hash,
      owner ? 1 : 0,
      net,
    )
    return token
  }

  private async memberFor(token: string | null): Promise<MemberRow | undefined> {
    if (!token) return
    const hash = await sha256(token)
    if (!this.info) return
    return this.sql
      .exec<MemberRow>('SELECT id, name, owner, net FROM members WHERE token = ?', hash)
      .toArray()[0]
  }

  private member(id: number): MemberRow | undefined {
    return this.sql.exec<MemberRow>('SELECT id, name, owner, net FROM members WHERE id = ?', id).toArray()[0]
  }

  private members(gone: WebSocket[] = []): Member[] {
    const online = this.onlineIds(gone)
    return this.sql
      .exec<MemberRow>('SELECT id, name, owner, net FROM members WHERE seen = 1 ORDER BY id')
      .toArray()
      .map((row) => toMember(row, online))
  }

  private removeMember(id: number): void {
    // Emptied rather than deleted: ids stay unique and the token stops working.
    this.sql.exec("UPDATE members SET token = '', net = '', seen = 0 WHERE id = ?", id)
    this.sql.exec('DELETE FROM pushes WHERE member_id = ?', id)
    for (const ws of this.ctx.getWebSockets()) {
      if (memberOf(ws) !== id) continue
      send(ws, { t: 'removed' })
      ws.close(4003, 'removed')
    }
  }

  private setLocked(locked: boolean): void {
    if (this.info!.locked === locked) return
    this.save({ ...this.info!, locked })
    this.broadcast({ t: 'locked', locked })
  }

  private onlineIds(gone: WebSocket[] = []): Set<number> {
    const open = this.ctx
      .getWebSockets()
      .filter((ws) => ws.readyState === WebSocket.OPEN && !gone.includes(ws))
    return new Set(open.map(memberOf))
  }

  private lastSeen(ws: WebSocket): number {
    const { since } = ws.deserializeAttachment() as { since: number }
    return Math.max(since, this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? 0)
  }

  /** A burst of 20 events, refilling at 4 a second. */
  private spend(id: number): boolean {
    const now = Date.now()
    const budget = this.budgets.get(id) ?? { left: 20, at: now }
    const left = Math.min(20, budget.left + ((now - budget.at) / 1000) * 4)
    this.budgets.set(id, { left: Math.max(0, left - 1), at: now })
    return left >= 1
  }

  // ---- Plumbing -------------------------------------------------------------

  private get directory() {
    return exports.Directory.getByName('main')
  }

  private save(info: RoomInfo): void {
    this.info = info
    this.ctx.storage.kv.put('info', info)
  }

  private broadcast(event: ServerEvent, except?: number): void {
    const data = JSON.stringify(event)
    for (const ws of this.ctx.getWebSockets()) {
      if (ws.readyState === WebSocket.OPEN && memberOf(ws) !== except) ws.send(data)
    }
  }
}

/** What a connection remembers about itself while the room sleeps. */
type Seat = { member: number; since: number; away?: boolean }

function memberOf(ws: WebSocket): number {
  return (ws.deserializeAttachment() as Seat).member
}

function send(ws: WebSocket, event: ServerEvent): void {
  ws.send(JSON.stringify(event))
}

function toMember(row: MemberRow, online: Set<number>): Member {
  return { id: row.id, name: row.name, owner: row.owner === 1, online: online.has(row.id) }
}

/** Bytes that piece `n` of a file must have, or 0 if there is no such piece. */
function partSize(size: number, n: number): number {
  if (!Number.isInteger(n) || n < 0) return 0
  return Math.max(0, Math.min(LIMITS.partBytes, size - n * LIMITS.partBytes))
}

function failure(error: ErrorCode, status: number): Response {
  return Response.json({ error } satisfies Failure, { status })
}
