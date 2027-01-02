import { execFile } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { connect as netConnect, type Socket } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import * as pty from 'node-pty'
import { SerialPort } from 'serialport'
import type { Client, ClientChannel } from 'ssh2'
import { fillSnippet } from '../../shared/snippetVars'
import type { Host, OpenSessionRequest, ProxmoxServer, Snippet } from '../../shared/types'
import { OTP_PROMPT } from '../../shared/totp'
import {
  connectSsh,
  loginPassword,
  nextTotpCode,
  promptWantsCode,
  resolveHost,
  type ResolvedHost
} from '../ssh/connect'
import { setupX11 } from '../ssh/x11'
import { startHostForwards } from '../forwards'
import { proxmoxClient } from '../proxmox'
import { joinShare, parseInvite } from '../sharing'
import { vault } from '../vault'
import { sessions, type Backend, type SessionContext } from './manager'
import { fmt, tr } from '../i18n'

const S = {
  id: {
    procDone: '\r\n\x1b[90m[proses selesai, kode %s]\x1b[0m\r\n',
    proxmoxNotFound: 'Server Proxmox tidak ditemukan',
    hostNotFound: 'Host tidak ditemukan',
    session: 'Sesi',
    shared: 'Sesi bersama',
    unsupported: 'Jenis sesi ini belum didukung',
    telnetTimeout: 'Waktu habis saat menghubungi host'
  },
  en: {
    procDone: '\r\n\x1b[90m[process finished, code %s]\x1b[0m\r\n',
    proxmoxNotFound: 'Proxmox server not found',
    hostNotFound: 'Host not found',
    session: 'Session',
    shared: 'Shared session',
    unsupported: 'This session type is not supported yet',
    telnetTimeout: 'Timed out connecting to the host'
  }
}

export interface OpenedSession {
  sessionId: string
  label: string
}

/** Streaming decoder that tolerates unknown charsets by falling back to UTF-8. */
function decoder(charset?: string): (chunk: Buffer) => string {
  let d: TextDecoder
  try {
    d = new TextDecoder(charset || 'utf-8')
  } catch {
    d = new TextDecoder('utf-8')
  }
  return (chunk) => d.decode(chunk, { stream: true })
}

function encoder(charset?: string): (s: string) => Buffer {
  const latin = /^(latin1|iso-?8859-?1|windows-1252|cp1252)$/i.test(charset ?? '')
  return (s) => Buffer.from(s, latin ? 'latin1' : 'utf8')
}

function startupScript(snippetId?: string): string | undefined {
  const s = vault.find<Snippet>('snippets', snippetId)
  // No one is there to answer prompts at login: variables take their defaults.
  return s && fillSnippet(s.script)
}

function touchHost(host: Host): void {
  if (host.id === 'adhoc' || !vault.find('hosts', host.id)) return
  vault.upsert<Host>('hosts', { ...host, lastConnectedAt: Date.now() })
}

/** Ask the server which distro it runs (separate exec channel, so the shell stays clean). */
function detectOs(conn: Awaited<ReturnType<typeof connectSsh>>, hostId: string): void {
  conn.client.exec('cat /etc/os-release 2>/dev/null; uname -s 2>/dev/null', (err, ch) => {
    if (err) return
    let out = ''
    ch.on('data', (d: Buffer) => {
      if (out.length < 8192) out += d.toString('utf8')
    })
    ch.on('close', () => {
      const id = /^ID="?([a-z0-9._-]+)"?$/m.exec(out)?.[1]
      const os = id ?? (/^Darwin$/m.test(out) ? 'macos' : undefined)
      const host = vault.find<Host>('hosts', hostId)
      if (os && host && host.os !== os) vault.upsert<Host>('hosts', { ...host, os })
    })
  })
}

/** Run a command on its own exec channel and collect its output (stderr folded in). */
export function execOn(client: Client, command: string, timeoutMs = 15_000): Promise<string> {
  return new Promise((resolve, reject) => {
    client.exec(command, (err, ch) => {
      if (err) return reject(err)
      let out = ''
      const timer = setTimeout(() => {
        ch.close()
        reject(new Error('timeout'))
      }, timeoutMs)
      const add = (d: Buffer): void => {
        if (out.length < 1_000_000) out += d.toString('utf8')
      }
      ch.on('data', add)
      ch.stderr.on('data', add)
      ch.on('close', () => {
        clearTimeout(timer)
        resolve(out)
      })
    })
  })
}

