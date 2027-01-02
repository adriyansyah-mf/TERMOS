import { EventEmitter } from 'node:events'
import type { HardeningProgress } from '../shared/api'
import { SUDO_PROMPT, splitStatus, stepCommand, tailOutput } from '../shared/hardening'
import { newId } from '../shared/merge'
import type {
  HardeningProfile,
  HardeningResult,
  HardeningStep,
  HardeningStepResult,
  Host
} from '../shared/types'
import { fmt, tr } from './i18n'
import { connectSsh, type SshConnection } from './ssh/connect'
import { sessions } from './sessions/manager'
import { vault } from './vault'

/**
 * Runs hardening checklists on saved SSH hosts. Each step runs on its own exec channel;
 * results are stored in the vault (and synced), so the checklist is known without
 * reconnecting.
 */

const S = {
  id: {
    noProfile: 'Profil hardening tidak ditemukan',
    noHost: 'Host tidak ditemukan',
    notSsh: 'Hardening hanya untuk host SSH',
    busy: 'Hardening sedang berjalan untuk host ini',
    timeout: 'waktu habis setelah %s detik',
    stillFailing: 'Perintah apply selesai, tapi pemeriksaan masih gagal'
  },
  en: {
    noProfile: 'Hardening profile not found',
    noHost: 'Host not found',
    notSsh: 'Hardening works on SSH hosts only',
    busy: 'Hardening is already running for this host',
    timeout: 'timed out after %s seconds',
    stillFailing: 'The apply command finished, but the check still fails'
  }
}

const CHECK_TIMEOUT = 60
const APPLY_TIMEOUT = 15 * 60

const running = new Set<string>()
export const hardeningEvents = new EventEmitter()
const progress = (p: HardeningProgress): boolean => hardeningEvents.emit('progress', p)

function exec(
  conn: SshConnection,
  step: HardeningStep,
  cmd: string,
  timeoutSec: number
): Promise<{ code: number; out: string }> {
  const user = conn.resolved.username
  const password = conn.resolved.password
  const needsSudo = !!step.root && user !== 'root'
  const full = stepCommand(cmd, { root: step.root, user, password: needsSudo && !!password })
  return new Promise((resolve, reject) => {
    conn.client.exec(full, (err, ch) => {
      if (err) return reject(err)
      let out = ''
      const timer = setTimeout(() => {
        ch.signal('KILL')
        ch.close()
        resolve({ code: -1, out: out + '\n' + fmt(tr(S).timeout, String(timeoutSec)) })
      }, timeoutSec * 1000)
      let sent = false
      const add = (d: Buffer): void => {
        let s = d.toString('utf8')
        // sudo asks on stderr (folded into stdout by 2>&1); answer once, then close stdin
        // so the command itself can never read the password.
        if (s.includes(SUDO_PROMPT)) {
          s = s.split(SUDO_PROMPT).join('')
          if (!sent && password) {
            sent = true
            ch.write(password + '\n')
            ch.end()
          }
        } else if (!sent) {
          // Output before any prompt: sudo did not ask (NOPASSWD or cached), close stdin.
          sent = true
          ch.end()
        }
        if (out.length < 200_000) out += s
      }
      ch.on('data', add)
      ch.stderr.on('data', add)
      ch.on('close', () => {
        clearTimeout(timer)
        resolve(splitStatus(out))
      })
      if (!(needsSudo && password)) ch.end()
    })
  })
}

function load(hostId: string, profileId: string): { host: Host; profile: HardeningProfile } {
  const t = tr(S)
  const host = vault.find<Host>('hosts', hostId)
  if (!host) throw new Error(t.noHost)
  if (host.protocol !== 'ssh') throw new Error(t.notSsh)
  const profile = vault.find<HardeningProfile>('hardeningProfiles', profileId)
  if (!profile) throw new Error(t.noProfile)
  return { host, profile }
}

export function resultFor(hostId: string, profileId: string): HardeningResult | undefined {
  return vault
    .list<HardeningResult>('hardeningResults')
    .find((r) => r.hostId === hostId && r.profileId === profileId)
}

