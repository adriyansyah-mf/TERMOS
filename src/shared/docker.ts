/**
 * Docker / Podman management over a session's exec channel. Everything that reaches the
 * remote shell is built here from validated, single-quoted parts, so the parsing and the
 * quoting can be tested without a host.
 */

export type DockerRuntime = 'docker' | 'podman'
export type ContainerAction = 'start' | 'stop' | 'restart' | 'pause' | 'unpause' | 'kill' | 'rm'

export interface DockerContainer {
  id: string
  name: string
  image: string
  status: string
  /** running, exited, paused, created, restarting, dead ... */
  state: string
  ports: string
  age: string
  cpu?: string
  mem?: string
  memPct?: string
}

export interface DockerImage {
  id: string
  repo: string
  tag: string
  size: string
  age: string
}

export interface DockerRunSpec {
  image: string
  name?: string
  /** "8080:80", "127.0.0.1:5432:5432", "53:53/udp" */
  ports: string[]
  /** "KEY=value" */
  env: string[]
  /** "/host/path:/container/path[:ro]" or "volume:/path" */
  volumes: string[]
  restart?: 'no' | 'always' | 'unless-stopped' | 'on-failure'
  /** Extra command after the image, split on whitespace. */
  command?: string
}

export const RUNTIMES: DockerRuntime[] = ['docker', 'podman']
export const ACTIONS: ContainerAction[] = [
  'start',
  'stop',
  'restart',
  'pause',
  'unpause',
  'kill',
  'rm'
]

const ID = /^[0-9a-f]{12,64}$/
const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/
const IMAGE = /^[A-Za-z0-9][A-Za-z0-9._\-/:@]{0,254}$/
const PORT =
  /^(\d{1,3}(\.\d{1,3}){3}:)?(\d{1,5}(-\d{1,5})?:)?\d{1,5}(-\d{1,5})?(\/(tcp|udp|sctp))?$/
const ENV = /^[A-Za-z_][A-Za-z0-9_]*=[^\n\0]*$/
const VOLUME = /^[^\n\0:]+:\/[^\n\0:]*(:(ro|rw|z|Z|ro,z|ro,Z))?$/

export const isRuntime = (r: string): r is DockerRuntime => r === 'docker' || r === 'podman'
export const isContainerRef = (ref: string): boolean => ID.test(ref) || NAME.test(ref)
export const isImageRef = (ref: string): boolean => IMAGE.test(ref) && !ref.includes('..')

