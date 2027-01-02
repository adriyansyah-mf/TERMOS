import {
  actionCmd,
  detectCmd,
  imagesCmd,
  inspectCmd,
  listCmd,
  logsCmd,
  parseDetect,
  parseImages,
  parseList,
  pullCmd,
  rmiCmd,
  runCmd,
  splitRc,
  type ContainerAction,
  type DockerContainer,
  type DockerImage,
  type DockerRunSpec,
  type DockerRuntime
} from '../shared/docker'
import { sessions } from './sessions/manager'

/**
 * Where a command runs: a terminal session id, or any exec function (the MCP server
 * passes one for its own pooled SSH connection).
 */
export type Exec = (cmd: string, timeoutMs?: number) => Promise<string>
export type Target = string | Exec

const ex = (t: Target): Exec => (typeof t === 'string' ? (cmd, ms) => sessions.exec(t, cmd, ms) : t)

/** Runtimes found per session; the answer does not change while a session lives. */
const detected = new Map<string, Promise<DockerRuntime[]>>()

export function detectRuntimes(sessionId: string): Promise<DockerRuntime[]> {
  let p = detected.get(sessionId)
  if (!p) {
    p = sessions
      .exec(sessionId, detectCmd())
      .then(parseDetect)
      .catch(() => [])
    detected.set(sessionId, p)
    // A failed probe (session still connecting) is retried next time.
    void p.then((r) => {
      if (!r.length) detected.delete(sessionId)
    })
  }
  return p
}

export const detectOn = async (exec: Exec): Promise<DockerRuntime[]> =>
  parseDetect(await exec(detectCmd()))

export function forgetDocker(sessionId: string): void {
  detected.delete(sessionId)
}

/** Runs a command built in shared/docker.ts; a non-zero exit becomes an error with the output. */
async function run(target: Target, cmd: string, timeoutMs?: number): Promise<string> {
  const { out, code } = splitRc(await ex(target)(cmd, timeoutMs))
  if (code !== 0) throw new Error(out.trim().split('\n').slice(-6).join('\n') || `exit ${code}`)
  return out
}

export async function containers(
  sessionId: Target,
  rt: DockerRuntime
): Promise<{ items: DockerContainer[]; error?: string }> {
  return parseList(await ex(sessionId)(listCmd(rt), 30_000))
}

export async function images(
  sessionId: Target,
  rt: DockerRuntime
): Promise<{ items: DockerImage[]; error?: string }> {
  return parseImages(await ex(sessionId)(imagesCmd(rt)))
}

export async function action(
  sessionId: Target,
  rt: DockerRuntime,
  act: ContainerAction,
  ref: string
): Promise<void> {
  await run(sessionId, actionCmd(rt, act, ref), 60_000)
}

export const logs = (
  sessionId: Target,
  rt: DockerRuntime,
  ref: string,
  tail: number
): Promise<string> => run(sessionId, logsCmd(rt, ref, tail), 20_000)

export async function inspect(sessionId: Target, rt: DockerRuntime, ref: string): Promise<string> {
  const out = await run(sessionId, inspectCmd(rt, ref))
  try {
    return JSON.stringify(JSON.parse(out), null, 2)
  } catch {
    return out
  }
}

export async function removeImage(
  sessionId: Target,
  rt: DockerRuntime,
  ref: string
): Promise<void> {
  await run(sessionId, rmiCmd(rt, ref), 60_000)
}

export const pull = (sessionId: Target, rt: DockerRuntime, ref: string): Promise<string> =>
  run(sessionId, pullCmd(rt, ref), 15 * 60_000)

/** Returns the new container id. */
export async function runContainer(
  sessionId: Target,
  rt: DockerRuntime,
  spec: DockerRunSpec
): Promise<string> {
  const out = await run(sessionId, runCmd(rt, spec), 15 * 60_000)
  return out.trim().split('\n').pop() ?? ''
}