function save(hostId: string, profileId: string, steps: Record<string, HardeningStepResult>): void {
  const prev = resultFor(hostId, profileId)
  vault.upsert<HardeningResult>('hardeningResults', {
    id: prev?.id ?? newId(),
    updatedAt: 0,
    hostId,
    profileId,
    checkedAt: Date.now(),
    steps: { ...(prev?.steps ?? {}), ...steps }
  })
}

async function withConn<T>(host: Host, fn: (c: SshConnection) => Promise<T>): Promise<T> {
  if (running.has(host.id)) throw new Error(tr(S).busy)
  running.add(host.id)
  // A hidden session context lets host-key and password prompts reach the Termos window.
  const ctx = sessions.create(`hardening:${host.label}`, host.id)
  let conn: SshConnection | undefined
  try {
    conn = await connectSsh(host.id, ctx)
    return await fn(conn)
  } finally {
    conn?.close()
    sessions.close(ctx.id)
    running.delete(host.id)
  }
}

async function checkStep(conn: SshConnection, step: HardeningStep): Promise<HardeningStepResult> {
  const r = await exec(conn, step, step.check, CHECK_TIMEOUT)
  return {
    state: r.code === 0 ? 'pass' : r.code === -1 ? 'error' : 'fail',
    at: Date.now(),
    output: tailOutput(r.out) || undefined
  }
}

/** Runs every check (or only `stepIds`) and stores the results. Changes nothing on the host. */
export function check(
  hostId: string,
  profileId: string,
  stepIds?: string[]
): Promise<HardeningResult> {
  const { host, profile } = load(hostId, profileId)
  const steps = profile.steps.filter((s) => !stepIds || stepIds.includes(s.id))
  return withConn(host, async (conn) => {
    const out: Record<string, HardeningStepResult> = {}
    for (const step of steps) {
      progress({ hostId, profileId, stepId: step.id, phase: 'check' })
      out[step.id] = await checkStep(conn, step)
      progress({ hostId, profileId, stepId: step.id, phase: 'done', result: out[step.id] })
    }
    save(hostId, profileId, out)
    return resultFor(hostId, profileId)!
  })
}

/**
 * Applies the steps that do not pass yet, in order, re-checking each one afterwards.
 * Stops at the first step that still fails, since later steps may depend on it.
 */
export function apply(
  hostId: string,
  profileId: string,
  stepIds?: string[]
): Promise<HardeningResult> {
  const { host, profile } = load(hostId, profileId)
  const steps = profile.steps.filter((s) => !stepIds || stepIds.includes(s.id))
  return withConn(host, async (conn) => {
    const out: Record<string, HardeningStepResult> = {}
    try {
      for (const step of steps) {
        progress({ hostId, profileId, stepId: step.id, phase: 'check' })
        let res = await checkStep(conn, step)
        if (res.state !== 'pass') {
          if (!step.apply?.trim()) {
            res = { ...res, state: 'manual' }
          } else {
            progress({ hostId, profileId, stepId: step.id, phase: 'apply' })
            const a = await exec(conn, step, step.apply, APPLY_TIMEOUT)
            const after = await checkStep(conn, step)
            const text = [a.out, a.code === 0 && after.state !== 'pass' ? tr(S).stillFailing : '']
              .filter(Boolean)
              .join('\n')
            res = {
              state: after.state === 'pass' ? 'pass' : a.code === 0 ? 'fail' : 'error',
              at: Date.now(),
              appliedAt: Date.now(),
              output: tailOutput(text) || after.output
            }
          }
        }
        out[step.id] = res
        progress({ hostId, profileId, stepId: step.id, phase: 'done', result: res })
        if (res.state === 'fail' || res.state === 'error') break
      }
    } finally {
      save(hostId, profileId, out)
    }
    return resultFor(hostId, profileId)!
  })
}

export const isRunning = (hostId: string): boolean => running.has(hostId)
