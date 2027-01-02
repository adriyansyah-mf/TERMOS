import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { SFTPWrapper, Stats } from 'ssh2'
import type { McpCall, McpStatus } from '../shared/api'
import { fillSnippet, snippetVars } from '../shared/snippetVars'
import { DEFAULT_SETTINGS, type Group, type Host, type Snippet } from '../shared/types'
import { fmt, tr } from './i18n'
import { connectSsh, resolveHost, type SshConnection } from './ssh/connect'
import { sessions } from './sessions/manager'
import { vault } from './vault'

/**
 * Local MCP server (Streamable HTTP, stateless, JSON responses only) so AI agents can
 * use the hosts saved in Termos. Listens on 127.0.0.1 only, needs a bearer token,
 * refuses browser requests (Origin header) and foreign Host headers (DNS rebinding),
 * and never hands out passwords, keys or TOTP secrets: tools get results, not credentials.
 */

const S = {
  id: {
    portInUse: 'Port %s sudah dipakai aplikasi lain. Ganti port MCP di Settings.',
    badPort: 'Port MCP harus angka 1024–65535',
    locked: 'Vault Termos terkunci. Buka Termos dan masukkan master password.',
    noHost: 'Host "%s" tidak ditemukan. Panggil list_hosts untuk melihat host yang ada.',
    ambiguous: 'Ada beberapa host bernama "%s"; pakai id: %s',
    missingArg: 'Argumen "%s" wajib diisi',
    denied: 'Pengguna menolak permintaan ini di Termos.',
    noWindow: 'Termos tidak bisa menampilkan konfirmasi, permintaan ditolak.',
    binary: 'File biner (%s byte), isinya tidak ditampilkan.',
    truncated: '[dipotong: hanya %s dari %s byte pertama]',
    dropped: '[%s byte output awal dibuang]',
    timedOut: 'waktu habis setelah %s detik, perintah dihentikan',
    askRunTitle: 'AI ingin menjalankan perintah',
    askRun: 'Izinkan agent AI menjalankan perintah ini di %s?',
    askWriteTitle: 'AI ingin menulis file',
    askWrite: 'Izinkan agent AI menulis file ini di %s?',
    allow: 'Izinkan',
    deny: 'Tolak',
    trust: 'Jangan tanya lagi sampai server MCP dihentikan'
  },
  en: {
    portInUse: 'Port %s is already used by another app. Change the MCP port in Settings.',
    badPort: 'The MCP port must be a number from 1024 to 65535',
    locked: 'The Termos vault is locked. Open Termos and enter the master password.',
    noHost: 'Host "%s" not found. Call list_hosts to see the available hosts.',
    ambiguous: 'Several hosts are called "%s"; use an id: %s',
    missingArg: 'Argument "%s" is required',
    denied: 'The user denied this request in Termos.',
    noWindow: 'Termos cannot show the confirmation, so the request was denied.',
    binary: 'Binary file (%s bytes), contents not shown.',
    truncated: '[truncated: only the first %s of %s bytes]',
    dropped: '[first %s bytes of output dropped]',
    timedOut: 'timed out after %s seconds, command stopped',
    askRunTitle: 'AI wants to run a command',
    askRun: 'Allow the AI agent to run this command on %s?',
    askWriteTitle: 'AI wants to write a file',
    askWrite: 'Allow the AI agent to write this file on %s?',
    allow: 'Allow',
    deny: 'Deny',
    trust: "Don't ask again until the MCP server is stopped"
  }
}

const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26']
const MAX_BODY = 8 * 1024 * 1024
const MAX_OUTPUT = 100 * 1024
const MAX_READ = 1024 * 1024
const MAX_ENTRIES = 1000
const IDLE_MS = 5 * 60_000
const RECENT = 30

type Json = Record<string, unknown>

interface RpcMessage {
  jsonrpc?: unknown
  id?: string | number | null
  method?: unknown
  params?: Json
}

export interface ConfirmRequest {
  title: string
  message: string
  detail: string
  allow: string
  deny: string
  trust: string
}
export type ConfirmAnswer = 'allow' | 'trust' | 'deny'

