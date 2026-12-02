import type { ContainerInfo, ContainerList, HostStats } from '../shared/types'
import { sessions } from './sessions/manager'

// One round trip per sample. Sections are split on "@@" markers so a missing tool
// (no df, no /proc/net/dev in a container) only blanks its own section.
const STATS_SCRIPT = [
  'echo @@load; cat /proc/loadavg',
  'echo @@cpu; head -1 /proc/stat',
  'echo @@cores; nproc 2>/dev/null || grep -c ^processor /proc/cpuinfo',
  "echo @@mem; grep -E '^(MemTotal|MemAvailable|SwapTotal|SwapFree):' /proc/meminfo",
  'echo @@uptime; cat /proc/uptime',
  'echo @@disk; df -Pk / 2>/dev/null | tail -1',
  'echo @@net; tail -n +3 /proc/net/dev'
].join('; ')

interface Prev {
  at: number
  cpuBusy: number
  cpuTotal: number
  rx: number
  tx: number
}
const prev = new Map<string, Prev>()

function sections(out: string): Record<string, string> {
  const res: Record<string, string> = {}
  for (const part of out.split('@@').slice(1)) {
    const nl = part.indexOf('\n')
    res[part.slice(0, nl).trim()] = part.slice(nl + 1).trim()
  }
  return res
}

export async function hostStats(sessionId: string): Promise<HostStats> {
  const out = await sessions.exec(sessionId, STATS_SCRIPT)
  const s = sections(out)
  if (!s.load || !/^\d/.test(s.load)) throw new Error('unsupported')

  const kb = (name: string): number =>
    Number(new RegExp(`^${name}:\\s+(\\d+)`, 'm').exec(s.mem ?? '')?.[1] ?? 0) * 1024
  const stats: HostStats = {
    load: s.load.split(/\s+/).slice(0, 3).map(Number),
    cores: Number(s.cores) || undefined,
    mem: { total: kb('MemTotal'), available: kb('MemAvailable') },
    swap: { total: kb('SwapTotal'), free: kb('SwapFree') },
    uptime: Number(s.uptime?.split(/\s+/)[0]) || 0
  }

  const d = s.disk?.split(/\s+/)
  if (d && d.length >= 6 && /^\d+$/.test(d[1]))
    stats.disk = { size: Number(d[1]) * 1024, used: Number(d[2]) * 1024, mount: d[5] }

  // cpu  user nice system idle iowait irq softirq steal ...
  const cpu = (s.cpu ?? '').split(/\s+/).slice(1).map(Number)
  const total = cpu.slice(0, 8).reduce((a, b) => a + (b || 0), 0)
  const idle = (cpu[3] || 0) + (cpu[4] || 0)
  let rx = 0
  let tx = 0
  for (const line of (s.net ?? '').split('\n')) {
    const [name, rest] = line.split(':')
    if (!rest || name.trim() === 'lo') continue
    const f = rest.trim().split(/\s+/).map(Number)
    rx += f[0] || 0
    tx += f[8] || 0
  }
  const now = Date.now()
  const p = prev.get(sessionId)
  if (p) {
    const dt = (now - p.at) / 1000
    const dTotal = total - p.cpuTotal
    if (dTotal > 0)
      stats.cpu = Math.max(0, Math.min(100, ((total - idle - p.cpuBusy) / dTotal) * 100))
    if (dt > 0) stats.net = { rx: Math.max(0, (rx - p.rx) / dt), tx: Math.max(0, (tx - p.tx) / dt) }
  }
  prev.set(sessionId, { at: now, cpuBusy: total - idle, cpuTotal: total, rx, tx })
  return stats
}

export function forgetStats(sessionId: string): void {
  prev.delete(sessionId)
}

const CONTAINERS_SCRIPT = [
  "for c in docker podman; do if command -v $c >/dev/null 2>&1; then echo @@$c; $c ps --format '{{.ID}}\\t{{.Names}}\\t{{.Image}}\\t{{.Status}}' 2>&1 | head -300; fi; done",
  'if command -v kubectl >/dev/null 2>&1; then echo @@kubectl; kubectl get pods -A --no-headers -o custom-columns=NS:.metadata.namespace,NAME:.metadata.name,STATUS:.status.phase --request-timeout=8s 2>&1 | head -500; fi'
].join('; ')

export async function listContainers(sessionId: string): Promise<ContainerList> {
  const out = await sessions.exec(sessionId, CONTAINERS_SCRIPT)
  const res: ContainerList = { items: [], errors: {} }
  for (const [runtime, body] of Object.entries(sections(out)) as [
    ContainerInfo['runtime'],
    string
  ][]) {
    const errors: string[] = []
    for (const line of body.split('\n').filter(Boolean)) {
      if (runtime === 'kubectl') {
        const f = line.trim().split(/\s+/)
        if (f.length === 3 && /^[a-z0-9.-]+$/.test(f[0]))
          res.items.push({ runtime, id: f[1], name: f[1], detail: f[0], status: f[2] })
        else errors.push(line)
      } else {
        const f = line.split('\t')
        if (f.length === 4 && /^[0-9a-f]{6,64}$/.test(f[0]))
          res.items.push({ runtime, id: f[0], name: f[1], detail: f[2], status: f[3] })
        else errors.push(line)
      }
    }
    if (errors.length) res.errors[runtime] = errors.slice(0, 3).join('\n')
  }
  return res
}