/** POSIX single-quote; safe for any string without NUL. */
export const sq = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`

/** The exit status is printed after the output so failures can be told from text. */
export const RC = '@@termos-rc='
const withRc = (cmd: string): string => `${cmd} 2>&1; echo "${RC}$?"`

export function splitRc(out: string): { out: string; code: number } {
  const i = out.lastIndexOf(RC)
  if (i < 0) return { out, code: -1 }
  return { out: out.slice(0, i).replace(/\n$/, ''), code: Number(out.slice(i + RC.length).trim()) }
}

function need(ok: boolean, what: string): void {
  if (!ok) throw new Error(`Invalid ${what}`)
}

export const detectCmd = (): string =>
  'for c in docker podman; do command -v $c >/dev/null 2>&1 && echo "@@rt=$c"; done; true'

export function parseDetect(out: string): DockerRuntime[] {
  return [...out.matchAll(/@@rt=(docker|podman)/g)].map((m) => m[1] as DockerRuntime)
}

const T = '\\t'

export function listCmd(rt: DockerRuntime): string {
  need(isRuntime(rt), 'runtime')
  const ps = `${rt} ps -a --format '{{.ID}}${T}{{.Names}}${T}{{.Image}}${T}{{.Status}}${T}{{.State}}${T}{{.Ports}}${T}{{.RunningFor}}'`
  const stats = `${rt} stats --no-stream --format '{{.ID}}${T}{{.CPUPerc}}${T}{{.MemUsage}}${T}{{.MemPerc}}'`
  return `echo @@ps; ${withRc(ps)}; echo @@stats; ${stats} 2>/dev/null; true`
}

export function parseList(out: string): { items: DockerContainer[]; error?: string } {
  const psPart = out.split('@@stats')[0].replace(/^[\s\S]*?@@ps\n?/, '')
  const statsPart = out.split('@@stats')[1] ?? ''
  const { out: body, code } = splitRc(psPart)
  const items: DockerContainer[] = []
  const junk: string[] = []
  for (const line of body.split('\n').filter((l) => l.trim())) {
    const f = line.split('\t')
    if (f.length >= 7 && ID.test(f[0]))
      items.push({
        id: f[0],
        name: f[1],
        image: f[2],
        status: f[3],
        state: f[4].toLowerCase(),
        ports: f[5],
        age: f[6]
      })
    else junk.push(line)
  }
  for (const line of statsPart.split('\n')) {
    const f = line.trim().split('\t')
    if (f.length < 4) continue
    const c = items.find((x) => x.id.startsWith(f[0]) || f[0].startsWith(x.id))
    if (c) Object.assign(c, { cpu: f[1], mem: f[2], memPct: f[3] })
  }
  return code === 0 ? { items } : { items, error: junk.join('\n').trim() || `exit ${code}` }
}

export function actionCmd(rt: DockerRuntime, action: ContainerAction, ref: string): string {
  need(isRuntime(rt), 'runtime')
  need(ACTIONS.includes(action), 'action')
  need(isContainerRef(ref), 'container')
  return withRc(action === 'rm' ? `${rt} rm -f ${sq(ref)}` : `${rt} ${action} ${sq(ref)}`)
}

export function logsCmd(rt: DockerRuntime, ref: string, tail: number): string {
  need(isRuntime(rt), 'runtime')
  need(isContainerRef(ref), 'container')
  const n = Math.max(10, Math.min(5000, Math.floor(tail) || 200))
  return withRc(`${rt} logs --timestamps --tail ${n} ${sq(ref)}`)
}

export function inspectCmd(rt: DockerRuntime, ref: string): string {
  need(isRuntime(rt), 'runtime')
  need(isContainerRef(ref) || isImageRef(ref), 'reference')
  return withRc(`${rt} inspect ${sq(ref)}`)
}

export function imagesCmd(rt: DockerRuntime): string {
  need(isRuntime(rt), 'runtime')
  return withRc(
    `${rt} images --format '{{.ID}}${T}{{.Repository}}${T}{{.Tag}}${T}{{.Size}}${T}{{.CreatedSince}}'`
  )
}

export function parseImages(out: string): { items: DockerImage[]; error?: string } {
  const { out: body, code } = splitRc(out)
  const items: DockerImage[] = []
  const junk: string[] = []
  for (const line of body.split('\n').filter((l) => l.trim())) {
    const f = line.split('\t')
    const id = (f[0] ?? '').replace(/^sha256:/, '')
    if (f.length >= 5 && ID.test(id))
      items.push({ id, repo: f[1], tag: f[2], size: f[3], age: f[4] })
    else junk.push(line)
  }
  return code === 0 ? { items } : { items, error: junk.join('\n').trim() || `exit ${code}` }
}

export function rmiCmd(rt: DockerRuntime, ref: string): string {
  need(isRuntime(rt), 'runtime')
  need(isImageRef(ref), 'image')
  return withRc(`${rt} rmi ${sq(ref)}`)
}

export function pullCmd(rt: DockerRuntime, ref: string): string {
  need(isRuntime(rt), 'runtime')
  need(isImageRef(ref), 'image')
  return withRc(`${rt} pull ${sq(ref)}`)
}

export function runCmd(rt: DockerRuntime, spec: DockerRunSpec): string {
  need(isRuntime(rt), 'runtime')
  need(isImageRef(spec.image), 'image')
  const args = [rt, 'run', '-d']
  if (spec.name) {
    need(NAME.test(spec.name), 'container name')
    args.push('--name', sq(spec.name))
  }
  if (spec.restart && spec.restart !== 'no') {
    need(['always', 'unless-stopped', 'on-failure'].includes(spec.restart), 'restart policy')
    args.push('--restart', spec.restart)
  }
  for (const p of spec.ports) {
    need(PORT.test(p), `port "${p}"`)
    args.push('-p', sq(p))
  }
  for (const e of spec.env) {
    need(ENV.test(e), `variable "${e.split('=')[0]}"`)
    args.push('-e', sq(e))
  }
  for (const v of spec.volumes) {
    need(VOLUME.test(v), `volume "${v}"`)
    args.push('-v', sq(v))
  }
  args.push(sq(spec.image))
  for (const part of (spec.command ?? '').trim().split(/\s+/).filter(Boolean)) args.push(sq(part))
  return withRc(args.join(' '))
}
