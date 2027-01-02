import type { WebContents } from 'electron'
import { createWriteStream, mkdirSync, type WriteStream } from 'node:fs'
import { join } from 'node:path'
import { newId } from '../../shared/merge'
import type { HistoryEntry, SessionEvent } from '../../shared/types'
import { dataDir, vault } from '../vault'

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

/** A running terminal backend (ssh shell, pty, telnet socket, ...). */
export interface Backend {
  write(data: string): void
  resize(cols: number, rows: number): void
  close(): void
  /** Run a one-off command next to the shell (monitor, container list). */
  exec?(command: string, timeoutMs?: number): Promise<string>
}

/** An asciinema v2 recording in progress. */
interface Recording {
  file: string
  out: WriteStream
  start: number
}

export interface SessionContext {
  id: string
  hostId?: string
  label: string
  emitData(data: string): void
  setStatus(status: 'connecting' | 'connected' | 'closed' | 'error', message?: string): void
  ask<T>(
    event: DistributiveOmit<Extract<SessionEvent, { requestId: string }>, 'sessionId' | 'requestId'>
  ): Promise<T>
}

interface Session {
  ctx: SessionContext
  backend?: Backend
  /** Latest size the terminal asked for, kept while the backend is still connecting. */
  size?: { cols: number; rows: number }
  log?: WriteStream
  rec?: Recording
  inputLine: string
  lastOutputTail: string
  listeners: Set<(data: string) => void>
}

export function recordingsDir(): string {
  const dir = join(dataDir(), 'recordings')
  mkdirSync(dir, { recursive: true })
  return dir
}

function recordEvent(rec: Recording, kind: 'o' | 'r', data: string): void {
  const t = (Date.now() - rec.start) / 1000
  rec.out.write(JSON.stringify([Number(t.toFixed(6)), kind, data]) + '\n')
}

const PASSWORD_PROMPT = /(password|passphrase|pin|verification code|otp)[^\n]*:\s*$/i

class SessionManager {
  private sessions = new Map<string, Session>()
  private pending = new Map<string, { sessionId: string; resolve: (answer: unknown) => void }>()
  private web: WebContents | null = null

  attach(web: WebContents): void {
    this.web = web
  }

  private send(ev: SessionEvent): void {
    if (this.web && !this.web.isDestroyed()) this.web.send('session:event', ev)
  }

  create(label: string, hostId?: string, logSession = false): SessionContext {
    const id = newId()
    const session: Session = {
      inputLine: '',
      lastOutputTail: '',
      listeners: new Set()
    } as unknown as Session
    const ctx: SessionContext = {
      id,
      hostId,
      label,
      emitData: (data) => {
        session.lastOutputTail = (session.lastOutputTail + data).slice(-200)
        session.log?.write(data)
        if (session.rec) recordEvent(session.rec, 'o', data)
        for (const l of session.listeners) l(data)
        this.send({ type: 'data', sessionId: id, data })
      },
      setStatus: (status, message) => this.send({ type: 'status', sessionId: id, status, message }),
      ask: <T>(event) =>
        new Promise<T>((resolve) => {
          const requestId = newId()
          this.pending.set(requestId, { sessionId: id, resolve: resolve as (a: unknown) => void })
          this.send({ ...event, sessionId: id, requestId } as SessionEvent)
        })
    }
    session.ctx = ctx
    if (logSession) {
      const dir = join(dataDir(), 'logs')
      mkdirSync(dir, { recursive: true })
      const safe = label.replace(/[^a-zA-Z0-9._-]+/g, '_')
      session.log = createWriteStream(
        join(dir, `${safe}_${new Date().toISOString().replace(/[:.]/g, '-')}.log`),
        {
          mode: 0o600
        }
      )
    }
    this.sessions.set(id, session)
    return ctx
  }

  setBackend(id: string, backend: Backend): void {
    const s = this.sessions.get(id)
    if (!s) return backend.close()
    s.backend = backend
    // The shell was opened at the default size; apply the size the terminal
    // reported while we were connecting, or full-screen programs (apt's progress
    // bar, vim, top) draw for the wrong number of rows and leave stray text.
    if (s.size) backend.resize(s.size.cols, s.size.rows)
  }

  answer(requestId: string, value: unknown): void {
    const p = this.pending.get(requestId)
    this.pending.delete(requestId)
    p?.resolve(value)
  }

  has(id: string): boolean {
    return this.sessions.has(id)
  }

  write(id: string, data: string): void {
    const s = this.sessions.get(id)
    if (!s?.backend) return
    this.trackInput(s, data)
    s.backend.write(data)
  }

