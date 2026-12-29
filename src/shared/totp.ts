import { hmac } from '@noble/hashes/hmac'
import { sha1 } from '@noble/hashes/legacy'
import { sha256, sha512 } from '@noble/hashes/sha2'

/**
 * RFC 6238 TOTP, the codes Google Authenticator / Authy / Aegis show.
 *
 * A host stores its TOTP as one string: either an `otpauth://totp/...` URI (what the
 * enrollment QR code holds) or a bare base32 secret (SHA1, 6 digits, 30 s).
 */

export type TotpAlgorithm = 'SHA1' | 'SHA256' | 'SHA512'

export interface TotpParams {
  secret: Uint8Array
  algorithm: TotpAlgorithm
  digits: number
  period: number
  label?: string
  issuer?: string
}

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

export function base32Decode(input: string): Uint8Array {
  const clean = input.toUpperCase().replace(/[\s=-]/g, '')
  const out: number[] = []
  let bits = 0
  let value = 0
  for (const ch of clean) {
    const idx = B32.indexOf(ch)
    if (idx < 0) throw new Error(`Invalid base32 character "${ch}"`)
    value = (value << 5) | idx
    bits += 5
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff)
      bits -= 8
    }
  }
  return new Uint8Array(out)
}

export function base32Encode(data: Uint8Array): string {
  let out = ''
  let bits = 0
  let value = 0
  for (const b of data) {
    value = (value << 8) | b
    bits += 8
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31]
  return out
}

/** Parse a stored TOTP value (otpauth URI or base32 secret). Throws when unusable. */
export function parseTotp(value: string): TotpParams {
  const v = value.trim()
  if (/^otpauth:\/\//i.test(v)) {
    const url = new URL(v)
    if (url.hostname.toLowerCase() !== 'totp')
      throw new Error('Only time-based codes (otpauth://totp) are supported')
    const q = url.searchParams
    const secret = base32Decode(q.get('secret') ?? '')
    if (!secret.length) throw new Error('The otpauth URI has no secret')
    const alg = (q.get('algorithm') ?? 'SHA1').toUpperCase()
    if (alg !== 'SHA1' && alg !== 'SHA256' && alg !== 'SHA512')
      throw new Error(`Unsupported TOTP algorithm ${alg}`)
    const digits = Number(q.get('digits') ?? 6)
    const period = Number(q.get('period') ?? 30)
    return {
      secret,
      algorithm: alg,
      digits: digits >= 6 && digits <= 10 ? digits : 6,
      period: period > 0 ? period : 30,
      label: decodeURIComponent(url.pathname.replace(/^\/+/, '')) || undefined,
      issuer: q.get('issuer') ?? undefined
    }
  }
  const secret = base32Decode(v)
  if (secret.length < 10) throw new Error('The TOTP secret is too short')
  return { secret, algorithm: 'SHA1', digits: 6, period: 30 }
}

export function isValidTotp(value: string | undefined): boolean {
  if (!value?.trim()) return false
  try {
    parseTotp(value)
    return true
  } catch {
    return false
  }
}

/** The time step a moment falls in. */
export function totpStep(p: Pick<TotpParams, 'period'>, now = Date.now()): number {
  return Math.floor(now / 1000 / p.period)
}

/** The code for one time step (RFC 4226 dynamic truncation). */
export function totpAt(p: TotpParams, step: number): string {
  const msg = new Uint8Array(8)
  let n = step
  for (let i = 7; i >= 0; i--) {
    msg[i] = n & 0xff
    n = Math.floor(n / 256)
  }
  const hash = p.algorithm === 'SHA512' ? sha512 : p.algorithm === 'SHA256' ? sha256 : sha1
  const mac = hmac(hash, p.secret, msg)
  const off = mac[mac.length - 1] & 0x0f
  const bin = ((mac[off] & 0x7f) << 24) | (mac[off + 1] << 16) | (mac[off + 2] << 8) | mac[off + 3]
  return String(bin % 10 ** p.digits).padStart(p.digits, '0')
}

