import { execFile } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, relative } from 'node:path'
import { newId } from '../shared/merge'
import type { Group, Host, Protocol } from '../shared/types'
import type { ImportResult } from './sshconfig'
import { vault } from './vault'
import { readCloud, type CloudKind } from './cloudImport'

export type ImportKind = 'putty' | 'mobaxterm' | 'securecrt' | 'csv' | CloudKind

const CLOUD: CloudKind[] = ['aws', 'digitalocean', 'azure']

interface Found {
  ref: string
  label: string
  address: string
  port?: number
  username?: string
  protocol: Protocol
  tags?: string[]
}

const GROUP_LABEL: Record<ImportKind, string> = {
  putty: 'PuTTY',
  mobaxterm: 'MobaXterm',
  securecrt: 'SecureCRT',
  csv: 'CSV',
  aws: 'AWS EC2',
  digitalocean: 'DigitalOcean',
  azure: 'Azure VMs'
}

/** Where each app keeps its sessions by default (null: ask the user). */
export function defaultImportPath(kind: ImportKind): string | null {
  const appData = process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming')
  const candidates: Record<ImportKind, string[]> = {
    putty: [join(homedir(), '.putty', 'sessions')],
    mobaxterm: [
      join(appData, 'MobaXterm', 'MobaXterm.ini'),
      join(homedir(), 'Documents', 'MobaXterm', 'MobaXterm.ini')
    ],
    securecrt: [
      join(appData, 'VanDyke', 'Config', 'Sessions'),
      join(
        homedir(),
        'Library',
        'Application Support',
        'VanDyke',
        'SecureCRT',
        'Config',
        'Sessions'
      ),
      join(homedir(), '.vandyke', 'SecureCRT', 'Config', 'Sessions')
    ],
    csv: [],
    aws: [],
    digitalocean: [],
    azure: []
  }
  return candidates[kind].find((p) => existsSync(p)) ?? null
}

/** Ports equal to the protocol default are left unset, like hosts created by hand. */
function defaultPort(protocol: Protocol, port: number): number | undefined {
  if (!port) return undefined
  return port === (protocol === 'telnet' ? 23 : 22) ? undefined : port
}

// ── PuTTY ────────────────────────────────────────────────────────────────────

function puttyFields(name: string, fields: Record<string, string>): Found | null {
  let label = name
  try {
    label = decodeURIComponent(name)
  } catch {
    /* not percent-encoded after all */
  }
  if (label === 'Default Settings' || !fields.HostName) return null
  const proto = (fields.Protocol ?? 'ssh').toLowerCase()
  // Serial, raw and rlogin sessions have no Termos equivalent here.
  const protocol: Protocol | null = proto === 'ssh' ? 'ssh' : proto === 'telnet' ? 'telnet' : null
  if (!protocol) return null
  let address = fields.HostName
  let username = fields.UserName || undefined
  // PuTTY accepts user@host in the HostName field.
  const at = address.lastIndexOf('@')
  if (at > 0) {
    username ??= address.slice(0, at)
    address = address.slice(at + 1)
  }
  return {
    ref: label,
    label,
    address,
    username,
    port: defaultPort(protocol, Number(fields.PortNumber)),
    protocol
  }
}

/** Parse `reg query HKCU\Software\SimonTatham\PuTTY\Sessions /s` output. */
export function parseRegQuery(out: string): Found[] {
  const found: Found[] = []
  let name: string | null = null
  let fields: Record<string, string> = {}
  const flush = (): void => {
    const f = name ? puttyFields(name, fields) : null
    if (f) found.push(f)
  }
  for (const line of out.split(/\r?\n/)) {
    const key = /\\Sessions\\(.+)$/.exec(line)
    if (key) {
      flush()
      name = key[1]
      fields = {}
      continue
    }
    const v = /^\s+(\S+)\s+REG_(SZ|DWORD)\s+(.*)$/.exec(line)
    if (v) fields[v[1]] = v[2] === 'DWORD' ? String(parseInt(v[3], 16)) : v[3].trim()
  }
  flush()
  return found
}