/** Tool failures the agent should see as a normal error result. */
class ToolError extends Error {}

interface Tool {
  name: string
  description: string
  inputSchema: Json
  annotations: Json
  run(args: Json, call: McpCall): Promise<string>
}

interface Pooled {
  conn: SshConnection
  sftp?: Promise<SFTPWrapper>
  users: number
  idle?: NodeJS.Timeout
}

interface PoolEntry {
  ready: Promise<Pooled>
}

/** Keeps the last `max` bytes of a stream. */
class Tail {
  private chunks: Buffer[] = []
  private size = 0
  dropped = 0
  constructor(private max: number) {}
  push(b: Buffer): void {
    this.chunks.push(b)
    this.size += b.length
    while (this.size > this.max) {
      const over = this.size - this.max
      const first = this.chunks[0]
      if (first.length <= over) {
        this.chunks.shift()
        this.size -= first.length
        this.dropped += first.length
      } else {
        this.chunks[0] = first.subarray(over)
        this.size -= over
        this.dropped += over
      }
    }
  }
  text(): string {
    const body = Buffer.concat(this.chunks).toString('utf8')
    return this.dropped ? `${fmt(tr(S).dropped, String(this.dropped))}\n${body}` : body
  }
}

function str(args: Json, key: string, required = true): string | undefined {
  const v = args[key]
  if (typeof v === 'string' && v !== '') return v
  if (required) throw new ToolError(fmt(tr(S).missingArg, key))
  return undefined
}

function int(args: Json, key: string, def: number, min: number, max: number): number {
  const v = Number(args[key])
  if (args[key] === undefined || !Number.isFinite(v)) return def
  return Math.min(max, Math.max(min, Math.floor(v)))
}

function sshHosts(): Host[] {
  return vault.list<Host>('hosts').filter((h) => h.protocol === 'ssh' || h.protocol === 'mosh')
}

function findHost(ref: string): Host {
  const hosts = sshHosts()
  const byId = hosts.find((h) => h.id === ref)
  if (byId) return byId
  const q = ref.trim().toLowerCase()
  const byLabel = hosts.filter((h) => h.label.toLowerCase() === q)
  const matches = byLabel.length ? byLabel : hosts.filter((h) => h.address.toLowerCase() === q)
  if (matches.length === 1) return matches[0]
  if (matches.length > 1)
    throw new ToolError(fmt(tr(S).ambiguous, ref, matches.map((h) => h.id).join(', ')))
  throw new ToolError(fmt(tr(S).noHost, ref))
}

function groupPath(groupId: string | undefined, groups: Group[]): string {
  const names: string[] = []
  const seen = new Set<string>()
  let g = groups.find((x) => x.id === groupId)
  while (g && !seen.has(g.id)) {
    seen.add(g.id)
    names.unshift(g.label)
    g = groups.find((x) => x.id === g!.parentId)
  }
  return names.join(' / ')
}

function newToken(): string {
  return randomBytes(32).toString('base64url')
}

const digest = (s: string): Buffer => createHash('sha256').update(s).digest()

function reply(res: ServerResponse, status: number, body?: unknown, headers = {}): void {
  if (body === undefined) {
    res.writeHead(status, headers)
    res.end()
    return
  }
  const json = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    ...headers
  })
  res.end(json)
}