/** Current code plus how many seconds it stays valid. */
export function totpNow(value: string, now = Date.now()): { code: string; remaining: number } {
  const p = parseTotp(value)
  const step = totpStep(p, now)
  return { code: totpAt(p, step), remaining: p.period - (Math.floor(now / 1000) % p.period) }
}

/** Keyboard-interactive / terminal prompts that ask for a one-time code. */
export const OTP_PROMPT =
  /verification code|one[- ]time|\botp\b|authenticator|2fa|two[- ]factor|totp|token code|passcode|security code/i

// ── Google Authenticator "Transfer accounts" export (otpauth-migration://) ───

interface PbReader {
  buf: Uint8Array
  pos: number
}

function readVarint(r: PbReader): number {
  let result = 0
  let mul = 1
  for (;;) {
    if (r.pos >= r.buf.length) throw new Error('Truncated migration payload')
    const b = r.buf[r.pos++]
    result += (b & 0x7f) * mul
    if (!(b & 0x80)) return result
    mul *= 128
  }
}

function readFields(buf: Uint8Array): { field: number; value: number | Uint8Array }[] {
  const r: PbReader = { buf, pos: 0 }
  const out: { field: number; value: number | Uint8Array }[] = []
  while (r.pos < buf.length) {
    const tag = readVarint(r)
    const field = Math.floor(tag / 8)
    const wire = tag & 7
    if (wire === 0) out.push({ field, value: readVarint(r) })
    else if (wire === 2) {
      const len = readVarint(r)
      out.push({ field, value: buf.subarray(r.pos, r.pos + len) })
      r.pos += len
    } else if (wire === 1) r.pos += 8
    else if (wire === 5) r.pos += 4
    else throw new Error('Unsupported migration payload')
  }
  return out
}

function b64ToBytes(s: string): Uint8Array {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(bin, (c) => c.charCodeAt(0))
}

/**
 * Decode a Google Authenticator export QR into otpauth URIs (TOTP entries only).
 * Each item keeps a display name so the user can pick the right account.
 */
export function parseMigration(uri: string): { name: string; uri: string }[] {
  const data = new URL(uri.trim()).searchParams.get('data')
  if (!data) throw new Error('The migration QR has no data')
  const text = new TextDecoder()
  const out: { name: string; uri: string }[] = []
  for (const top of readFields(b64ToBytes(data))) {
    if (top.field !== 1 || typeof top.value === 'number') continue
    let secret: Uint8Array | undefined
    let name = ''
    let issuer = ''
    let alg = 1
    let digits = 1
    let type = 2
    for (const f of readFields(top.value)) {
      if (f.field === 1 && typeof f.value !== 'number') secret = f.value
      else if (f.field === 2 && typeof f.value !== 'number') name = text.decode(f.value)
      else if (f.field === 3 && typeof f.value !== 'number') issuer = text.decode(f.value)
      else if (f.field === 4 && typeof f.value === 'number') alg = f.value
      else if (f.field === 5 && typeof f.value === 'number') digits = f.value
      else if (f.field === 6 && typeof f.value === 'number') type = f.value
    }
    // type 1 = HOTP (counter based), which an SSH login cannot use unattended.
    if (!secret || type === 1) continue
    const params = new URLSearchParams({
      secret: base32Encode(secret),
      algorithm: alg === 2 ? 'SHA256' : alg === 3 ? 'SHA512' : 'SHA1',
      digits: digits === 2 ? '8' : '6',
      period: '30'
    })
    if (issuer) params.set('issuer', issuer)
    const label = issuer && !name.startsWith(issuer) ? `${issuer}:${name}` : name
    out.push({
      name: label || issuer || 'TOTP',
      uri: `otpauth://totp/${encodeURIComponent(label || 'TOTP')}?${params}`
    })
  }
  return out
}
