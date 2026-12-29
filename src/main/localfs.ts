// Local file listing for the SFTP panel's local pane.
import { readdirSync, statSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import type { LocalEntry } from '../shared/types'

export function localHome(): string {
  return homedir()
}

/** Lists a local folder. Entries that cannot be stat'ed (broken links, no permission) are skipped. */
export function localList(dir: string): LocalEntry[] {
  const out: LocalEntry[] = []
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    try {
      const st = statSync(path)
      out.push({ name, path, isDir: st.isDirectory(), size: st.size, mtime: st.mtimeMs })
    } catch {
      /* skip unreadable entry */
    }
  }
  return out.sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1))
}
