import { readFileSync } from 'node:fs'
import { devices, expect, type Page, test } from '@playwright/test'

const SHOTS = process.env.SHOTS
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` })
}
const say = async (page: Page, text: string) => {
  await page.getByLabel('Message', { exact: true }).fill(text)
  await page.getByRole('button', { name: 'Send' }).click()
}
const noSideways = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)

test('two people share a room, from opening it to erasing it', async ({ browser }) => {
  const problems: string[] = []
  const pc = await (await browser.newContext({ viewport: { width: 1360, height: 850 } })).newPage()
  const { defaultBrowserType: _, ...iphone } = devices['iPhone 14']
  const phone = await (await browser.newContext(iphone)).newPage()
  for (const page of [pc, phone]) {
    page.on('pageerror', (e) => problems.push(e.message))
    page.on('console', (m) => m.type() === 'error' && problems.push(m.text()))
  }

  await pc.goto('/')
  await phone.goto('/')
  await shot(pc, 'home-pc')
  await shot(phone, 'home-phone')
  await noSideways(phone)
  await pc.getByRole('button', { name: 'Create a room' }).click()
  await pc.waitForURL(/\/r\/\d{4}$/)
  await expect(pc.getByRole('heading', { name: 'Your room is open' })).toBeVisible()
  await shot(pc, 'new-pc')
  const pin = pc.url().slice(-4)

  await phone.getByLabel('Room number').pressSequentially(pin)
  await phone.waitForURL(`**/r/${pin}`)
  await expect(phone.getByText('2 people here')).toBeVisible()

  await say(phone, 'Made it. Can you send me that config?')
  await say(pc, 'Yes, two seconds. Docs are at https://vite.dev/config/ too.')
  await say(
    pc,
    "```ts\nimport { defineConfig } from 'vite'\n\nexport default defineConfig({\n  server: { port: 5173 },\n})\n```",
  )
  await expect(phone.locator('figure.code')).toContainText('5173')
  await expect(phone.locator('figure.code span[style]').first()).toBeVisible()

  const big = Buffer.alloc(5_000_000, 'popin!')
  await pc.locator('input[type=file]').setInputFiles([
    { name: 'photo.png', mimeType: 'image/png', buffer: readFileSync('e2e/photo.png') },
    { name: 'backup.zip', mimeType: 'application/zip', buffer: big },
  ])
  await expect(phone.getByRole('link', { name: /backup.zip/ })).toBeVisible()
  await expect(phone.getByRole('img', { name: 'photo.png' })).toBeVisible()
  const [download] = await Promise.all([
    phone.waitForEvent('download'),
    phone.getByRole('link', { name: /backup.zip/ }).click(),
  ])
  expect(readFileSync(await download.path()).equals(big)).toBe(true)

  await phone.getByRole('button', { name: 'Invite' }).click()
  await phone.getByLabel('Your name in this room').fill('Rafi')
  await phone.getByLabel('Your name in this room').press('Enter')
  await shot(phone, 'panel-phone')
  await phone.getByRole('button', { name: 'Close' }).click()
  await expect(pc.getByRole('listitem').filter({ hasText: /^Rafi/ })).toBeVisible()
  await say(phone, 'Got everything, thanks!')
  await expect(pc.getByText('Got everything, thanks!')).toBeVisible()
  await pc.waitForTimeout(400)
  await shot(pc, 'room-pc')
  await shot(phone, 'room-phone')
  await noSideways(phone)

  await phone.reload()
  await expect(phone.getByText('Got everything, thanks!')).toBeVisible()

  const admin = await (await browser.newContext({ viewport: { width: 1360, height: 850 } })).newPage()
  await admin.goto('/admin')
  await admin.getByLabel('Password').fill('change-me-locally')
  await admin.getByRole('button', { name: 'Sign in' }).click()
  await admin.getByRole('button', { name: new RegExp(pin) }).click()
  await expect(admin.getByText('Got everything, thanks!')).toBeVisible()
  await expect(admin.getByRole('img', { name: 'photo.png' })).toBeVisible()
  await admin.waitForTimeout(400)
  await shot(admin, 'admin-pc')
  await admin.setViewportSize({ width: 390, height: 844 })
  await noSideways(admin)
  await admin.getByRole('button', { name: 'Back' }).click()
  await shot(admin, 'admin-phone')

  expect(problems).toEqual([])
  await pc.getByRole('button', { name: 'End room' }).click()
  await pc.getByRole('button', { name: 'Erase everything?' }).click()
  await expect(phone.getByText(/Everything in it is erased/)).toBeVisible()
  await shot(phone, 'ended-phone')
})

test('an invite link walks straight in, and a wrong number says so', async ({ browser }) => {
  const a = await (await browser.newContext()).newPage()
  await a.goto('/')
  await a.getByRole('button', { name: 'Create a room' }).click()
  await a.waitForURL(/\/r\/\d{4}$/)
  const cookies = await a.context().cookies()
  const id = cookies
    .find((c) => c.name === 'room')!
    .path.split('/')
    .at(-1)
  const key = await a.evaluate(async (room) => {
    const ws = new WebSocket(`${location.origin.replace('http', 'ws')}/api/rooms/${room}/socket`)
    return new Promise<string>((done) => {
      ws.onmessage = (e) => done(JSON.parse(e.data).room.key)
    })
  }, id)
  const b = await (await browser.newContext({ colorScheme: 'dark' })).newPage()
  await b.goto(`/j#${key}`)
  await b.waitForURL(/\/r\/\d{4}$/)
  await say(b, 'hello from the link')
  await expect(a.getByText('hello from the link')).toBeVisible()
  await shot(b, 'room-dark')
  const c = await (await browser.newContext({ colorScheme: 'dark' })).newPage()
  await c.goto(`/r/${a.url().endsWith('0000') ? '0001' : '0000'}`)
  await expect(c.getByText(/No room has that number/)).toBeVisible()
  await shot(c, 'home-dark')
})

