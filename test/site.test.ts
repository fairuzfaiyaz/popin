import { evictDurableObject, reset, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test'
import { exports } from 'cloudflare:workers'
import { afterEach, describe, expect, it } from 'vitest'
import { EMPTY_ROOM_MS, LIMITS, type ServerEvent, type Transcript } from '../src/shared/protocol'
import type { Room } from '../src/worker/room'

const SITE = 'https://site.test'
afterEach(() => reset())

type Person = { id: string; pin: string; cookie: string; ip: string }

function call(
  path: string,
  init: {
    method?: string
    body?: unknown
    cookie?: string
    ip?: string
    headers?: Record<string, string>
  } = {},
) {
  const raw = init.body instanceof Uint8Array
  return exports.default.fetch(
    new Request(SITE + path, {
      method: init.method ?? 'GET',
      headers: {
        Origin: SITE,
        'CF-Connecting-IP': init.ip ?? '1.1.1.1',
        ...(init.cookie ? { Cookie: init.cookie } : {}),
        ...init.headers,
      },
      body: raw ? (init.body as Uint8Array) : init.body === undefined ? undefined : JSON.stringify(init.body),
    }),
  )
}

async function entered(response: Response, ip: string): Promise<Person> {
  expect(response.status).toBe(200)
  const cookie = response.headers.get('Set-Cookie')!.split(';')[0]!
  return { ...((await response.json()) as { id: string; pin: string }), cookie, ip }
}
const create = async (ip = '1.1.1.1') => entered(await call('/api/rooms', { method: 'POST', ip }), ip)
const join = async (pin: string, ip = '2.2.2.2') =>
  entered(await call('/api/join', { method: 'POST', body: { pin }, ip }), ip)
const tryPin = (pin: string, ip: string) => call('/api/join', { method: 'POST', body: { pin }, ip })

async function connect(person: Person) {
  const response = await call(`/api/rooms/${person.id}/socket`, {
    cookie: person.cookie,
    ip: person.ip,
    headers: { Upgrade: 'websocket' },
  })
  expect(response.status).toBe(101)
  const ws = response.webSocket!
  const events: ServerEvent[] = []
  ws.addEventListener('message', (e) => events.push(JSON.parse(e.data as string)))
  ws.accept()
  const see = async <T extends ServerEvent['t']>(
    t: T,
    match: (e: Extract<ServerEvent, { t: T }>) => boolean = () => true,
  ) =>
    expect
      .poll(() => events.find((e) => e.t === t && match(e as Extract<ServerEvent, { t: T }>)))
      .toBeTruthy()
      .then(
        () =>
          events.find((e) => e.t === t && match(e as Extract<ServerEvent, { t: T }>)) as Extract<
            ServerEvent,
            { t: T }
          >,
      )
  return { ws, events, see, send: (e: object) => ws.send(JSON.stringify(e)) }
}

const stubOf = (id: string) => exports.Room.getByName(id) as DurableObjectStub<Room>

async function upload(
  person: Person,
  bytes: Uint8Array,
  name = 'data.bin',
  type = 'application/octet-stream',
) {
  const base = `/api/rooms/${person.id}/files`
  const started = await call(base, {
    method: 'POST',
    cookie: person.cookie,
    body: { name, type, size: bytes.length },
  })
  if (started.status !== 200) return { status: started.status, id: '' }
  const { id } = (await started.json()) as { id: string }
  for (let n = 0; n * LIMITS.partBytes < bytes.length; n++) {
    const part = bytes.slice(n * LIMITS.partBytes, (n + 1) * LIMITS.partBytes)
    const sent = await call(`${base}/${id}/parts/${n}`, {
      method: 'PUT',
      cookie: person.cookie,
      body: part,
      headers: { 'Content-Length': String(part.length) },
    })
    expect(sent.status).toBe(200)
  }
  return {
    status: (await call(`${base}/${id}/finish`, { method: 'POST', cookie: person.cookie })).status,
    id,
  }
}

describe('rooms', () => {
  it('lets two people talk, and shows history to whoever comes later', async () => {
    const owner = await create()
    expect(owner.pin).toMatch(/^\d{4}$/)
    const a = await connect(owner)
    const b = await connect(await join(owner.pin))
    a.send({ t: 'code', body: 'let x = 1', lang: 'ts' })
    await b.see('message', (e) => e.message.kind === 'code' && e.message.body === 'let x = 1')
    const c = await connect(await join(owner.pin, '3.3.3.3'))
    const welcome = await c.see('welcome')
    expect(welcome.messages.some((m) => m.kind === 'code')).toBe(true)
    expect(welcome.members.map((m) => m.name)).toEqual(['Guest 1', 'Guest 2'])
  })

  it('lets people in by link key as well', async () => {
    const owner = await create()
    const { room } = await (await connect(owner)).see('welcome')
    const joined = await call('/api/join', { method: 'POST', body: { key: room.key }, ip: '4.4.4.4' })
    expect(((await joined.json()) as { id: string }).id).toBe(owner.id)
  })

  it('keeps strangers out of a room they have not joined', async () => {
    const owner = await create()
    expect((await call(`/api/rooms/${owner.id}/messages`)).status).toBe(401)
    expect((await call(`/api/rooms/${owner.id}/messages`, { cookie: 'room=nonsense' })).status).toBe(401)
    const other = await create('9.9.9.9')
    expect((await call(`/api/rooms/${owner.id}/messages`, { cookie: other.cookie })).status).toBe(401)
  })

  it('refuses requests from other sites', async () => {
    expect(
      (await call('/api/rooms', { method: 'POST', headers: { Origin: 'https://evil.test' } })).status,
    ).toBe(400)
  })

  it('locks, and removing someone locks too and cancels their access', async () => {
    const owner = await create()
    const a = await connect(owner)
    const guest = await join(owner.pin)
    const b = await connect(guest)
    const { me } = await b.see('welcome')
    b.send({ t: 'lock', locked: true })
    b.send({ t: 'end' })
    a.send({ t: 'kick', id: me })
    await b.see('removed')
    await a.see('locked', (e) => e.locked)
    expect(a.events.some((e) => e.t === 'closed')).toBe(false)
    expect((await call(`/api/rooms/${owner.id}`, { cookie: guest.cookie })).status).toBe(401)
    expect((await tryPin(owner.pin, '5.5.5.5')).status).toBe(423)
  })

  it('only lets the author or the owner delete a message', async () => {
    const owner = await create()
    const a = await connect(owner)
    const b = await connect(await join(owner.pin))
    a.send({ t: 'text', body: 'mine' })
    const { message } = await b.see('message', (e) => e.message.kind === 'text')
    b.send({ t: 'delete', id: message.id })
    b.send({ t: 'text', body: 'after' })
    await a.see('message', (e) => e.message.kind === 'text' && e.message.body === 'after')
    expect(a.events.some((e) => e.t === 'deleted')).toBe(false)
    a.send({ t: 'delete', id: message.id })
    await b.see('deleted', (e) => e.id === message.id)
  })
})

describe('self-destruction', () => {
  const rewind = (id: string, ms: number) =>
    runInDurableObject(stubOf(id), (_, state) => {
      const since = state.storage.kv.get<number>('emptySince')
      if (since) state.storage.kv.put('emptySince', since - ms)
    })

  it('erases everything ten minutes after the last person leaves', async () => {
    const owner = await create()
    const a = await connect(owner)
    await a.see('welcome')
    await upload(owner, new Uint8Array(5000))
    a.ws.close()
    await expect
      .poll(() => runInDurableObject(stubOf(owner.id), (_, s) => s.storage.kv.get('emptySince') ?? null))
      .toBeTruthy()
    const at = await runInDurableObject(stubOf(owner.id), (_, s) => s.storage.getAlarm())
    expect(at! - Date.now()).toBeGreaterThan(EMPTY_ROOM_MS - 10_000)

    await rewind(owner.id, EMPTY_ROOM_MS)
    await runDurableObjectAlarm(stubOf(owner.id))
    expect((await call(`/api/rooms/${owner.id}`, { cookie: owner.cookie })).status).toBe(404)
    expect((await tryPin(owner.pin, '6.6.6.6')).status).toBe(404)
    const tables = await runInDurableObject(stubOf(owner.id), (_, s) =>
      s.storage.sql
        .exec("SELECT name FROM sqlite_master WHERE name IN ('messages','files','parts','members')")
        .toArray(),
    )
    expect(tables).toEqual([])
    expect(await exports.Directory.getByName('main').overview()).toMatchObject({ rooms: [], bytes: 0 })
  })

  it('stays while someone is there, and survives sleeping', async () => {
    const owner = await create()
    const a = await connect(owner)
    await a.see('members')
    await runDurableObjectAlarm(stubOf(owner.id))
    await evictDurableObject(stubOf(owner.id))
    a.send({ t: 'text', body: 'still here' })
    await a.see('message', (e) => e.message.kind === 'text')
  })

  it('cancels the countdown when someone comes back', async () => {
    const owner = await create()
    const a = await connect(owner)
    await a.see('members')
    a.ws.close()
    await expect
      .poll(() => runInDurableObject(stubOf(owner.id), (_, s) => s.storage.kv.get('emptySince') ?? null))
      .toBeTruthy()
    await rewind(owner.id, EMPTY_ROOM_MS)
    const back = await connect(owner)
    await back.see('members')
    await runDurableObjectAlarm(stubOf(owner.id))
    expect((await call(`/api/rooms/${owner.id}`, { cookie: owner.cookie })).status).toBe(200)
  })
})

describe('files', () => {
  it('stores in pieces and returns the same bytes, whole or in part', async () => {
    const owner = await create()
    const bytes = new Uint8Array(LIMITS.partBytes * 2 + 1234)
    for (let i = 0; i < bytes.length; i += 997) bytes[i] = i % 251
    const { id, status } = await upload(owner, bytes, 'résumé "1".bin')
    expect(status).toBe(200)
    const path = `/api/rooms/${owner.id}/files/${id}`
    const whole = await call(path, { cookie: owner.cookie })
    expect(whole.headers.get('Content-Disposition')).toContain('attachment')
    expect(new Uint8Array(await whole.arrayBuffer())).toEqual(bytes)
    const from = LIMITS.partBytes - 10
    const some = await call(path, { cookie: owner.cookie, headers: { Range: `bytes=${from}-${from + 19}` } })
    expect(some.status).toBe(206)
    expect(new Uint8Array(await some.arrayBuffer())).toEqual(bytes.slice(from, from + 20))
  })

  it('never shows a page or an SVG in place', async () => {
    const owner = await create()
    const { id } = await upload(
      owner,
      new TextEncoder().encode('<script>1</script>'),
      'x.svg',
      'image/svg+xml',
    )
    const response = await call(`/api/rooms/${owner.id}/files/${id}`, { cookie: owner.cookie })
    expect(response.headers.get('Content-Type')).toBe('application/octet-stream')
    await response.arrayBuffer()
  })

  it('enforces the file and room limits', async () => {
    const owner = await create()
    const start = (size: number) =>
      call(`/api/rooms/${owner.id}/files`, {
        method: 'POST',
        cookie: owner.cookie,
        body: { name: 'a', type: '', size },
      })
    expect((await start(LIMITS.fileBytes + 1)).status).toBe(400)
    const all = await Promise.all(Array.from({ length: 6 }, () => start(LIMITS.fileBytes)))
    expect(all.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 200, 507])
  })
})