  resize(id: string, cols: number, rows: number): void {
    const s = this.sessions.get(id)
    if (!s) return
    s.size = { cols, rows }
    s.backend?.resize(cols, rows)
    if (s.rec) recordEvent(s.rec, 'r', `${cols}x${rows}`)
  }

  exec(id: string, command: string, timeoutMs?: number): Promise<string> {
    const b = this.sessions.get(id)?.backend
    if (!b?.exec) return Promise.reject(new Error('unsupported'))
    return b.exec(command, timeoutMs)
  }

  /** Start an asciinema v2 recording of the session's output. Returns the file path. */
  startRecording(id: string): string {
    const s = this.sessions.get(id)
    if (!s) throw new Error('session not found')
    if (s.rec) return s.rec.file
    const dir = recordingsDir()
    const safe = s.ctx.label.replace(/[^a-zA-Z0-9._-]+/g, '_')
    const file = join(dir, `${safe}_${new Date().toISOString().replace(/[:.]/g, '-')}.cast`)
    const out = createWriteStream(file, { mode: 0o600 })
    const start = Date.now()
    const header = {
      version: 2,
      width: s.size?.cols ?? 100,
      height: s.size?.rows ?? 30,
      timestamp: Math.floor(start / 1000),
      title: s.ctx.label,
      env: { TERM: 'xterm-256color' }
    }
    out.write(JSON.stringify(header) + '\n')
    s.rec = { file, out, start }
    return file
  }

  stopRecording(id: string): string | null {
    const s = this.sessions.get(id)
    const rec = s?.rec
    if (!s || !rec) return null
    rec.out.end()
    s.rec = undefined
    return rec.file
  }

  isRecording(id: string): boolean {
    return !!this.sessions.get(id)?.rec
  }

  close(id: string): void {
    const s = this.sessions.get(id)
    if (!s) return
    this.sessions.delete(id)
    // A connect still waiting on a host-key or password prompt gets "no" and gives up.
    for (const [rid, p] of this.pending)
      if (p.sessionId === id) {
        this.pending.delete(rid)
        p.resolve(null)
      }
    s.backend?.close()
    s.log?.end()
    s.rec?.out.end()
  }

  ended(id: string): void {
    const s = this.sessions.get(id)
    s?.log?.end()
    s?.rec?.out.end()
    if (s) {
      s.log = undefined
      s.rec = undefined
    }
  }

  /** Tap a session's output (used by multiplayer sharing). */
  tap(id: string, fn: (data: string) => void): () => void {
    const s = this.sessions.get(id)
    s?.listeners.add(fn)
    return () => s?.listeners.delete(fn)
  }

  closeAll(): void {
    for (const id of [...this.sessions.keys()]) this.close(id)
  }

  /** Best-effort command history: reconstruct the typed line, skip password prompts. */
  private trackInput(s: Session, data: string): void {
    if (!s.ctx.hostId || !vault.isUnlocked() || !vault.get().settings.recordHistory) return
    for (const ch of data) {
      if (ch === '\r' || ch === '\n') {
        const cmd = s.inputLine.trim()
        s.inputLine = ''
        if (cmd && !PASSWORD_PROMPT.test(s.lastOutputTail.split('\n').pop() ?? ''))
          this.record(s.ctx.hostId, cmd)
      } else if (ch === '\x7f' || ch === '\b') {
        s.inputLine = s.inputLine.slice(0, -1)
      } else if (ch === '\x03' || ch === '\x15') {
        s.inputLine = ''
      } else if (ch === '\x1b') {
        // Arrow keys / history recall make the line unknowable; drop it.
        s.inputLine = '\x00'
      } else if (ch >= ' ' && !s.inputLine.startsWith('\x00')) {
        s.inputLine += ch
      }
    }
    if (s.inputLine.startsWith('\x00') && /[\r\n]/.test(data)) s.inputLine = ''
  }

  private record(hostId: string, command: string): void {
    const list = vault.get().history
    const last = list.filter((h) => h.hostId === hostId && !h.deleted).at(-1)
    if (last?.command === command) return
    const entry: HistoryEntry = {
      id: newId(),
      hostId,
      command,
      at: Date.now(),
      updatedAt: Date.now()
    }
    list.push(entry)
    // Cap history so the vault stays small.
    const live = list.filter((h) => !h.deleted)
    if (live.length > 5000) vault.get().history = live.slice(-5000)
    vault.changed()
  }
}

export const sessions = new SessionManager()
