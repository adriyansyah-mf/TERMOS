import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { SFTPWrapper, Stats } from 'ssh2'
import type { McpCall, McpStatus } from '../shared/api'
import { fillSnippet, snippetVars } from '../shared/snippetVars'
import {
  DEFAULT_SETTINGS,
  type Group,
  type HardeningProfile,
  type HardeningResult,
  type Host,
  type ProxmoxServer,
  type Snippet
} from '../shared/types'
import { ACTIONS, isRuntime, type ContainerAction, type DockerRuntime } from '../shared/docker'
import type { IacCommand } from '../shared/iac'
import * as docker from './docker'
import * as hardening from './hardening'
import { proxmoxClient, type GuestAction, type GuestType } from './proxmox'
import * as iac from './terraform'
import { execOn } from './sessions/backends'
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
    trust: 'Jangan tanya lagi sampai server MCP dihentikan',
    askChangeTitle: 'AI ingin mengubah sesuatu',
    askDocker: 'Izinkan agent AI mengubah container di %s?',
    askHarden: 'Izinkan agent AI menjalankan hardening "%s" di %s?',
    askPve: 'Izinkan agent AI mengubah VM/CT di Proxmox %s?',
    askIac: 'Izinkan agent AI menjalankan Terraform untuk %s?',
    askIacWrite: 'Izinkan agent AI menulis file Terraform untuk %s?',
    noDocker: 'Docker atau Podman tidak ditemukan di %s',
    noProfile: 'Profil hardening "%s" tidak ditemukan. Panggil list_hardening_profiles.',
    noServer: 'Server Proxmox "%s" tidak ditemukan. Server yang ada: %s',
    pickServer: 'Ada beberapa server Proxmox; isi "server" dengan salah satu: %s'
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
    trust: "Don't ask again until the MCP server is stopped",
    askChangeTitle: 'AI wants to change something',
    askDocker: 'Allow the AI agent to change a container on %s?',
    askHarden: 'Allow the AI agent to run hardening "%s" on %s?',
    askPve: 'Allow the AI agent to change a VM/CT on Proxmox %s?',
    askIac: 'Allow the AI agent to run Terraform for %s?',
    askIacWrite: 'Allow the AI agent to write a Terraform file for %s?',
    noDocker: 'Docker or Podman was not found on %s',
    noProfile: 'Hardening profile "%s" not found. Call list_hardening_profiles.',
    noServer: 'Proxmox server "%s" not found. Available: %s',
    pickServer: 'Several Proxmox servers exist; set "server" to one of: %s'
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

function findProfile(ref: string): HardeningProfile {
  const all = vault.list<HardeningProfile>('hardeningProfiles')
  const p = all.find((x) => x.id === ref) ?? all.find((x) => x.label === ref)
  if (!p) throw new ToolError(fmt(tr(S).noProfile, ref))
  return p
}

function findServer(ref: string | undefined): ProxmoxServer {
  const all = vault.list<ProxmoxServer>('proxmox')
  const names = all.map((s) => `${s.label} (${s.id})`).join(', ') || '-'
  if (!ref) {
    if (all.length === 1) return all[0]
    throw new ToolError(fmt(tr(S).pickServer, names))
  }
  const s = all.find((x) => x.id === ref) ?? all.find((x) => x.label === ref)
  if (!s) throw new ToolError(fmt(tr(S).noServer, ref, names))
  return s
}