function readPuttyRegistry(): Promise<Found[]> {
  return new Promise((resolve, reject) =>
    execFile(
      'reg',
      ['query', 'HKCU\\Software\\SimonTatham\\PuTTY\\Sessions', '/s'],
      { windowsHide: true, maxBuffer: 8_000_000 },
      (err, out) =>
        err
          ? reject(new Error('PuTTY sessions not found in the registry'))
          : resolve(parseRegQuery(String(out)))
    )
  )
}

function readPuttyDir(dir: string): Found[] {
  const found: Found[] = []
  for (const name of readdirSync(dir)) {
    const fields: Record<string, string> = {}
    for (const line of readFileSync(join(dir, name), 'utf8').split(/\r?\n/)) {
      const i = line.indexOf('=')
      if (i > 0) fields[line.slice(0, i)] = line.slice(i + 1)
    }
    const f = puttyFields(name, fields)
    if (f) found.push(f)
  }
  return found
}

// ── MobaXterm ────────────────────────────────────────────────────────────────

/** Bookmarks look like: name=#109#0%host%22%user%%-1%-1%... (type 0 = SSH, 1 = Telnet). */
function readMobaXterm(file: string): Found[] {
  const found: Found[] = []
  let folder = ''
  let inBookmarks = false
  for (const raw of readFileSync(file, 'latin1').split(/\r?\n/)) {
    const line = raw.trim()
    const section = /^\[(.+)\]$/.exec(line)
    if (section) {
      inBookmarks = /^Bookmarks(_\d+)?$/i.test(section[1])
      folder = ''
      continue
    }
    if (!inBookmarks) continue
    const i = line.indexOf('=')
    if (i <= 0) continue
    const key = line.slice(0, i)
    const value = line.slice(i + 1)
    if (key === 'SubRep') {
      folder = value.replace(/\\/g, '/')
      continue
    }
    const m = /^#\d+#(\d+)%([^%]*)%(\d*)%([^%]*)/.exec(value)
    if (!m || !m[2]) continue
    const protocol: Protocol | null = m[1] === '0' ? 'ssh' : m[1] === '1' ? 'telnet' : null
    if (!protocol) continue
    const port = Number(m[3])
    found.push({
      ref: folder ? `${folder}/${key}` : key,
      label: key,
      address: m[2],
      port: port && port !== (protocol === 'ssh' ? 22 : 23) ? port : undefined,
      username: m[4] || undefined,
      protocol,
      tags: folder ? [folder.split('/').pop()!] : undefined
    })
  }
  return found
}

// ── SecureCRT ────────────────────────────────────────────────────────────────

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p, out)
    else if (name.endsWith('.ini') && !name.startsWith('__') && name !== 'Default.ini') out.push(p)
  }
  return out
}

function readSecureCrt(dir: string): Found[] {
  const found: Found[] = []
  for (const file of walk(dir)) {
    const text = readFileSync(file, 'utf8')
    const get = (re: RegExp): string | undefined => re.exec(text)?.[1]?.trim()
    const address = get(/^S:"Hostname"=(.*)$/m)
    if (!address) continue
    const protoName = (get(/^S:"Protocol Name"=(.*)$/m) ?? 'SSH2').toLowerCase()
    const protocol: Protocol | null = protoName.startsWith('ssh')
      ? 'ssh'
      : protoName === 'telnet'
        ? 'telnet'
        : null
    if (!protocol) continue
    const portHex = get(
      protocol === 'ssh' ? /^D:"\[SSH2\] Port"=([0-9a-f]+)$/im : /^D:"Port"=([0-9a-f]+)$/im
    )
    const port = portHex ? parseInt(portHex, 16) : 0
    const rel = relative(dir, file)
      .replace(/\\/g, '/')
      .replace(/\.ini$/, '')
    const parts = rel.split('/')
    found.push({
      ref: rel,
      label: parts.at(-1)!,
      address,
      port: port && port !== (protocol === 'ssh' ? 22 : 23) ? port : undefined,
      username: get(/^S:"Username"=(.*)$/m) || undefined,
      protocol,
      tags: parts.length > 1 ? [parts.at(-2)!] : undefined
    })
  }
  return found
}

// ── CSV ──────────────────────────────────────────────────────────────────────