test('the room number stays on one line and clear of the invitation at any screen size', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'Create a room' }).click()
  await expect(page.getByText('Your room is open')).toBeVisible()
  for (const [width, height] of [
    [360, 640],
    [390, 844],
    [820, 1180],
    [844, 390],
    [1024, 768],
    [1280, 640],
    [1366, 768],
    [1536, 960],
    [1920, 1080],
    [2560, 1300],
    [3440, 1440],
  ] as const) {
    await page.setViewportSize({ width, height })
    const fits = await page.evaluate(() => {
      const box = (el: Element) => el.getBoundingClientRect()
      const digits = [...document.querySelectorAll('.waiting .digits span')].map(box)
      const area = box(document.querySelector('.waiting')!)
      return {
        oneLine: new Set(digits.map((d) => Math.round(d.top))).size === 1,
        inside: digits.every((d) => d.left >= area.left && d.right <= area.right && d.top >= area.top),
        clear: digits.every((d) => d.bottom <= box(document.querySelector('.hand')!).top),
      }
    })
    expect(fits, `${width} x ${height}`).toEqual({ oneLine: true, inside: true, clear: true })
    if (width === 1536 || width === 2560) await shot(page, `wide-${width}`)
  }
})

test('the owner comes back as the owner, by number or by invitation', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'Create a room' }).click()
  await expect(page.getByText('Your room is open')).toBeVisible()
  const pin = page.url().slice(-4)
  const key = await page.evaluate(() => JSON.parse(localStorage.getItem('passes')!)[0].key)
  for (const enter of [
    () => page.getByLabel('Room number, 4 digits').fill(pin),
    () => page.goto(`/j#${key}`),
  ]) {
    await page.getByRole('button', { name: 'Leave' }).click()
    await enter()
    await expect(page.getByRole('button', { name: 'End room' })).toBeVisible()
    await expect(page.getByText('Guest 2')).toHaveCount(0)
  }
})