const HOST_ARG = { type: 'string', description: 'Host id from list_hosts (or its exact label).' }
const SERVER_ARG = {
  type: 'string',
  description: 'Proxmox server id or label; may be omitted when only one is saved.'
}
const RUNTIME_ARG = {
  type: 'string',
  enum: ['docker', 'podman'],
  description: 'Container runtime (default: the first one found on the host).'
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
    },

    // ── docker / podman ──────────────────────────────────────────────────────
    {
      name: 'docker_list_containers',
      description:
        'List Docker or Podman containers on a saved host (running and stopped) with image, ' +
        'status, ports and, for running ones, CPU and memory use.',
      inputSchema: {
        type: 'object',
        properties: { host: HOST_ARG, runtime: RUNTIME_ARG },
        required: ['host'],
        additionalProperties: false
      },
      annotations: { title: 'List containers', readOnlyHint: true, openWorldHint: true },
      run: (args, call) =>
        this.withHost(str(args, 'host')!, async (p, host) => {
          call.host = host.label
          const rt = await this.runtime(p, host, args)
          const r = await docker.containers(this.exec(p), rt)
          return JSON.stringify({ runtime: rt, ...r }, null, 2)
        })
    },
    {
      name: 'docker_container_action',
      description:
        'Start, stop, restart, pause, unpause, kill or remove (rm -f) a container on a saved ' +
        'host. The user may have to approve it in Termos first.',
      inputSchema: {
        type: 'object',
        properties: {
          host: HOST_ARG,
          container: { type: 'string', description: 'Container id or name.' },
          action: { type: 'string', enum: ACTIONS },
          runtime: RUNTIME_ARG
        },
        required: ['host', 'container', 'action'],
        additionalProperties: false
      },
      annotations: {
        title: 'Container action',
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: true
      },
      run: (args, call) => {
        const action = str(args, 'action')! as ContainerAction
        if (!ACTIONS.includes(action)) throw new ToolError(`Unknown action: ${action}`)
        const ref = str(args, 'container')!
        return this.withHost(str(args, 'host')!, async (p, host) => {
          call.host = host.label
          const rt = await this.runtime(p, host, args)
          call.detail = `${rt} ${action} ${ref}`
          const t = tr(S)
          await this.approve(t.askChangeTitle, fmt(t.askDocker, host.label), call.detail)
          await docker.action(this.exec(p), rt, action, ref)
          return `${call.detail}: ok`
        })
      }
    },
    {
      name: 'docker_logs',
      description: 'Read the last lines of a container log on a saved host, with timestamps.',
      inputSchema: {
        type: 'object',
        properties: {
          host: HOST_ARG,
          container: { type: 'string', description: 'Container id or name.' },
          tail: {
            type: 'integer',
            minimum: 10,
            maximum: 5000,
            description: 'Lines (default 200).'
          },
          runtime: RUNTIME_ARG
        },
        required: ['host', 'container'],
        additionalProperties: false
      },
      annotations: { title: 'Container logs', readOnlyHint: true, openWorldHint: true },
      run: (args, call) =>
        this.withHost(str(args, 'host')!, async (p, host) => {
          call.host = host.label
          const ref = str(args, 'container')!
          call.detail = ref
          const rt = await this.runtime(p, host, args)
          const text = await docker.logs(this.exec(p), rt, ref, int(args, 'tail', 200, 10, 5000))
          return text.length > MAX_OUTPUT ? text.slice(-MAX_OUTPUT) : text
        })
    },

    // ── hardening ────────────────────────────────────────────────────────────
    {
      name: 'list_hardening_profiles',
      description:
        'List the server hardening checklists saved in Termos, with each step: id, title, ' +
        'check command (exit 0 = done), apply command, and whether it runs as root.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { title: 'List hardening profiles', readOnlyHint: true, openWorldHint: false },
      run: async () =>
        JSON.stringify(
          vault.list<HardeningProfile>('hardeningProfiles').map((p) => ({
            id: p.id,
            label: p.label,
            description: p.description,
            steps: p.steps
          })),
          null,
          2
        )
    },
    {
      name: 'hardening_status',
      description:
        'The last known hardening checklist of a host, from the vault (no connection is ' +
        'made): for each step pass, fail, error or manual, when it was checked, and output.',
      inputSchema: {
        type: 'object',
        properties: {
          host: HOST_ARG,
          profile: { type: 'string', description: 'Profile id or label (default: all).' }
        },
        required: ['host'],
        additionalProperties: false
      },
      annotations: { title: 'Hardening status', readOnlyHint: true, openWorldHint: false },
      run: async (args, call) => {
        const host = findHost(str(args, 'host')!)
        call.host = host.label
        const ref = str(args, 'profile', false)
        const profiles = ref
          ? [findProfile(ref)]
          : vault.list<HardeningProfile>('hardeningProfiles')
        const results = vault.list<HardeningResult>('hardeningResults')
        return JSON.stringify(
          profiles.map((p) => {
            const r = results.find((x) => x.hostId === host.id && x.profileId === p.id)
            return {
              profile: p.label,
              profileId: p.id,
              checkedAt: r?.checkedAt ? new Date(r.checkedAt).toISOString() : null,
              steps: p.steps.map((s) => ({
                id: s.id,
                title: s.title,
                state: r?.steps[s.id]?.state ?? 'unknown',
                output: r?.steps[s.id]?.output
              }))
            }
          }),
          null,
          2
        )
      }
    },
    {
      name: 'hardening_check',
      description:
        "Run a hardening profile's check commands on a saved host and store the results. " +
        'Checks are meant to change nothing, but they are user-written shell commands (some ' +
        'through sudo), so the user may have to approve them in Termos first.',
      inputSchema: {
        type: 'object',
        properties: {
          host: HOST_ARG,
          profile: { type: 'string', description: 'Profile id or label.' }
        },
        required: ['host', 'profile'],
        additionalProperties: false
      },
      annotations: { title: 'Hardening check', readOnlyHint: false, openWorldHint: true },
      run: async (args, call) => {
        const host = findHost(str(args, 'host')!)
        const profile = findProfile(str(args, 'profile')!)
        call.host = host.label
        call.detail = `check ${profile.label}`
        const t = tr(S)
        await this.approve(
          t.askChangeTitle,
          fmt(t.askHarden, profile.label, host.label),
          profile.steps.map((s) => `${s.title}\n  ${s.check}`).join('\n')
        )
        return summarize(profile, await hardening.check(host.id, profile.id))
      }
    },
    {
      name: 'hardening_apply',
      description:
        'Apply a hardening profile on a saved host: for each step that does not pass yet, run ' +
        'its apply command and check again. Stops at the first step that still fails. Can ' +
        'change SSH and firewall settings. The user may have to approve it in Termos first.',
      inputSchema: {
        type: 'object',
        properties: {
          host: HOST_ARG,
          profile: { type: 'string', description: 'Profile id or label.' },
          steps: {
            type: 'array',
            items: { type: 'string' },
            description: 'Only these step ids (default: every step).'
          }
        },
        required: ['host', 'profile'],
        additionalProperties: false
      },
      annotations: {
        title: 'Hardening apply',
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: true
      },
      run: async (args, call) => {
        const host = findHost(str(args, 'host')!)
        const profile = findProfile(str(args, 'profile')!)
        const ids = Array.isArray(args.steps)
          ? args.steps.filter((x): x is string => typeof x === 'string')
          : undefined
        const steps = profile.steps.filter((s) => !ids || ids.includes(s.id))
        call.host = host.label
        call.detail = `apply ${profile.label}`
        const t = tr(S)
        await this.approve(
          t.askChangeTitle,
          fmt(t.askHarden, profile.label, host.label),
          steps.map((s) => `${s.title}\n${s.apply || '(check only)'}`).join('\n\n')
        )
        return summarize(profile, await hardening.apply(host.id, profile.id, ids))
      }
    },

    // ── proxmox & infrastructure as code ───────────────────────────────────────
    {
      name: 'proxmox_list_resources',
      description:
        'List nodes, VMs, containers and storage of a Proxmox server saved in Termos, with ' +
        'status, CPU, memory, disk and tags.',
      inputSchema: {
        type: 'object',
        properties: { server: SERVER_ARG },
        additionalProperties: false
      },
      annotations: { title: 'Proxmox resources', readOnlyHint: true, openWorldHint: true },
      run: async (args, call) => {
        const s = findServer(str(args, 'server', false))
        call.host = s.label
        return JSON.stringify(await proxmoxClient(s).resources(), null, 2)
      }
    },
    {
      name: 'proxmox_guest_action',
      description:
        'Start, shutdown, stop (force), reboot, suspend or resume a Proxmox VM (qemu) or ' +
        'container (lxc). The user may have to approve it in Termos first.',
      inputSchema: {
        type: 'object',
        properties: {
          server: SERVER_ARG,
          node: { type: 'string' },
          type: { type: 'string', enum: ['qemu', 'lxc'] },
          vmid: { type: 'integer', minimum: 100 },
          action: {
            type: 'string',
            enum: ['start', 'shutdown', 'stop', 'reboot', 'suspend', 'resume']
          }
        },
        required: ['node', 'type', 'vmid', 'action'],
        additionalProperties: false
      },
      annotations: {
        title: 'Proxmox guest action',
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: true
      },
      run: async (args, call) => {
        const s = findServer(str(args, 'server', false))
        const type = str(args, 'type')! as GuestType
        const action = str(args, 'action')! as GuestAction
        if (!['qemu', 'lxc'].includes(type)) throw new ToolError('type must be qemu or lxc')
        if (!['start', 'shutdown', 'stop', 'reboot', 'suspend', 'resume'].includes(action))
          throw new ToolError(`Unknown action: ${action}`)
        const vmid = int(args, 'vmid', 0, 100, 999_999_999)
        const node = str(args, 'node')!
        call.host = s.label
        call.detail = `${action} ${type} ${vmid} on ${node}`
        const t = tr(S)
        await this.approve(t.askChangeTitle, fmt(t.askPve, s.label), call.detail)
        const upid = await proxmoxClient(s).guestAction(node, type, vmid, action)
        return `Sent: ${call.detail} (task ${upid})`
      }
    },
    {
      name: 'iac_list_files',
      description:
        "List the Terraform/OpenTofu files in a Proxmox server's workspace in Termos. The " +
        'bpg/proxmox provider is preconfigured; credentials come from Termos.',
      inputSchema: {
        type: 'object',
        properties: { server: SERVER_ARG },
        additionalProperties: false
      },
      annotations: { title: 'List IaC files', readOnlyHint: true, openWorldHint: false },
      run: async (args) => JSON.stringify(iac.listFiles(findServer(str(args, 'server', false)).id))
    },
    {
      name: 'iac_read_file',
      description: 'Read a .tf or .tfvars file from the Proxmox IaC workspace.',
      inputSchema: {
        type: 'object',
        properties: { server: SERVER_ARG, name: { type: 'string', description: 'e.g. main.tf' } },
        required: ['name'],
        additionalProperties: false
      },
      annotations: { title: 'Read IaC file', readOnlyHint: true, openWorldHint: false },
      run: async (args) =>
        iac.readFile(findServer(str(args, 'server', false)).id, str(args, 'name')!)
    },
    {
      name: 'iac_write_file',
      description:
        'Create or replace a .tf or .tfvars file in the Proxmox IaC workspace. Discards the ' +
        'saved plan. The user may have to approve it in Termos first.',
      inputSchema: {
        type: 'object',
        properties: {
          server: SERVER_ARG,
          name: { type: 'string', description: 'Flat file name ending in .tf or .tfvars.' },
          content: { type: 'string' }
        },
        required: ['name', 'content'],
        additionalProperties: false
      },
      annotations: {
        title: 'Write IaC file',
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: false
      },
      run: async (args, call) => {
        const s = findServer(str(args, 'server', false))
        const name = str(args, 'name')!
        if (typeof args.content !== 'string') throw new ToolError(fmt(tr(S).missingArg, 'content'))
        call.host = s.label
        call.detail = name
        const t = tr(S)
        const c = args.content
        await this.approve(
          t.askWriteTitle,
          fmt(t.askIacWrite, s.label),
          `${name}\n\n${c.length > 1200 ? c.slice(0, 1200) + '\n…' : c}`
        )
        iac.writeFile(s.id, name, c)
        return `Wrote ${Buffer.byteLength(c)} bytes to ${name}`
      }
    },
    {
      name: 'iac_run',
      description:
        'Run terraform (or tofu) in the Proxmox IaC workspace and wait for it: init, ' +
        'validate, fmt, plan (saves the plan), apply (applies the saved plan; run plan ' +
        'first) or destroy. apply and destroy need the user to approve them in Termos.',
      inputSchema: {
        type: 'object',
        properties: {
          server: SERVER_ARG,
          command: {
            type: 'string',
            enum: ['init', 'validate', 'fmt', 'plan', 'apply', 'destroy']
          }
        },
        required: ['command'],
        additionalProperties: false
      },
      annotations: {
        title: 'Run Terraform',
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: true
      },
      run: async (args, call) => {
        const s = findServer(str(args, 'server', false))
        const cmd = str(args, 'command')! as IacCommand
        if (!['init', 'validate', 'fmt', 'plan', 'apply', 'destroy'].includes(cmd))
          throw new ToolError(`Unknown command: ${cmd}`)
        call.host = s.label
        call.detail = cmd
        if (cmd === 'apply' || cmd === 'destroy') {
          const t = tr(S)
          await this.approve(t.askChangeTitle, fmt(t.askIac, s.label), `terraform ${cmd}`)
        }
        const { finished } = await iac.run(s, cmd)
        const r = await finished
        return `exit code: ${r.code ?? 'killed'}\n${r.output}`
      }
    }
  ]

  private exec(p: Pooled): docker.Exec {
    return (cmd, ms) => execOn(p.conn.client, cmd, ms)
  }

  private async runtime(p: Pooled, host: Host, args: Json): Promise<DockerRuntime> {
    const want = str(args, 'runtime', false)
    if (want && !isRuntime(want)) throw new ToolError('runtime must be docker or podman')
    const found = await docker.detectOn(this.exec(p))
    const rt = want ? found.find((r) => r === want) : found[0]
    if (!rt) throw new ToolError(fmt(tr(S).noDocker, host.label))
    return rt
  }
}

function summarize(profile: HardeningProfile, r: HardeningResult): string {
  const rows = profile.steps.map((s) => {
    const x = r.steps[s.id]
    return `[${x?.state ?? 'not run'}] ${s.title}${x?.output && x.state !== 'pass' ? `\n    ${x.output.split('\n').join('\n    ')}` : ''}`
  })
  const done = profile.steps.filter((s) => r.steps[s.id]?.state === 'pass').length
  return `${done}/${profile.steps.length} steps pass\n${rows.join('\n')}`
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
