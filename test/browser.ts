import { toBase64Url } from '../src/worker/crypto'

/** The receiving half of Web Push, as a browser does it, written separately from the sending half. */
export type Browser = { p256dh: string; auth: string; key: CryptoKey }

export async function newBrowser(): Promise<Browser> {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, [
    'deriveBits',
  ])) as CryptoKeyPair
  const raw = (await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer
  return {
    p256dh: toBase64Url(new Uint8Array(raw)),
    auth: toBase64Url(crypto.getRandomValues(new Uint8Array(16))),
    key: pair.privateKey,
  }
}

const bytes = (base64url: string) =>
  Uint8Array.from(atob(base64url.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0))
const hmac = async (key: Uint8Array, ...data: Uint8Array[]) => {
  const signer = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return new Uint8Array(await crypto.subtle.sign('HMAC', signer, await new Blob(data).arrayBuffer()))
}
const words = (text: string) => new TextEncoder().encode(text)
const one = new Uint8Array([1])

export async function open(browser: Browser, sent: Uint8Array): Promise<string> {
  const salt = sent.slice(0, 16)
  const sender = sent.slice(21, 21 + sent[20]!)
  const theirs = await crypto.subtle.importKey(
    'raw',
    sender,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  )
  const shared = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: theirs } as unknown as SubtleCryptoDeriveKeyAlgorithm,
    browser.key,
    256,
  )
  const first = await hmac(bytes(browser.auth), new Uint8Array(shared))
  const secret = await hmac(first, words('WebPush: info\0'), bytes(browser.p256dh), sender, one)
  const second = await hmac(salt, secret)
  const key = (await hmac(second, words('Content-Encoding: aes128gcm\0'), one)).slice(0, 16)
  const iv = (await hmac(second, words('Content-Encoding: nonce\0'), one)).slice(0, 12)
  const aes = await crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['decrypt'])
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, aes, sent.slice(21 + sent[20]!))
  return new TextDecoder().decode(new Uint8Array(plain).slice(0, -1))
}