test('a report reaches the admin, and the rules are one tap away', async ({ browser, context, page }) => {
  await page.goto('/')
  await page.getByRole('link', { name: 'Rules' }).click()
  await expect(page.getByRole('heading', { name: /Short rules/ })).toBeVisible()
  await shot(page, 'rules-pc')
  await page.setViewportSize({ width: 390, height: 844 })
  await noSideways(page)
  await shot(page, 'rules-phone')
  await page.setViewportSize({ width: 1360, height: 850 })
  await page.getByRole('link', { name: 'popin' }).click()

  await page.getByRole('button', { name: 'Create a room' }).click()
  await page.waitForURL(/\/r\/\d{4}$/)
  const pin = page.url().slice(-4)
  await say(page, 'Buy my miracle coins')
  await page.getByRole('button', { name: 'Report this room' }).click()
  await page.getByLabel('Spam, scam or malware').check()
  await page.getByLabel(/Anything we should know/).fill('Selling fake coins')
  await shot(page, 'report-pc')
  await page.getByRole('button', { name: 'Send report' }).click()
  await expect(page.getByText('An admin can now look at this room.')).toBeVisible()
  await page.getByRole('button', { name: 'End room' }).click()
  await page.getByRole('button', { name: 'Erase everything?' }).click()
  await expect(page.getByText('That room has closed.')).toBeVisible()

  const admin = await (await browser.newContext({ viewport: { width: 1360, height: 850 } })).newPage()
  await admin.goto('/admin')
  await admin.getByLabel('Password').fill('change-me-locally')
  await admin.getByRole('button', { name: 'Sign in' }).click()
  const report = admin.getByRole('listitem').filter({ hasText: 'Selling fake coins' })
  await expect(report).toContainText(pin)
  await report.getByRole('button', { name: 'Read room' }).click()
  await expect(admin.getByText('Buy my miracle coins')).toBeVisible()
  await shot(admin, 'admin-report')
  await admin.setViewportSize({ width: 390, height: 844 })
  await noSideways(admin)
  await admin.getByRole('button', { name: 'Back' }).click()
  await admin.emulateMedia({ colorScheme: 'dark' })
  await shot(admin, 'admin-report-phone')
  await report.getByRole('button', { name: 'Dismiss' }).click()
  await expect(admin.getByRole('button', { name: new RegExp(pin) })).toHaveCount(0)
  await context.close()
})

test('notifications: turned on once, they show and open the room', async ({ context, page }) => {
  await context.grantPermissions(['notifications'])
  // The browser maker's own service is out of reach in tests, so only that part is played by a stand-in.
  await page.addInitScript(() => {
    const keys = { p256dh: `B${'A'.repeat(86)}`, auth: 'A'.repeat(22) }
    const made = { endpoint: 'https://fcm.googleapis.com/fcm/send/test', unsubscribe: async () => true }
    PushManager.prototype.subscribe = async () => ({ ...made, toJSON: () => ({ ...made, keys }) }) as never
    PushManager.prototype.getSubscription = async () => made as never
  })
  await page.goto('/')
  await page.getByRole('button', { name: 'Create a room' }).click()
  await page.waitForURL(/\/r\/\d{4}$/)
  const saved = page.waitForResponse((r) => r.url().endsWith('/push') && r.request().method() === 'POST')
  await page.getByLabel('Notify me').click()
  expect((await saved).status()).toBe(200)

  const shown = await page.evaluate(async () => {
    const worker = await navigator.serviceWorker.ready
    return worker.active?.scriptURL
  })
  expect(shown).toMatch(/\/sw\.js$/)
  const cdp = await context.newCDPSession(page)
  const registrationId = new Promise<string>((done) =>
    cdp.on('ServiceWorker.workerRegistrationUpdated', ({ registrations }) => {
      if (registrations[0]) done(registrations[0].registrationId)
    }),
  )
  await cdp.send('ServiceWorker.enable')
  const id = await registrationId
  // A push sent while the worker is still starting is dropped, so send it until it lands. The tag keeps it to one.
  await expect(async () => {
    await cdp.send('ServiceWorker.deliverPushMessage', {
      origin: new URL(page.url()).origin,
      registrationId: id,
      data: JSON.stringify({ title: 'Rafi in 4821', body: 'Hello', url: '/r/4821', tag: 'room-4821' }),
    })
    await page.waitForTimeout(300)
    const notices = await page.evaluate(async () =>
      (await (await navigator.serviceWorker.ready).getNotifications()).map((n) => [n.title, n.body, n.data]),
    )
    expect(notices).toEqual([['Rafi in 4821', 'Hello', '/r/4821']])
  }).toPass({ timeout: 10_000 })

  const stopped = page.waitForResponse((r) => r.url().endsWith('/push') && r.request().method() === 'DELETE')
  await page.getByRole('button', { name: 'Leave' }).click()
  expect((await stopped).status()).toBe(200)
})
