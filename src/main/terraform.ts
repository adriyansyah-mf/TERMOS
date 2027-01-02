import { app } from 'electron'
import { EventEmitter } from 'node:events'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  IAC_MAX_BYTES,
  PROVIDER_FILE,
  iacEnv,
  isIacFile,
  isServerId,
  type IacCommand,
  type IacOutput,
  type IacTool
} from '../shared/iac'
import type { ProxmoxServer } from '../shared/types'
import { tr } from './i18n'

const S = {
  id: {
    badName: 'Nama file tidak valid (hanya .tf atau .tfvars, tanpa folder)',
    tooBig: 'File terlalu besar',
    noTool: 'Terraform atau OpenTofu belum terpasang',
    busy: 'Masih ada perintah yang berjalan untuk server ini',
    needPlan: 'Jalankan plan dulu; apply memakai hasil plan terakhir',
    badServer: 'ID server tidak valid'
  },
  en: {
    badName: 'Invalid file name (only .tf or .tfvars, no folders)',
    tooBig: 'File is too large',
    noTool: 'Terraform or OpenTofu is not installed',
    busy: 'A command is already running for this server',
    needPlan: 'Run plan first; apply uses the last saved plan',
    badServer: 'Invalid server id'
  }
}

const PLAN_FILE = 'tfplan'

const ARGS: Record<IacCommand, string[]> = {
  init: ['init', '-input=false', '-no-color'],
  validate: ['validate', '-no-color'],
  fmt: ['fmt', '-no-color'],
  plan: ['plan', '-input=false', '-no-color', `-out=${PLAN_FILE}`],
  apply: ['apply', '-input=false', '-no-color', PLAN_FILE],
  destroy: ['destroy', '-input=false', '-no-color', '-auto-approve']
}

const running = new Map<string, ChildProcess>()
let tool: Promise<IacTool> | null = null

function probe(bin: 'terraform' | 'tofu'): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(bin, ['version'], { timeout: 10000, windowsHide: true }, (err, stdout) =>
      resolve(err ? null : (stdout.split(/\r?\n/)[0] ?? '').trim())
    )
  })
}

/** Finds `terraform`, else `tofu`, on PATH. The answer is cached until `refresh`. */
export function detect(refresh = false): Promise<IacTool> {
  if (!tool || refresh)
    tool = (async () => {
      for (const bin of ['terraform', 'tofu'] as const) {
        const v = await probe(bin)
        if (v) return { bin, version: v }
      }
      return { bin: null, version: '' }
    })()
  return tool
}

export function workspace(serverId: string): string {
  if (!isServerId(serverId)) throw new Error(tr(S).badServer)
  const dir = join(app.getPath('userData'), 'iac', serverId)
  mkdirSync(dir, { recursive: true })
  return dir
}

function fileIn(serverId: string, name: string): string {
  if (!isIacFile(name)) throw new Error(tr(S).badName)
  return join(workspace(serverId), name)
}

export function listFiles(serverId: string): string[] {
  const dir = workspace(serverId)
  let files = readdirSync(dir).filter(isIacFile)
  if (!files.length) {
    writeFileSync(join(dir, 'main.tf'), PROVIDER_FILE)
    files = ['main.tf']
  }
  return files.sort((a, b) => (a === 'main.tf' ? -1 : b === 'main.tf' ? 1 : a.localeCompare(b)))
}

export function readFile(serverId: string, name: string): string {
  return readFileSync(fileIn(serverId, name), 'utf-8')
}

export function writeFile(serverId: string, name: string, content: string): void {
  const p = fileIn(serverId, name)
  if (Buffer.byteLength(content) > IAC_MAX_BYTES) throw new Error(tr(S).tooBig)
  writeFileSync(p, content)
  // A saved plan describes the old code; applying it after an edit would be misleading.
  rmSync(join(workspace(serverId), PLAN_FILE), { force: true })
}

export function deleteFile(serverId: string, name: string): void {
  rmSync(fileIn(serverId, name), { force: true })
  rmSync(join(workspace(serverId), PLAN_FILE), { force: true })
}

export function isRunning(serverId: string): boolean {
  return running.has(serverId)
}

export function hasPlan(serverId: string): boolean {
  return existsSync(join(workspace(serverId), PLAN_FILE))
}

/** Every run's output, whoever started it (the IaC panel or the MCP server). */
export const iacEvents = new EventEmitter()
const emit = (o: IacOutput): boolean => iacEvents.emit('output', o)

export interface IacRunResult {
  code: number | null
  /** Last 100 KB of combined stdout and stderr. */
  output: string
}

/** Starts a command. Resolves once it is running; `finished` resolves when it exits. */
export async function run(
  server: ProxmoxServer,
  cmd: IacCommand
): Promise<{ finished: Promise<IacRunResult> }> {
  const text = tr(S)
  const t = await detect()
  if (!t.bin) throw new Error(text.noTool)
  if (running.has(server.id)) throw new Error(text.busy)
  const cwd = workspace(server.id)
  listFiles(server.id)
  if (cmd === 'apply' && !existsSync(join(cwd, PLAN_FILE))) throw new Error(text.needPlan)

  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const k of Object.keys(env)) if (k.startsWith('PROXMOX_VE_')) delete env[k]
  Object.assign(env, iacEnv(server), { TF_IN_AUTOMATION: '1', TF_INPUT: '0' })

  const child = spawn(t.bin, ARGS[cmd], { cwd, env, windowsHide: true })
  running.set(server.id, child)
  let output = ''
  const send = (text: string): void => {
    output = (output + text).slice(-100_000)
    emit({ serverId: server.id, cmd, chunk: text })
  }
  child.stdout.on('data', (c: Buffer) => send(c.toString('utf-8')))
  child.stderr.on('data', (c: Buffer) => send(c.toString('utf-8')))
  child.on('error', (err) => send(`${err.message}\n`))
  const finished = new Promise<IacRunResult>((resolve) =>
    child.on('close', (code) => {
      running.delete(server.id)
      if (cmd === 'apply' || cmd === 'destroy') rmSync(join(cwd, PLAN_FILE), { force: true })
      emit({ serverId: server.id, cmd, done: true, code })
      resolve({ code, output })
    })
  )
  return { finished }
}

export function cancel(serverId: string): void {
  running.get(serverId)?.kill()
}

export function cancelAll(): void {
  for (const c of running.values()) c.kill()
}
