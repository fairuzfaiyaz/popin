import { describe, expect, it } from 'vitest'
import { fromBase64Url, toBase64Url } from '../src/worker/crypto'
import { encrypt, isPushService } from '../src/worker/push'
import { type Browser, newBrowser, open } from './browser'

describe('notifications on the wire', () => {
  it('opens the worked example in RFC 8291, so the reader used in these tests is right', async () => {
    const pub = 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4'
    const raw = fromBase64Url(pub)
    const key = await crypto.subtle.importKey(
      'jwk',
      {
        kty: 'EC',
        crv: 'P-256',
        d: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94',
        x: toBase64Url(raw.slice(1, 33)),
        y: toBase64Url(raw.slice(33)),
      },
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      ['deriveBits'],
    )
    const browser: Browser = { p256dh: pub, auth: 'BTBZMqHH6r4Tts7J_aSIgg', key }
    const sent =
      'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN'
    expect(await open(browser, fromBase64Url(sent))).toBe('When I grow up, I want to be a watermelon')
  })

  it('writes what a browser can read', async () => {
    const browser = await newBrowser()
    expect(await open(browser, await encrypt(new TextEncoder().encode('Salam 👋'), browser))).toBe('Salam 👋')
  })

  it('only ever calls the browser makers', () => {
    expect(isPushService('https://fcm.googleapis.com/fcm/send/abc')).toBe(true)
    expect(isPushService('https://web.push.apple.com/abc')).toBe(true)
    expect(isPushService('https://updates.push.services.mozilla.com/wpush/v2/abc')).toBe(true)
    expect(isPushService('https://wns2-par02p.notify.windows.com/w/?token=abc')).toBe(true)
    for (const bad of [
      'http://fcm.googleapis.com/x',
      'https://fcm.googleapis.com:8080/x',
      'https://fcm.googleapis.com.evil.test/x',
      'https://evilpush.apple.com/x',
      'https://fcm.googleapis.com@evil.test/x',
      'nonsense',
    ])
      expect(isPushService(bad)).toBe(false)
  })
})
