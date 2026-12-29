import type { PushTarget } from '../shared/protocol'
import { fromBase64Url, toBase64Url } from './crypto'

/** The site's own key pair, which tells a browser's push service who is calling. */
export type PushKeys = { publicKey: string; privateKey: JsonWebKey }
export type Notice = { title: string; body: string; url: string; tag: string }

const EC = { name: 'ECDH', namedCurve: 'P-256' } as const
const SIGN = { name: 'ECDSA', namedCurve: 'P-256' } as const
const HOUR = 3600
const text = new TextEncoder()

export async function newPushKeys(): Promise<PushKeys> {
  const pair = (await crypto.subtle.generateKey(SIGN, true, ['sign', 'verify'])) as CryptoKeyPair
  const raw = (await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer
  return {
    publicKey: toBase64Url(new Uint8Array(raw)),
    privateKey: (await crypto.subtle.exportKey('jwk', pair.privateKey)) as JsonWebKey,
  }
}

/** Only the browser makers' own push services: anything else could aim our requests at a stranger. */
export function isPushService(endpoint: string): boolean {
  const url = URL.parse(endpoint)
  return (
    url?.protocol === 'https:' &&
    url.port === '' &&
    (url.hostname === 'fcm.googleapis.com' ||
      /\.(push\.apple\.com|notify\.windows\.com|push\.services\.mozilla\.com)$/.test(url.hostname))
  )
}

/** Resolves to false when the browser has dropped this subscription for good. */
export async function push(
  target: PushTarget,
  notice: Notice,
  keys: PushKeys,
  site: string,
): Promise<boolean> {
  const response = await fetch(target.endpoint, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      Authorization: `vapid t=${await token(new URL(target.endpoint).origin, keys, site)}, k=${keys.publicKey}`,
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: '600',
      Urgency: 'high',
    },
    body: await encrypt(text.encode(JSON.stringify(notice)), target),
  })
  await response.body?.cancel()
  if (!response.ok) console.warn('push refused', response.status)
  return response.status !== 404 && response.status !== 410
}

/** RFC 8292: a short-lived signed note naming the push service and this site. */
async function token(audience: string, keys: PushKeys, site: string): Promise<string> {
  const part = (value: object) => toBase64Url(text.encode(JSON.stringify(value)))
  const claims = { aud: audience, exp: Math.floor(Date.now() / 1000) + 12 * HOUR, sub: site }
  const unsigned = `${part({ typ: 'JWT', alg: 'ES256' })}.${part(claims)}`
  const key = await crypto.subtle.importKey('jwk', keys.privateKey, SIGN, false, ['sign'])
  const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, text.encode(unsigned))
  return `${unsigned}.${toBase64Url(new Uint8Array(signature))}`
}

/** RFC 8291: only the receiving browser can read the notice, not the push service carrying it. */
export async function encrypt(
  message: Uint8Array,
  target: Pick<PushTarget, 'p256dh' | 'auth'>,
): Promise<Uint8Array<ArrayBuffer>> {
  const theirs = fromBase64Url(target.p256dh)
  const pair = (await crypto.subtle.generateKey(EC, true, ['deriveBits'])) as CryptoKeyPair
  const ours = new Uint8Array((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer)
  const theirKey = await crypto.subtle.importKey('raw', theirs, EC, false, [])
  // Cloudflare's types name this field differently from the Web Crypto standard it follows at run time.
  const agreement = { name: 'ECDH', public: theirKey } as unknown as SubtleCryptoDeriveKeyAlgorithm
  const shared = new Uint8Array(await crypto.subtle.deriveBits(agreement, pair.privateKey, 256))

  const salt = crypto.getRandomValues(new Uint8Array(16))
  const info = join(text.encode('WebPush: info\0'), theirs, ours)
  const secret = await hkdf(fromBase64Url(target.auth), shared, info, 32)
  const key = await hkdf(salt, secret, text.encode('Content-Encoding: aes128gcm\0'), 16)
  const nonce = await hkdf(salt, secret, text.encode('Content-Encoding: nonce\0'), 12)

  const aes = await crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt'])
  // The 2 marks the last record; there is only ever one.
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aes, join(message, [2]))
  return join(salt, [0, 0, 16, 0], [ours.length], ours, new Uint8Array(sealed))
}

async function hkdf(salt: Uint8Array, secret: Uint8Array, info: Uint8Array, length: number) {
  const key = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits'])
  return new Uint8Array(
    await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8),
  )
}

function join(...pieces: ArrayLike<number>[]): Uint8Array<ArrayBuffer> {
  const all = new Uint8Array(pieces.reduce((n, piece) => n + piece.length, 0))
  let at = 0
  for (const piece of pieces) {
    all.set(piece, at)
    at += piece.length
  }
  return all
}