// ── SSH (built-in engine) ────────────────────────────────────────────────────

async function sshBackend(
  ctx: SessionContext,
  target: string | Partial<Host>,
  cols: number,
  rows: number,
  afterConnect?: string
): Promise<Backend> {
  const conn = await connectSsh(target, ctx)
  const { config } = conn.resolved
  const env: Record<string, string> = {}
  for (const e of config.env ?? []) if (e.key) env[e.key] = e.value
  const x11 = config.x11Forwarding ? await setupX11(conn.client) : undefined
  if (x11) ctx.emitData('\x1b[90m→ X11 forwarding\x1b[0m\r\n')
  const stream = await new Promise<ClientChannel>((resolve, reject) =>
    conn.client.shell({ term: 'xterm-256color', cols, rows }, { env, x11 }, (err, ch) =>
      err ? reject(err) : resolve(ch)
    )
  )
  const decode = decoder(config.charset)
  const encode = encoder(config.charset)
  stream.on('data', (d: Buffer) => ctx.emitData(decode(d)))
  stream.stderr.on('data', (d: Buffer) => ctx.emitData(decode(d)))
  stream.on('close', () => {
    conn.close()
    ctx.setStatus('closed')
  })
  conn.client.on('error', (err) => ctx.setStatus('error', err.message))

  const startup = startupScript(config.startupSnippetId)
  if (startup) stream.write(encode(startup.replace(/\r?\n/g, '\r') + '\r'))
  if (afterConnect) stream.write(encode(afterConnect + '\r'))
  if (typeof target === 'string' && !afterConnect) detectOs(conn, target)
  if (target && typeof target === 'string' && config.forwardRuleIds?.length)
    startHostForwards(target, conn)

  return {
    exec: (cmd, timeoutMs) => execOn(conn.client, cmd, timeoutMs),
    write: (data) => stream.write(encode(data)),
    resize: (c, r) => stream.setWindow(r, c, 0, 0),
    close: () => {
      stream.close()
      conn.close()
    }
  }
}

// ── PTY-based backends: local shell, system OpenSSH, mosh ───────────────────

