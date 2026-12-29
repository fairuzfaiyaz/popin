import { exports } from 'cloudflare:workers'
import { type Context, Hono } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { createMiddleware } from 'hono/factory'
import type { ErrorCode, Failure, Joined } from '../shared/protocol'
import { randomToken } from './crypto'
import { joinRequest, pushTarget, reportRequest } from './schema'

export { Directory } from './directory'
export { Room } from './room'

type App = { Bindings: Env }

const STATUS: Record<ErrorCode, 400 | 401 | 403 | 404 | 423 | 429 | 503 | 507> = {
  'bad-request': 400,
  'signed-out': 401,
  'wrong-password': 401,
  blocked: 403,
  'not-found': 404,
  locked: 423,
  full: 423,
  'too-many-tries': 429,
  'too-many-rooms': 429,
  'too-many-reports': 429,
  'site-full': 503,
  paused: 503,
  'no-space': 507,
}

const ADMIN_COOKIE = 'admin'
const ADMIN_PATH = '/api/admin'
const directory = () => exports.Directory.getByName('main')
const roomById = (id: string) => exports.Room.getByName(id)
const ipOf = (c: Context<App>) => c.req.header('CF-Connecting-IP') ?? 'local'
const siteOf = (c: Context<App>) => new URL(c.req.url).origin
const fail = (c: Context<App>, failure: Failure) => c.json(failure, STATUS[failure.error])

const app = new Hono<App>().basePath('/api')

/** Only our own pages may change anything or open a socket. */
app.use(async (c, next) => {
  const changes = !['GET', 'HEAD'].includes(c.req.method) || c.req.header('Upgrade') === 'websocket'
  if (changes && c.req.header('Origin') !== new URL(c.req.url).origin)
    return fail(c, { error: 'bad-request' })
  await next()
})

function enter(c: Context<App>, id: string, pin: string, token: string) {
  setCookie(c, 'room', token, {
    path: `/api/rooms/${id}`,
    httpOnly: true,
    secure: true,
    sameSite: 'Strict',
    maxAge: 7 * 24 * 3600,
  })
  return c.json({ id, pin } satisfies Joined)
}

app.post('/rooms', async (c) => {
  const entry = await directory().createRoom(ipOf(c))
  if ('error' in entry) return fail(c, entry)
  try {
    return enter(c, entry.id, entry.pin, await roomById(entry.id).open(entry))
  } catch (error) {
    await directory().removeRoom(entry.id)
    throw error
  }
})

app.post('/join', async (c) => {
  const by = joinRequest.safeParse(await c.req.json().catch(() => null))
  if (!by.success) return fail(c, { error: 'bad-request' })
  const found = await directory().findRoom(ipOf(c), by.data)
  if ('error' in found) return fail(c, found)
  const joined = await roomById(found.id).join(found.net)
  if ('error' in joined) return fail(c, joined)
  return enter(c, found.id, joined.pin, joined.token)
})

app.get('/push-key', async (c) => c.json({ key: (await directory().pushKeys()).publicKey }))

app.post('/rooms/:id/report', async (c) => {
  const report = reportRequest.safeParse(await c.req.json().catch(() => null))
  if (!report.success) return fail(c, { error: 'bad-request' })
  const id = c.req.param('id')
  const token = getCookie(c, 'room')
  // Only someone who has been let in can report, and the room keeps itself from then on.
  if (!/^[\w-]{22}$/.test(id) || !token || !(await roomById(id).isMember(token)))
    return fail(c, { error: 'signed-out' })
  const refused = await directory().report(ipOf(c), id, report.data, siteOf(c))
  if (refused) return fail(c, refused)
  await roomById(id).markReported()
  return c.json({ ok: true })
})

app.all('/rooms/:id/*', (c) => toRoom(c))
app.all('/rooms/:id', (c) => toRoom(c))