function readBody(req: IncomingMessage): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > MAX_BODY) {
        resolve(null)
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

const rpcError = (id: RpcMessage['id'], code: number, message: string): Json => ({
  jsonrpc: '2.0',
  id: id ?? null,
  error: { code, message }
})

class McpServer extends EventEmitter {
  private server: Server | null = null
  private port = 0
  private error?: string
  private recent: McpCall[] = []
  private pool = new Map<string, PoolEntry>()
  private trustAll = false
  private confirmQueue: Promise<unknown> = Promise.resolve()
  /** Set by ipc.ts: shows a native dialog over the Termos window. */
  confirmer: ((q: ConfirmRequest) => Promise<ConfirmAnswer>) | null = null
  version = '0'

  // ── lifecycle ──────────────────────────────────────────────────────────────

  status(): McpStatus {
    const port = this.server
      ? this.port
      : vault.isUnlocked()
        ? vault.get().settings.mcp.port
        : DEFAULT_SETTINGS.mcp.port
    return {
      running: !!this.server,
      url: `http://127.0.0.1:${port}/mcp`,
      error: this.error,
      recent: this.recent
    }
  }

  private changed(): void {
    this.emit('status', this.status())
  }

  async start(): Promise<McpStatus> {
    if (this.server) return this.status()
    const cfg = vault.get().settings.mcp
    if (!cfg.token) vault.setMcpToken(newToken())
    const port = cfg.port
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      this.error = tr(S).badPort
      this.changed()
      throw new Error(this.error)
    }
    const server = createServer((req, res) => {
      this.handle(req, res).catch(() => {
        if (!res.headersSent) res.writeHead(500)
        res.end()
      })
    })
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(port, '127.0.0.1', () => {
          server.off('error', reject)
          resolve()
        })
      })
    } catch (err) {
      const e = err as NodeJS.ErrnoException
      this.error = e.code === 'EADDRINUSE' ? fmt(tr(S).portInUse, String(port)) : e.message
      this.changed()
      throw new Error(this.error)
    }
    server.on('error', () => {})
    this.server = server
    this.port = port
    this.error = undefined
    this.changed()
    return this.status()
  }

  stop(): McpStatus {
    if (this.server) {
      this.server.close()
      this.server.closeAllConnections()
      this.server = null
    }
    for (const id of [...this.pool.keys()]) this.drop(id)
    this.trustAll = false
    this.changed()
    return this.status()
  }

  regenerateToken(): McpStatus {
    vault.setMcpToken(newToken())
    return this.status()
  }

  // ── HTTP / JSON-RPC ────────────────────────────────────────────────────────

  private authorized(header: string | undefined): boolean {
    const token = vault.isUnlocked() ? vault.get().settings.mcp.token : ''
    const m = /^Bearer\s+(\S+)\s*$/i.exec(header ?? '')
    if (!token || !m) return false
    return timingSafeEqual(digest(m[1]), digest(token))
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const host = (req.headers.host ?? '').toLowerCase()
    if (host !== `127.0.0.1:${this.port}` && host !== `localhost:${this.port}`)
      return reply(res, 403, { error: 'forbidden host' })
    // Browsers always send Origin on cross-site requests; MCP clients do not.
    if (req.headers.origin) return reply(res, 403, { error: 'browser requests are not allowed' })
    if ((req.url ?? '').split('?')[0] !== '/mcp') return reply(res, 404, { error: 'not found' })
    if (!this.authorized(req.headers.authorization))
      return reply(res, 401, { error: 'unauthorized' }, { 'WWW-Authenticate': 'Bearer' })
    // Stateless server: no SSE stream to GET, no session to DELETE.
    if (req.method !== 'POST') return reply(res, 405, undefined, { Allow: 'POST' })

    const raw = await readBody(req)
    if (raw === null) return reply(res, 413, { error: 'request too large' })
    let body: unknown
    try {
      body = JSON.parse(raw)
    } catch {
      return reply(res, 400, rpcError(null, -32700, 'Parse error'))
    }
    const batch = Array.isArray(body)
    const messages = (batch ? body : [body]) as RpcMessage[]
    const out: Json[] = []
    for (const m of messages) {
      if (!m || typeof m !== 'object' || m.jsonrpc !== '2.0') {
        out.push(rpcError(null, -32600, 'Invalid Request'))
        continue
      }
      // Notifications and responses need no answer.
      if (typeof m.method !== 'string' || m.id === undefined || m.id === null) continue
      out.push(await this.dispatch(m))
    }
    if (!out.length) return reply(res, 202)
    reply(res, 200, batch ? out : out[0])
  }

  private async dispatch(m: RpcMessage): Promise<Json> {
    const ok = (result: unknown): Json => ({ jsonrpc: '2.0', id: m.id, result })
    const params = (m.params && typeof m.params === 'object' ? m.params : {}) as Json
    switch (m.method) {
      case 'initialize': {
        const asked = String(params.protocolVersion ?? '')
        return ok({
          protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'termos', title: 'Termos', version: this.version },
          instructions:
            'Termos gives access to the SSH hosts the user saved in the Termos app. Call ' +
            'list_hosts first, then pass a host id to the other tools. Credentials never leave ' +
            'Termos. Commands and file writes may wait for the user to approve them in Termos.'
        })
      }
      case 'ping':
        return ok({})
      case 'tools/list':
        return ok({
          tools: this.tools.map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
            annotations: t.annotations
          }))
        })
      case 'tools/call': {
        const tool = this.tools.find((t) => t.name === params.name)
        if (!tool) return rpcError(m.id, -32602, `Unknown tool: ${String(params.name)}`)
        const args = (
          params.arguments && typeof params.arguments === 'object' ? params.arguments : {}
        ) as Json
        return ok(await this.callTool(tool, args))
      }
      default:
        return rpcError(m.id, -32601, `Method not found: ${String(m.method)}`)
    }
  }

  private async callTool(tool: Tool, args: Json): Promise<Json> {
    const call: McpCall = { at: Date.now(), tool: tool.name, ok: true }
    try {
      if (!vault.isUnlocked()) throw new ToolError(tr(S).locked)
      const text = await tool.run(args, call)
      return { content: [{ type: 'text', text }] }
    } catch (err) {
      call.ok = false
      call.error = (err as Error).message
      return { content: [{ type: 'text', text: call.error }], isError: true }
    } finally {
      this.recent = [call, ...this.recent].slice(0, RECENT)
      this.changed()
    }
  }

  // ── approval ───────────────────────────────────────────────────────────────

  private async approve(title: string, message: string, detail: string): Promise<void> {
    if (this.trustAll || !vault.get().settings.mcp.confirm) return
    const t = tr(S)
    // One dialog at a time; a later request re-checks trustAll after the earlier answer.
    const run = this.confirmQueue.then(async (): Promise<ConfirmAnswer> => {
      if (this.trustAll) return 'allow'
      if (!this.confirmer) throw new ToolError(t.noWindow)
      return this.confirmer({
        title,
        message,
        detail,
        allow: t.allow,
        deny: t.deny,
        trust: t.trust
      })
    })
    this.confirmQueue = run.catch(() => {})
    const answer = await run
    if (answer === 'trust') this.trustAll = true
    if (answer === 'deny') throw new ToolError(t.denied)
  }

  // ── SSH connection pool ────────────────────────────────────────────────────

  private async acquire(host: Host): Promise<Pooled> {
    let entry = this.pool.get(host.id)
    if (!entry) {
      const e: PoolEntry = { ready: this.connect(host, () => this.pool.get(host.id) === e) }
      entry = e
      this.pool.set(host.id, e)
      e.ready.catch(() => {
        if (this.pool.get(host.id) === e) this.pool.delete(host.id)
      })
    }
    const pooled = await entry.ready
    pooled.users++
    if (pooled.idle) clearTimeout(pooled.idle)
    pooled.idle = undefined
    return pooled
  }

  private release(hostId: string, pooled: Pooled): void {
    pooled.users = Math.max(0, pooled.users - 1)
    if (pooled.users === 0) {
      pooled.idle = setTimeout(() => this.drop(hostId), IDLE_MS)
      pooled.idle.unref()
    }
  }

  private async connect(host: Host, isCurrent: () => boolean): Promise<Pooled> {
    // A hidden session context lets host-key and password prompts reach the Termos window.
    const ctx = sessions.create(`mcp:${host.label}`, host.id)
    try {
      const conn = await connectSsh(host.id, ctx)
      conn.client.once('close', () => {
        if (isCurrent()) this.pool.delete(host.id)
      })
      return { conn, users: 0 }
    } finally {
      sessions.close(ctx.id)
    }
  }

  private drop(hostId: string): void {
    const entry = this.pool.get(hostId)
    this.pool.delete(hostId)
    entry?.ready.then(
      (p) => {
        if (p.idle) clearTimeout(p.idle)
        p.conn.close()
      },
      () => {}
    )
  }

  private async withHost<T>(ref: string, fn: (p: Pooled, host: Host) => Promise<T>): Promise<T> {
    const host = findHost(ref)
    const pooled = await this.acquire(host)
    try {
      return await fn(pooled, host)
    } finally {
      this.release(host.id, pooled)
    }
  }

  private sftp(p: Pooled): Promise<SFTPWrapper> {
    if (!p.sftp) {
      const s = new Promise<SFTPWrapper>((resolve, reject) =>
        p.conn.client.sftp((err, sftp) => (err ? reject(err) : resolve(sftp)))
      )
      p.sftp = s
      s.catch(() => {
        if (p.sftp === s) p.sftp = undefined
      })
    }
    return p.sftp
  }

  // ── tools ──────────────────────────────────────────────────────────────────

  private readonly tools: Tool[] = [
    {
      name: 'list_hosts',
      description:
        'List the SSH hosts saved in Termos: id, label, address, port, user, group path, tags ' +
        'and detected OS. Passwords and keys are never included.',
      inputSchema: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'Optional filter on label, address, group or tag (case-insensitive).'
          }
        },
        additionalProperties: false
      },
      annotations: { title: 'List hosts', readOnlyHint: true, openWorldHint: false },
      run: async (args) => {
        const q = str(args, 'query', false)?.toLowerCase()
        const groups = vault.list<Group>('groups')
        const rows = sshHosts().map((h) => {
          const r = resolveHost(h.id)
          return {
            id: h.id,
            label: h.label,
            address: h.address,
            port: r.config.port ?? 22,
            user: r.username,
            group: groupPath(h.groupId, groups) || undefined,
            tags: h.tags.length ? h.tags : undefined,
            os: h.os
          }
        })
        const hits = q
          ? rows.filter((r) =>
              [r.label, r.address, r.group ?? '', ...(r.tags ?? [])].some((s) =>
                s.toLowerCase().includes(q)
              )
            )
          : rows
        return JSON.stringify(hits, null, 2)
      }
    },
    {
      name: 'run_command',
      description:
        'Run a shell command on a saved host over SSH and return its exit code, stdout and ' +
        'stderr. It runs non-interactively without a TTY: commands that wait for input ' +
        '(sudo password, pagers, editors) hang until the timeout. The user may have to ' +
        'approve the command in Termos first.',
      inputSchema: {
        type: 'object',
        properties: {
          host: { type: 'string', description: 'Host id from list_hosts (or its exact label).' },
          command: { type: 'string', description: 'Shell command to run.' },
          timeout_seconds: {
            type: 'integer',
            minimum: 1,
            maximum: 600,
            description: 'Stop the command after this many seconds (default 60).'
          }
        },
        required: ['host', 'command'],
        additionalProperties: false
      },
      annotations: {
        title: 'Run command',
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: true
      },
      run: (args, call) => {
        const command = str(args, 'command')!
        const timeout = int(args, 'timeout_seconds', 60, 1, 600)
        call.detail = command
        return this.withHost(str(args, 'host')!, async (p, host) => {
          call.host = host.label
          const t = tr(S)
          await this.approve(t.askRunTitle, fmt(t.askRun, host.label), command)
          return runCommand(p.conn, command, timeout)
        })
      }
    },
    {
      name: 'list_snippets',
      description:
        'List the command snippets saved in Termos with their script and the {{variables}} ' +
        'they need. Run one with run_snippet.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { title: 'List snippets', readOnlyHint: true, openWorldHint: false },
      run: async () =>
        JSON.stringify(
          vault.list<Snippet>('snippets').map((s) => ({
            id: s.id,
            label: s.label,
            script: s.script,
            variables: snippetVars(s.script).map((v) => ({ name: v.name, default: v.default }))
          })),
          null,
          2
        )
    },
    {
      name: 'run_snippet',
      description:
        'Run a saved snippet on a saved host over SSH (like run_command, without a TTY) and ' +
        'return exit code, stdout and stderr. Variables missing from `variables` use their ' +
        'default, or an empty string. The user may have to approve it in Termos first.',
      inputSchema: {
        type: 'object',
        properties: {
          host: { type: 'string', description: 'Host id from list_hosts (or its exact label).' },
          snippet: { type: 'string', description: 'Snippet id or exact label from list_snippets.' },
          variables: {
            type: 'object',
            additionalProperties: { type: 'string' },
            description: 'Values for the snippet {{variables}}.'
          },
          timeout_seconds: { type: 'integer', minimum: 1, maximum: 600 }
        },
        required: ['host', 'snippet'],
        additionalProperties: false
      },
      annotations: {
        title: 'Run snippet',
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: true
      },
      run: (args, call) => {
        const ref = str(args, 'snippet')!
        const all = vault.list<Snippet>('snippets')
        const snip = all.find((s) => s.id === ref) ?? all.find((s) => s.label === ref)
        if (!snip) throw new ToolError(`Snippet "${ref}" not found. Call list_snippets.`)
        const raw = args.variables
        const values: Record<string, string> = {}
        if (raw && typeof raw === 'object')
          for (const [k, v] of Object.entries(raw)) if (typeof v === 'string') values[k] = v
        const command = fillSnippet(snip.script, values)
        const timeout = int(args, 'timeout_seconds', 60, 1, 600)
        call.detail = `${snip.label}: ${command}`
        return this.withHost(str(args, 'host')!, async (p, host) => {
          call.host = host.label
          const t = tr(S)
          await this.approve(t.askRunTitle, fmt(t.askRun, host.label), command)
          return runCommand(p.conn, command, timeout)
        })
      }
    },
    {
      name: 'list_directory',
      description: 'List a directory on a saved host over SFTP (type, size, modified time, name).',
      inputSchema: {
        type: 'object',
        properties: {
          host: { type: 'string', description: 'Host id from list_hosts (or its exact label).' },
          path: { type: 'string', description: "Directory path (default: the user's home)." }
        },
        required: ['host'],
        additionalProperties: false
      },
      annotations: { title: 'List directory', readOnlyHint: true, openWorldHint: true },
      run: (args, call) =>
        this.withHost(str(args, 'host')!, async (p, host) => {
          call.host = host.label
          const sftp = await this.sftp(p)
          const dir = await sftpCall<string>((cb) =>
            sftp.realpath(str(args, 'path', false) ?? '.', cb)
          )
          call.detail = dir
          const items = await sftpCall<{ filename: string; attrs: Stats }[]>((cb) =>
            sftp.readdir(dir, cb)
          )
          items.sort((a, b) => a.filename.localeCompare(b.filename))
          const lines = items.slice(0, MAX_ENTRIES).map(({ filename, attrs }) => {
            const type = (attrs.mode ?? 0) & 0o170000
            const kind = type === 0o040000 ? 'd' : type === 0o120000 ? 'l' : '-'
            const when = new Date((attrs.mtime ?? 0) * 1000).toISOString().slice(0, 16)
            return `${kind} ${String(attrs.size ?? 0).padStart(12)} ${when} ${filename}`
          })
          if (items.length > MAX_ENTRIES) lines.push(`… ${items.length - MAX_ENTRIES} more`)
          return `${dir}\n${lines.join('\n')}`
        })
    },
    {
      name: 'read_file',
      description: 'Read a text file from a saved host over SFTP (up to 1 MB).',
      inputSchema: {
        type: 'object',
        properties: {
          host: { type: 'string', description: 'Host id from list_hosts (or its exact label).' },
          path: { type: 'string', description: 'File path.' },
          max_bytes: {
            type: 'integer',
            minimum: 1,
            maximum: MAX_READ,
            description: 'Read at most this many bytes from the start (default 262144).'
          }
        },
        required: ['host', 'path'],
        additionalProperties: false
      },
      annotations: { title: 'Read file', readOnlyHint: true, openWorldHint: true },
      run: (args, call) => {
        const path = str(args, 'path')!
        const limit = int(args, 'max_bytes', 256 * 1024, 1, MAX_READ)
        call.detail = path
        return this.withHost(str(args, 'host')!, async (p, host) => {
          call.host = host.label
          const sftp = await this.sftp(p)
          const st = await sftpCall<Stats>((cb) => sftp.stat(path, cb))
          const size = st.size ?? 0
          const buf = await readHead(sftp, path, Math.min(limit, size))
          if (buf.subarray(0, 8192).includes(0)) return fmt(tr(S).binary, String(size))
          const text = buf.toString('utf8')
          return size > buf.length
            ? `${text}\n${fmt(tr(S).truncated, String(buf.length), String(size))}`
            : text
        })
      }
    },
    {
      name: 'write_file',
      description:
        'Create or overwrite a text file on a saved host over SFTP. The user may have to ' +
        'approve the write in Termos first.',
      inputSchema: {
        type: 'object',
        properties: {
          host: { type: 'string', description: 'Host id from list_hosts (or its exact label).' },
          path: { type: 'string', description: 'File path; an existing file is replaced.' },
          content: { type: 'string', description: 'Full new file contents (UTF-8).' }
        },
        required: ['host', 'path', 'content'],
        additionalProperties: false
      },
      annotations: {
        title: 'Write file',
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: true
      },
      run: (args, call) => {
        const path = str(args, 'path')!
        if (typeof args.content !== 'string') throw new ToolError(fmt(tr(S).missingArg, 'content'))
        const content = args.content
        const bytes = Buffer.byteLength(content)
        call.detail = `${path} (${bytes} B)`
        return this.withHost(str(args, 'host')!, async (p, host) => {
          call.host = host.label
          const t = tr(S)
          const preview = content.length > 600 ? content.slice(0, 600) + '\n…' : content
          await this.approve(
            t.askWriteTitle,
            fmt(t.askWrite, host.label),
            `${path} (${bytes} B)\n\n${preview}`
          )
          const sftp = await this.sftp(p)
          await sftpCall<void>((cb) => sftp.writeFile(path, content, (err) => cb(err, undefined)))
          return `Wrote ${bytes} bytes to ${path}`
        })
      }
    }
  ]
}

