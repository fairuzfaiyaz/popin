import { DurableObject } from 'cloudflare:workers'
import {
  type AdminOverview,
  type AdminRoom,
  type Failure,
  type JoinRequest,
  LIMITS,
} from '../shared/protocol'
import { networkOf, randomPin, randomToken, sameSecret, sha256 } from './crypto'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const ADMIN_SESSION_MS = 12 * HOUR
const BLOCK_MS = DAY

/** Each rule: at most `max` hits per `windowMs` from one network. */
const RULES = {
  pinShort: { max: 5, windowMs: 10 * MINUTE },
  pinDay: { max: 20, windowMs: DAY },
  create: { max: 10, windowMs: HOUR },
  admin: { max: 5, windowMs: 15 * MINUTE },
} as const
type Rule = keyof typeof RULES

type Entry = { id: string; pin: string; key: string; net: string }

/**
 * The single front desk: which PIN opens which room, who has guessed too often,
 * how much space is in use, and who is signed in as admin.
 */
export class Directory extends DurableObject<Env> {
  private sql = this.ctx.storage.sql
  private salt = ''

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS rooms (
        id TEXT PRIMARY KEY, pin TEXT NOT NULL UNIQUE, key TEXT NOT NULL UNIQUE,
        created_at INTEGER NOT NULL, people INTEGER NOT NULL DEFAULT 0,
        messages INTEGER NOT NULL DEFAULT 0, bytes INTEGER NOT NULL DEFAULT 0,
        empty_since INTEGER
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS hits (
        id TEXT PRIMARY KEY, count INTEGER NOT NULL, reset_at INTEGER NOT NULL
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS blocks (net TEXT PRIMARY KEY, until INTEGER NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, until INTEGER NOT NULL) WITHOUT ROWID;
    `)
    this.salt = ctx.storage.kv.get<string>('salt') ?? randomToken()
    ctx.storage.kv.put('salt', this.salt)
  }

  async createRoom(ip: string): Promise<Entry | Failure> {
    const net = await this.netId(ip)
    if (this.isBlocked(net)) return { error: 'blocked' }
    if (this.ctx.storage.kv.get('paused')) return { error: 'paused' }
    const wait = this.waitFor('create', net)
    if (wait) return { error: 'too-many-rooms', retryAt: wait }
    const { active } = this.sql.exec<{ active: number }>('SELECT COUNT(*) AS active FROM rooms').one()
    if (active >= LIMITS.activeRooms) return { error: 'site-full' }

    this.hit('create', net)
    let pin = randomPin()
    while (this.sql.exec('SELECT 1 FROM rooms WHERE pin = ?', pin).toArray().length) pin = randomPin()
    const room = { id: randomToken(), pin, key: randomToken() }
    this.sql.exec(
      'INSERT INTO rooms (id, pin, key, created_at, empty_since) VALUES (?, ?, ?, ?, ?)',
      room.id,
      room.pin,
      room.key,
      Date.now(),
      Date.now(),
    )
    await this.scheduleSweep()
    return { ...room, net }
  }

  async findRoom(ip: string, by: JoinRequest): Promise<{ id: string; net: string } | Failure> {
    const net = await this.netId(ip)
    if (this.isBlocked(net)) return { error: 'blocked' }
    if ('key' in by) {
      const [room] = this.sql.exec<{ id: string }>('SELECT id FROM rooms WHERE key = ?', by.key)
      return room ? { id: room.id, net } : { error: 'not-found' }
    }

    // Checked before looking, and right guesses never reset it: otherwise someone
    // could open their own room between guesses to win back attempts.
    const wait = this.waitFor('pinShort', net) || this.waitFor('pinDay', net)
    if (wait) return { error: 'too-many-tries', retryAt: wait }
    const [room] = this.sql.exec<{ id: string }>('SELECT id FROM rooms WHERE pin = ?', by.pin)
    if (room) return { id: room.id, net }
    this.hit('pinShort', net)
    this.hit('pinDay', net)
    this.countWrongPin()
    await this.scheduleSweep()
    return { error: 'not-found' }
  }

  async isAllowed(ip: string): Promise<boolean> {
    return !this.isBlocked(await this.netId(ip))
  }

  reportRoom(id: string, people: number, messages: number, emptySince: number | null): void {
    this.sql.exec(
      'UPDATE rooms SET people = ?, messages = ?, empty_since = ? WHERE id = ?',
      people,
      messages,
      emptySince,
      id,
    )
  }

  /** Books space before an upload starts. False means the site is out of room. */
  reserve(id: string, bytes: number): boolean {
    if (this.totalBytes() + bytes > LIMITS.siteBytes) return false
    return this.sql.exec('UPDATE rooms SET bytes = bytes + ? WHERE id = ?', bytes, id).rowsWritten > 0
  }

  release(id: string, bytes: number): void {
    this.sql.exec('UPDATE rooms SET bytes = MAX(0, bytes - ?) WHERE id = ?', bytes, id)
  }

  removeRoom(id: string): void {
    this.sql.exec('DELETE FROM rooms WHERE id = ?', id)
  }

  async adminSignIn(ip: string, password: string): Promise<{ token: string; maxAge: number } | Failure> {
    const net = await this.netId(ip)
    const wait = this.waitFor('admin', net)
    if (wait) return { error: 'too-many-tries', retryAt: wait }
    // Counted before the comparison so parallel guesses cannot slip past the limit.
    this.hit('admin', net)
    await this.scheduleSweep()
    const expected = this.env.ADMIN_PASSWORD
    if (!expected || !(await sameSecret(password, expected))) return { error: 'wrong-password' }
    this.sql.exec('DELETE FROM hits WHERE id = ?', `admin:${net}`)
    const token = randomToken(32)
    this.sql.exec(
      'INSERT INTO sessions (hash, until) VALUES (?, ?)',
      await this.sessionHash(token),
      Date.now() + ADMIN_SESSION_MS,
    )
    return { token, maxAge: ADMIN_SESSION_MS / 1000 }
  }

  async isAdmin(token: string): Promise<boolean> {
    const hash = await this.sessionHash(token)
    return (
      this.sql.exec('SELECT 1 FROM sessions WHERE hash = ? AND until > ?', hash, Date.now()).toArray()
        .length > 0
    )
  }

  async adminSignOut(token: string): Promise<void> {
    this.sql.exec('DELETE FROM sessions WHERE hash = ?', await this.sessionHash(token))
  }

  overview(): AdminOverview {
    const rooms = this.sql
      .exec<AdminRoom>(
        `SELECT id, pin, created_at AS createdAt, people, messages, bytes, empty_since AS emptySince
         FROM rooms ORDER BY created_at DESC`,
      )
      .toArray()
    const blocks = this.sql
      .exec<{ net: string; until: number }>(
        'SELECT net, until FROM blocks WHERE until > ? ORDER BY until DESC',
        Date.now(),
      )
      .toArray()
    const [wrong] = this.sql.exec<{ count: number }>(
      "SELECT count FROM hits WHERE id = 'wrong-pins' AND reset_at > ?",
      Date.now(),
    )
    return {
      paused: this.ctx.storage.kv.get<boolean>('paused') ?? false,
      rooms,
      bytes: this.totalBytes(),
      wrongPins: wrong?.count ?? 0,
      blocks,
    }
  }

  setPaused(paused: boolean): void {
    this.ctx.storage.kv.put('paused', paused)
  }

  async block(net: string): Promise<void> {
    this.sql.exec('INSERT OR REPLACE INTO blocks (net, until) VALUES (?, ?)', net, Date.now() + BLOCK_MS)
    await this.scheduleSweep()
  }

  unblock(net: string): void {
    this.sql.exec('DELETE FROM blocks WHERE net = ?', net)
  }

  /** Forgets expired counters, so nothing about visitors is kept for longer than a day. */
  override async alarm(): Promise<void> {
    const now = Date.now()
    this.sql.exec('DELETE FROM hits WHERE reset_at <= ?', now)
    this.sql.exec('DELETE FROM blocks WHERE until <= ?', now)
    this.sql.exec('DELETE FROM sessions WHERE until <= ?', now)
    const [left] = this.sql.exec<{ n: number }>(
      'SELECT (SELECT COUNT(*) FROM hits) + (SELECT COUNT(*) FROM blocks) + (SELECT COUNT(*) FROM sessions) AS n',
    )
    if (left?.n) await this.ctx.storage.setAlarm(now + HOUR)
  }

  private async scheduleSweep(): Promise<void> {
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + HOUR)
  }

  private totalBytes(): number {
    return this.sql.exec<{ n: number }>('SELECT COALESCE(SUM(bytes), 0) AS n FROM rooms').one().n
  }

  /** Addresses are only ever kept as a salted hash. */
  private async netId(ip: string): Promise<string> {
    return (await sha256(`${this.salt}:${networkOf(ip)}`)).slice(0, 16)
  }

  /** Mixing in the password signs everyone out when it changes. */
  private sessionHash(token: string): Promise<string> {
    return sha256(`${token}:${this.env.ADMIN_PASSWORD}`)
  }

  private isBlocked(net: string): boolean {
    return (
      this.sql.exec('SELECT 1 FROM blocks WHERE net = ? AND until > ?', net, Date.now()).toArray().length > 0
    )
  }

  /** When the caller may try again, or 0 if they may now. */
  private waitFor(rule: Rule, net: string): number {
    const [row] = this.sql.exec<{ count: number; reset_at: number }>(
      'SELECT count, reset_at FROM hits WHERE id = ?',
      `${rule}:${net}`,
    )
    return row && row.reset_at > Date.now() && row.count >= RULES[rule].max ? row.reset_at : 0
  }

  private hit(rule: Rule, net: string): void {
    this.count(`${rule}:${net}`, RULES[rule].windowMs)
  }

  private countWrongPin(): void {
    this.count('wrong-pins', HOUR)
  }

  private count(id: string, windowMs: number): void {
    const now = Date.now()
    this.sql.exec(
      `INSERT INTO hits (id, count, reset_at) VALUES (?1, 1, ?2)
       ON CONFLICT (id) DO UPDATE SET
         count = CASE WHEN reset_at <= ?3 THEN 1 ELSE count + 1 END,
         reset_at = CASE WHEN reset_at <= ?3 THEN ?2 ELSE reset_at END`,
      id,
      now + windowMs,
      now,
    )
  }
}