async function toRoom(c: Context<App>) {
  const id = c.req.param('id') ?? ''
  const token = getCookie(c, 'room')
  if (!/^[\w-]{22}$/.test(id)) return fail(c, { error: 'not-found' })
  if (!token) return fail(c, { error: 'signed-out' })
  // Asked on the way in only: checking every file piece would double the requests.
  const entering = c.req.header('Upgrade') || c.req.path === `/api/rooms/${id}`
  if (entering && !(await directory().isAllowed(ipOf(c)))) return fail(c, { error: 'blocked' })
  const request = new Request(c.req.raw)
  request.headers.set('X-Room-Token', token)
  return roomById(id).fetch(request)
}

// ---- Admin ------------------------------------------------------------------

app.post('/admin/session', async (c) => {
  const { password } = await c.req.json<{ password?: unknown }>().catch(() => ({ password: '' }))
  const result = await directory().adminSignIn(ipOf(c), String(password ?? ''))
  if ('error' in result) return fail(c, result)
  setCookie(c, ADMIN_COOKIE, result.token, {
    path: ADMIN_PATH,
    httpOnly: true,
    secure: true,
    sameSite: 'Strict',
    maxAge: result.maxAge,
  })
  return c.json({ ok: true })
})

const adminOnly = createMiddleware<App>(async (c, next) => {
  const token = getCookie(c, ADMIN_COOKIE)
  if (!token || !(await directory().isAdmin(token))) return fail(c, { error: 'signed-out' })
  await next()
})
const admin = new Hono<App>().use(adminOnly)

admin.delete('/session', async (c) => {
  await directory().adminSignOut(getCookie(c, ADMIN_COOKIE)!)
  deleteCookie(c, ADMIN_COOKIE, { path: ADMIN_PATH })
  return c.json({ ok: true })
})

admin.get('/overview', async (c) => c.json(await directory().overview()))

admin.put('/paused', async (c) => {
  const { paused } = await c.req.json<{ paused: unknown }>()
  await directory().setPaused(paused === true)
  return c.json({ ok: true })
})

admin.get('/rooms/:id', async (c) => {
  const transcript = await roomById(c.req.param('id')).transcript(Number(c.req.query('before')) || undefined)
  return transcript ? c.json(transcript) : fail(c, { error: 'not-found' })
})

admin.delete('/rooms/:id', async (c) => {
  await roomById(c.req.param('id')).close('admin')
  // Also clears a listing whose room is already gone.
  await directory().removeRoom(c.req.param('id'))
  return c.json({ ok: true })
})

admin.delete('/rooms/:id/messages/:message', async (c) => {
  await roomById(c.req.param('id')).adminDelete(Number(c.req.param('message')))
  return c.json({ ok: true })
})

admin.get('/rooms/:id/files/:file', (c) =>
  roomById(c.req.param('id')).adminFile(
    c.req.param('file'),
    c.req.header('Range') ?? null,
    c.req.query('download') !== undefined,
  ),
)

admin.post('/rooms/:id/block', async (c) => {
  const { net } = await c.req.json<{ net: unknown }>()
  if (typeof net !== 'string' || !net) return fail(c, { error: 'bad-request' })
  await directory().block(net)
  await roomById(c.req.param('id')).adminRemove(net)
  return c.json({ ok: true })
})

admin.delete('/reports/:report', async (c) => {
  const settled = await directory().dismissReport(Number(c.req.param('report')))
  if (settled) await roomById(settled).clearReported()
  return c.json({ ok: true })
})

admin.post('/push', async (c) => {
  const target = pushTarget.safeParse(await c.req.json().catch(() => null))
  if (!target.success) return fail(c, { error: 'bad-request' })
  await directory().addAdminPush(target.data)
  return c.json({ ok: true })
})

admin.delete('/push', async (c) => {
  const { endpoint } = await c.req.json<{ endpoint: unknown }>()
  await directory().removeAdminPush(String(endpoint))
  return c.json({ ok: true })
})

admin.delete('/blocks/:net', async (c) => {
  await directory().unblock(c.req.param('net'))
  return c.json({ ok: true })
})

app.route('/admin', admin)
app.notFound((c) => fail(c as Context<App>, { error: 'not-found' }))
app.onError((error, c) => {
  const ref = randomToken(4)
  console.error(ref, error)
  return c.json({ error: 'server', ref }, 500)
})

export default app