describe('guessing', () => {
  it('stops a network after five wrong PINs, even with the right one', async () => {
    const owner = await create()
    const wrong = owner.pin === '0000' ? '0001' : '0000'
    for (let i = 0; i < 5; i++) expect((await tryPin(wrong, '7.7.7.7')).status).toBe(404)
    expect((await tryPin(owner.pin, '7.7.7.7')).status).toBe(429)
    expect((await tryPin(owner.pin, '8.8.8.8')).status).toBe(200)
  })

  it('treats one IPv6 network as one guesser', async () => {
    const owner = await create()
    const wrong = owner.pin === '0000' ? '0001' : '0000'
    for (let i = 0; i < 5; i++) await tryPin(wrong, `2001:db8::${i + 1}`)
    expect((await tryPin(owner.pin, '2001:db8:0:0:ffff::1')).status).toBe(429)
    expect((await tryPin(owner.pin, '2001:db8:0:1::1')).status).toBe(200)
  })
})

describe('admin', () => {
  const signIn = (password: string, ip = '1.1.1.1') =>
    call('/api/admin/session', { method: 'POST', body: { password }, ip })

  it('is closed without the password, and stops guessing', async () => {
    expect((await call('/api/admin/overview')).status).toBe(401)
    for (let i = 0; i < 5; i++) expect((await signIn('nope')).status).toBe(401)
    expect((await signIn('correct horse')).status).toBe(429)
  })

  it('reads messages, blocks people and closes rooms', async () => {
    const cookie = (await signIn('correct horse')).headers.get('Set-Cookie')!.split(';')[0]!
    const owner = await create()
    const a = await connect(owner)
    const b = await connect(await join(owner.pin, '2.2.2.2'))
    a.send({ t: 'text', body: 'hello' })
    await b.see('message', (e) => e.message.kind === 'text')
    const path = `/api/admin/rooms/${owner.id}`
    const { messages, members } = (await (await call(path, { cookie })).json()) as Transcript
    expect(messages.some((m) => m.kind === 'text' && m.body === 'hello')).toBe(true)

    await call(`${path}/block`, { method: 'POST', cookie, body: { net: members[1]!.net } })
    await b.see('removed')
    expect((await tryPin(owner.pin, '2.2.2.2')).status).toBe(403)

    await call(path, { method: 'DELETE', cookie })
    await a.see('closed', (e) => e.reason === 'admin')
    expect(await exports.Directory.getByName('main').overview()).toMatchObject({ rooms: [] })
  })
})
