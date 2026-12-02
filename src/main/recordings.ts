import {
  closeSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  statSync,
  unlinkSync
} from 'node:fs'
import { basename, join } from 'node:path'
import type { RecordingInfo } from '../shared/types'
import { recordingsDir } from './sessions/manager'

/** Only bare *.cast names inside the recordings folder are ever touched. */
function pathOf(file: string): string {
  const name = basename(file)
  if (name !== file || !/^[\w.-]+\.cast$/.test(name)) throw new Error('invalid recording name')
  return join(recordingsDir(), name)
}

function header(path: string): { title?: string; timestamp?: number } {
  const fd = openSync(path, 'r')
  try {
    const buf = Buffer.alloc(4096)
    const n = readSync(fd, buf, 0, buf.length, 0)
    const line = buf.subarray(0, n).toString('utf8').split('\n')[0]
    return JSON.parse(line)
  } catch {
    return {}
  } finally {
    closeSync(fd)
  }
}

export function listRecordings(): RecordingInfo[] {
  const dir = recordingsDir()
  return readdirSync(dir)
    .filter((f) => f.endsWith('.cast'))
    .map((file) => {
      const path = join(dir, file)
      const st = statSync(path)
      const h = header(path)
      return {
        file,
        title: h.title ?? file,
        startedAt: h.timestamp ? h.timestamp * 1000 : st.mtimeMs,
        bytes: st.size
      }
    })
    .sort((a, b) => b.startedAt - a.startedAt)
}

export function readRecording(file: string): string {
  return readFileSync(pathOf(file), 'utf8')
}

export function deleteRecording(file: string): void {
  unlinkSync(pathOf(file))
}

export function recordingPath(file: string): string {
  return pathOf(file)
}