function ptyBackend(
  ctx: SessionContext,
  file: string,
  args: string[],
  cols: number,
  rows: number,
  cleanup?: () => void,
  charset?: string,
  r?: ResolvedHost
): Backend {
  const proc = pty.spawn(file, args, {
    name: 'xterm-256color',
    cols,
    rows,
    cwd: homedir(),
    env: { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' } as Record<
      string,
      string
    >,
    encoding: charset && !/^utf-?8$/i.test(charset) ? charset : 'utf8'
  })
  // 2FA for the system ssh binary: type the code when the login asks for it. Only
  // once and only during login, so a rejected code or a later prompt is the user's.
  let otpTail = ''
  let otpArmed = !!r?.totp
  const otpDeadline = Date.now() + 120_000
  proc.onData((d) => {
    ctx.emitData(d)
    if (!otpArmed || !r?.totp) return
    if (Date.now() > otpDeadline) {
      otpArmed = false
      return
    }
    otpTail = (otpTail + d).slice(-200)
    const line = otpTail.split(/\r?\n/).pop() ?? ''
    if (!/:\s*$/.test(line) || !promptWantsCode(r, line)) return
    otpArmed = false
    try {
      // "Verification code:" gets the bare code; "user@host's password:" gets whatever
      // the TOTP mode says the password is (the code, or password + code).
      proc.write((OTP_PROMPT.test(line) ? nextTotpCode(r.totp) : loginPassword(r)) + '\r')
    } catch (err) {
      ctx.emitData(`\r\n\x1b[33m2FA: ${(err as Error).message}\x1b[0m\r\n`)
    }
  })
  proc.onExit(({ exitCode }) => {
    cleanup?.()
    ctx.emitData(fmt(tr(S).procDone, String(exitCode)))
    ctx.setStatus('closed')
  })
  return {
    write: (d) => proc.write(d),
    resize: (c, r) => {
      try {
        proc.resize(c, r)
      } catch {
        /* process already gone */
      }
    },
    close: () => {
      try {
        proc.kill()
      } catch {
        /* already exited */
      }
      cleanup?.()
    }
  }
}

function execLocal(command: string, timeoutMs = 15_000): Promise<string> {
  return new Promise((resolve, reject) =>
    execFile(
      '/bin/sh',
      ['-c', command],
      { timeout: timeoutMs, maxBuffer: 1_000_000 },
      (err, out, e) => (err && !out ? reject(err) : resolve(String(out) + String(e)))
    )
  )
}

function localShell(): string {
  if (process.platform === 'win32') return process.env.COMSPEC || 'powershell.exe'
  return process.env.SHELL || '/bin/bash'
}

/** Write a vault key to a private temp file for the system ssh binary. */
function tempKeyFile(r: ResolvedHost): { args: string[]; cleanup: () => void } {
  if (!r.key) return { args: [], cleanup: () => {} }
  const dir = mkdtempSync(join(tmpdir(), 'termos-'))
  chmodSync(dir, 0o700)
  const keyPath = join(dir, 'id')
  writeFileSync(
    keyPath,
    r.key.privateKey.endsWith('\n') ? r.key.privateKey : r.key.privateKey + '\n',
    {
      mode: 0o600
    }
  )
  const args = ['-i', keyPath, '-o', 'IdentitiesOnly=yes']
  if (r.key.certificate) {
    writeFileSync(keyPath + '-cert.pub', r.key.certificate, { mode: 0o600 })
    args.push('-o', `CertificateFile=${keyPath}-cert.pub`)
  }
  // ssh reads the key at startup; remove it shortly after so it does not linger on disk.
  const timer = setTimeout(() => rmSync(dir, { recursive: true, force: true }), 15000)
  return {
    args,
    cleanup: () => {
      clearTimeout(timer)
      rmSync(dir, { recursive: true, force: true })
    }
  }
}

function opensshArgs(r: ResolvedHost): string[] {
  const { config, host } = r
  const args = ['-p', String(config.port ?? 22), '-l', r.username]
  if (config.agentForwarding) args.push('-A')
  args.push('-o', `ServerAliveInterval=${config.keepAliveInterval ?? 30}`)
  if (config.hostChain?.length) {
    const jumps = config.hostChain.map((id) => {
      const j = resolveHost(id)
      return `${j.username}@${j.host.address}:${j.config.port ?? 22}`
    })
    args.push('-J', jumps.join(','))
  }
  for (const e of config.env ?? []) if (e.key) args.push('-o', `SetEnv=${e.key}=${e.value}`)
  args.push(host.address)
  return args
}

// ── Telnet ───────────────────────────────────────────────────────────────────

const IAC = 255
const DONT = 254
const DO = 253
const WONT = 252
const WILL = 251
const SB = 250
const SE = 240
const OPT_ECHO = 1
const OPT_SGA = 3
const OPT_TTYPE = 24
const OPT_NAWS = 31

function telnetBackend(
  ctx: SessionContext,
  address: string,
  port: number,
  cols: number,
  rows: number,
  charset?: string
): Promise<Backend> {
  return new Promise((resolve, reject) => {
    const sock: Socket = netConnect({ host: address, port })
    const decode = decoder(charset)
    const encode = encoder(charset)
    let size = { cols, rows }
    let nawsOn = false
    let pending = Buffer.alloc(0)

    const sendNaws = (): void => {
      if (!nawsOn) return
      const b = Buffer.alloc(4)
      b.writeUInt16BE(size.cols, 0)
      b.writeUInt16BE(size.rows, 2)
      const escaped: number[] = []
      for (const x of b) escaped.push(...(x === IAC ? [IAC, IAC] : [x]))
      sock.write(Buffer.from([IAC, SB, OPT_NAWS, ...escaped, IAC, SE]))
    }

    const handle = (chunk: Buffer): void => {
      const buf = Buffer.concat([pending, chunk])
      pending = Buffer.alloc(0)
      const out: number[] = []
      let i = 0
      while (i < buf.length) {
        const b = buf[i]
        if (b !== IAC) {
          out.push(b)
          i++
          continue
        }
        if (i + 1 >= buf.length) {
          pending = buf.subarray(i)
          break
        }
        const cmd = buf[i + 1]
        if (cmd === IAC) {
          out.push(IAC)
          i += 2
        } else if (cmd === DO || cmd === DONT || cmd === WILL || cmd === WONT) {
          if (i + 2 >= buf.length) {
            pending = buf.subarray(i)
            break
          }
          const opt = buf[i + 2]
          if (cmd === DO) {
            if (opt === OPT_NAWS) {
              sock.write(Buffer.from([IAC, WILL, OPT_NAWS]))
              nawsOn = true
              sendNaws()
            } else if (opt === OPT_TTYPE) sock.write(Buffer.from([IAC, WILL, OPT_TTYPE]))
            else sock.write(Buffer.from([IAC, WONT, opt]))
          } else if (cmd === WILL) {
            sock.write(Buffer.from([IAC, opt === OPT_ECHO || opt === OPT_SGA ? DO : DONT, opt]))
          }
          i += 3
        } else if (cmd === SB) {
          const end = buf.indexOf(Buffer.from([IAC, SE]), i + 2)
          if (end < 0) {
            pending = buf.subarray(i)
            break
          }
          // Terminal type request: IAC SB TTYPE SEND IAC SE
          if (buf[i + 2] === OPT_TTYPE && buf[i + 3] === 1) {
            sock.write(
              Buffer.concat([
                Buffer.from([IAC, SB, OPT_TTYPE, 0]),
                Buffer.from('XTERM-256COLOR'),
                Buffer.from([IAC, SE])
              ])
            )
          }
          i = end + 2
        } else {
          i += 2
        }
      }
      if (out.length) ctx.emitData(decode(Buffer.from(out)))
    }

    // A host that drops SYNs would otherwise leave the tab "connecting" for minutes.
    sock.setTimeout(20000, () => sock.destroy(new Error(tr(S).telnetTimeout)))
    let connected = false
    sock.once('connect', () => {
      connected = true
      sock.setTimeout(0)
      sock.on('data', handle)
      resolve({
        write: (d) => {
          const raw = encode(d)
          const esc: number[] = []
          for (const x of raw) esc.push(...(x === IAC ? [IAC, IAC] : [x]))
          sock.write(Buffer.from(esc))
        },
        resize: (c, r) => {
          size = { cols: c, rows: r }
          sendNaws()
        },
        close: () => sock.destroy()
      })
    })
    sock.on('error', (err) => (connected ? ctx.setStatus('error', err.message) : reject(err)))
    sock.on('close', () => connected && ctx.setStatus('closed'))
  })
}

// ── Serial ───────────────────────────────────────────────────────────────────

function serialBackend(ctx: SessionContext, path: string, baudRate: number): Promise<Backend> {
  return new Promise((resolve, reject) => {
    const port = new SerialPort({ path, baudRate, autoOpen: false })
    const decode = decoder()
    port.open((err) => {
      if (err) return reject(err)
      port.on('data', (d: Buffer) => ctx.emitData(decode(d)))
      port.on('close', () => ctx.setStatus('closed'))
      port.on('error', (e) => ctx.setStatus('error', e.message))
      resolve({
        write: (d) => port.write(d),
        resize: () => {},
        close: () => port.isOpen && port.close()
      })
    })
  })
}

export async function listSerialPorts(): Promise<{ path: string; label: string }[]> {
  const ports = await SerialPort.list()
  return ports.map((p) => ({
    path: p.path,
    label: [p.path, p.manufacturer, p.serialNumber].filter(Boolean).join(' · ')
  }))
}

// ── Session entry point ──────────────────────────────────────────────────────

async function connectHost(
  ctx: SessionContext,
  target: string | Partial<Host>,
  cols: number,
  rows: number,
  afterConnect?: string
): Promise<Backend> {
  const r = resolveHost(target)
  const { host, config } = r
  switch (host.protocol) {
    case 'local': {
      const b = ptyBackend(ctx, localShell(), [], cols, rows)
      if (afterConnect) b.write(afterConnect + '\r')
      // The monitor and container scripts are POSIX sh; Windows shells cannot run them.
      if (process.platform !== 'win32') b.exec = (cmd, timeoutMs) => execLocal(cmd, timeoutMs)
      return b
    }
    case 'telnet':
      ctx.emitData(`\x1b[90m→ telnet ${host.address}:${config.port ?? 23}\x1b[0m\r\n`)
      return telnetBackend(ctx, host.address, config.port ?? 23, cols, rows, config.charset)
    case 'serial': {
      const s = host.serial ?? { path: host.address, baudRate: 9600 }
      ctx.emitData(`\x1b[90m→ serial ${s.path} @ ${s.baudRate}\x1b[0m\r\n`)
      return serialBackend(ctx, s.path, s.baudRate)
    }
    case 'mosh': {
      const key = tempKeyFile(r)
      const sshCmd = ['ssh', '-p', String(config.port ?? 22), ...key.args].join(' ')
      const args = [`--ssh=${sshCmd}`, `${r.username}@${host.address}`]
      return ptyBackend(
        ctx,
        config.moshCommand || 'mosh',
        args,
        cols,
        rows,
        key.cleanup,
        undefined,
        r
      )
    }
    case 'ssh':
    default:
      if (config.engine === 'openssh') {
        const key = tempKeyFile(r)
        const args = [...key.args, ...(config.x11Forwarding ? ['-X'] : []), ...opensshArgs(r)]
        if (afterConnect) args.push('-t', afterConnect)
        return ptyBackend(ctx, 'ssh', args, cols, rows, key.cleanup, config.charset, r)
      }
      return sshBackend(ctx, target, cols, rows, afterConnect)
  }
}

async function proxmoxTarget(
  serverId: string,
  node: string,
  vmType?: 'qemu' | 'lxc',
  vmid?: number
): Promise<{ target: string | Partial<Host>; command?: string; label: string }> {
  const server = vault.find<ProxmoxServer>('proxmox', serverId)
  if (!server) throw new Error(tr(S).proxmoxNotFound)
  let target: string | Partial<Host>
  if (server.sshHostId && vault.find('hosts', server.sshHostId)) {
    target = server.sshHostId
  } else {
    const address = (await proxmoxClient(server).nodeAddress(node)) ?? new URL(server.url).hostname
    target = {
      label: node,
      address,
      protocol: 'ssh',
      config: { username: 'root', ...(server.sshPort ? { port: server.sshPort } : {}) }
    }
  }
  if (vmid && vmType === 'lxc')
    return { target, command: `pct enter ${vmid}`, label: `${node} › CT ${vmid}` }
  if (vmid && vmType === 'qemu')
    return { target, command: `qm terminal ${vmid}`, label: `${node} › VM ${vmid}` }
  return { target, label: node }
}

export async function openSession(req: OpenSessionRequest): Promise<OpenedSession> {
  const { target, cols, rows } = req
  let label = tr(S).session
  let resolvedTarget: string | Partial<Host>
  let afterConnect: string | undefined
  let hostId: string | undefined

  if (target.kind === 'host') {
    const host = vault.find<Host>('hosts', target.hostId)
    if (!host) throw new Error(tr(S).hostNotFound)
    label = target.label || host.label
    hostId = host.id
    resolvedTarget = host.id
    afterConnect = target.command
  } else if (target.kind === 'adhoc') {
    label = target.label || target.host.label || target.host.address || tr(S).session
    resolvedTarget = target.host
    afterConnect = target.command
  } else if (target.kind === 'proxmox') {
    const p = await proxmoxTarget(target.serverId, target.node, target.vmType, target.vmid)
    label = p.label
    resolvedTarget = p.target
    afterConnect = p.command
  } else if (target.kind === 'multiplayer') {
    parseInvite(target.invite) // validate before opening a tab
    const ctx = sessions.create(tr(S).shared)
    ctx.setStatus('connecting')
    joinShare(ctx, target.invite).then(
      (backend) => {
        sessions.setBackend(ctx.id, backend)
        ctx.setStatus('connected')
      },
      (err: Error) => {
        ctx.emitData(`\r\n\x1b[31m✖ ${err.message}\x1b[0m\r\n`)
        ctx.setStatus('error', err.message)
      }
    )
    return { sessionId: ctx.id, label: tr(S).shared }
  } else {
    throw new Error(tr(S).unsupported)
  }

  const logSession = resolveHost(resolvedTarget).config.logSession ?? false
  const ctx = sessions.create(label, hostId, logSession)
  ctx.setStatus('connecting')
  // Connect in the background so the renderer can render the tab and answer prompts.
  void (async () => {
    try {
      const backend = await connectHost(ctx, resolvedTarget, cols, rows, afterConnect)
      sessions.setBackend(ctx.id, backend)
      ctx.setStatus('connected')
      if (hostId) touchHost(resolveHost(hostId).host)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      ctx.emitData(`\r\n\x1b[31m✖ ${msg}\x1b[0m\r\n`)
      ctx.setStatus('error', msg)
      sessions.ended(ctx.id)
    }
  })()
  return { sessionId: ctx.id, label }
}