function parseCsvLine(line: string): string[] {
  const out: string[] = []
  let cur = ''
  let quoted = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"'
        i++
      } else if (ch === '"') quoted = false
      else cur += ch
    } else if (ch === '"') quoted = true
    else if (ch === ',' || ch === ';') {
      out.push(cur)
      cur = ''
    } else cur += ch
  }
  out.push(cur)
  return out.map((s) => s.trim())
}

/** Header row names the columns: label, address|host|hostname|ip, port, username|user, protocol, tags. */
function readCsv(file: string): Found[] {
  const lines = readFileSync(file, 'utf8')
    // \s also matches the byte-order mark Excel puts in front of UTF-8 CSV files.
    .replace(/^\s+/, '')
    .split(/\r?\n/)
    .filter((l) => l.trim())
  if (!lines.length) return []
  const head = parseCsvLine(lines[0]).map((h) => h.toLowerCase())
  const col = (...names: string[]): number => head.findIndex((h) => names.includes(h))
  const cLabel = col('label', 'name', 'alias')
  const cAddr = col('address', 'host', 'hostname', 'ip')
  const cPort = col('port')
  const cUser = col('username', 'user', 'login')
  const cProto = col('protocol', 'type')
  const cTags = col('tags', 'tag', 'group')
  if (cAddr < 0) throw new Error('CSV needs an address/host/hostname column')
  const found: Found[] = []
  for (const line of lines.slice(1)) {
    const f = parseCsvLine(line)
    const address = f[cAddr]
    if (!address) continue
    const proto = (f[cProto] ?? 'ssh').toLowerCase()
    const protocol: Protocol = proto === 'telnet' ? 'telnet' : proto === 'mosh' ? 'mosh' : 'ssh'
    const label = (cLabel >= 0 && f[cLabel]) || address
    found.push({
      ref: `${label}|${address}`,
      label,
      address,
      port: defaultPort(protocol, Number(f[cPort])),
      username: (cUser >= 0 && f[cUser]) || undefined,
      protocol,
      tags:
        cTags >= 0 && f[cTags]
          ? f[cTags]
              .split(/[|/]/)
              .map((t) => t.trim())
              .filter(Boolean)
          : undefined
    })
  }
  return found
}

// ── Common ───────────────────────────────────────────────────────────────────

export async function importHosts(kind: ImportKind, path: string | null): Promise<ImportResult> {
  let found: Found[]
  if (kind === 'putty')
    found = path
      ? readPuttyDir(path)
      : process.platform === 'win32'
        ? await readPuttyRegistry()
        : []
  else if (CLOUD.includes(kind as CloudKind)) found = await readCloud(kind as CloudKind)
  else if (!path) throw new Error('no file chosen')
  else if (kind === 'mobaxterm') found = readMobaXterm(path)
  else if (kind === 'securecrt') found = readSecureCrt(path)
  else found = readCsv(path)

  const result: ImportResult = { added: 0, updated: 0, keys: 0, skipped: [] }
  if (!found.length) return result

  let group = vault.list<Group>('groups').find((g) => g.label === GROUP_LABEL[kind])
  group ??= vault.upsert<Group>('groups', {
    id: newId(),
    updatedAt: Date.now(),
    label: GROUP_LABEL[kind],
    config: {}
  })

  const existing = vault.list<Host>('hosts')
  for (const f of found) {
    const prev = existing.find((h) => h.source?.kind === kind && h.source.ref === f.ref)
    // A host typed in by hand with the same target is left alone.
    const twin =
      !prev &&
      existing.find(
        (h) =>
          h.address === f.address &&
          (h.config.port ?? undefined) === f.port &&
          (h.config.username ?? undefined) === f.username
      )
    if (twin) {
      result.skipped.push(`${f.label}: ${twin.label}`)
      continue
    }
    vault.upsert<Host>('hosts', {
      id: prev?.id ?? newId(),
      updatedAt: Date.now(),
      label: f.label,
      address: f.address,
      protocol: f.protocol,
      groupId: prev?.groupId ?? group.id,
      tags: [...new Set([...(prev?.tags ?? []), ...(f.tags ?? [])])],
      source: { kind, ref: f.ref },
      config: { ...(prev?.config ?? {}), port: f.port, username: f.username }
    })
    if (prev) result.updated++
    else result.added++
  }
  return result
}