const sftpCall = <T>(fn: (cb: (err: Error | null | undefined, v: T) => void) => void): Promise<T> =>
  new Promise((resolve, reject) => fn((err, v) => (err ? reject(err) : resolve(v))))

function readHead(sftp: SFTPWrapper, path: string, bytes: number): Promise<Buffer> {
  if (bytes <= 0) return Promise.resolve(Buffer.alloc(0))
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    const s = sftp.createReadStream(path, { start: 0, end: bytes - 1 })
    s.on('data', (c: Buffer) => chunks.push(c))
    s.on('end', () => resolve(Buffer.concat(chunks)))
    s.on('error', reject)
  })
}

function runCommand(conn: SshConnection, command: string, timeoutSec: number): Promise<string> {
  return new Promise((resolve, reject) => {
    conn.client.exec(command, (err, ch) => {
      if (err) return reject(err)
      const out = new Tail(MAX_OUTPUT)
      const errOut = new Tail(MAX_OUTPUT)
      let timedOut = false
      const timer = setTimeout(() => {
        timedOut = true
        ch.signal('KILL')
        ch.close()
      }, timeoutSec * 1000)
      ch.on('data', (d: Buffer) => out.push(d))
      ch.stderr.on('data', (d: Buffer) => errOut.push(d))
      ch.on('close', (code: number | null, signal?: string) => {
        clearTimeout(timer)
        const head = timedOut
          ? fmt(tr(S).timedOut, String(timeoutSec))
          : signal
            ? `signal: ${signal}`
            : `exit code: ${code ?? 'unknown'}`
        const parts = [head]
        const so = out.text()
        const se = errOut.text()
        if (so) parts.push(`--- stdout ---\n${so}`)
        if (se) parts.push(`--- stderr ---\n${se}`)
        resolve(parts.join('\n'))
      })
    })
  })
}

export const mcp = new McpServer()
