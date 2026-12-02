import { execFile } from 'node:child_process'
import { connect, type Socket } from 'node:net'
import type { Client, X11Options } from 'ssh2'

/** Where the local X server listens, from $DISPLAY (or VcXsrv/X410 defaults on Windows). */
function displayTarget(): { path?: string; host?: string; port?: number; display: string } {
  const display = process.env.DISPLAY || (process.platform === 'win32' ? 'localhost:0.0' : ':0')
  // macOS XQuartz: DISPLAY is the socket path itself, e.g. /private/tmp/com.apple.launchd.x/org.xquartz:0
  if (display.startsWith('/')) return { path: display, display }
  const m = /^([^:]*):(\d+)(?:\.\d+)?$/.exec(display)
  const n = Number(m?.[2] ?? 0)
  const host = m?.[1] ?? ''
  if (!host || host === 'unix')
    return process.platform === 'win32'
      ? { host: '127.0.0.1', port: 6000 + n, display }
      : { path: `/tmp/.X11-unix/X${n}`, display }
  return { host, port: 6000 + n, display }
}

/** The real MIT cookie for $DISPLAY, so the X server accepts the forwarded connections. */
function localCookie(display: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile('xauth', ['list', display], { timeout: 3000 }, (err, out) => {
      if (err) return resolve(undefined)
      const m = /MIT-MAGIC-COOKIE-1\s+([0-9a-f]{32})/i.exec(String(out))
      resolve(m?.[1])
    })
  })
}

/**
 * Options for client.shell(..., { x11 }) plus the listener that bridges each X11
 * channel the server opens to the local display. ssh2 cannot rewrite a fake cookie
 * the way OpenSSH does, so the real one is sent when xauth has it (like
 * ForwardX11Trusted); without xauth a random cookie is used, which works with X
 * servers that run without access control (VcXsrv -ac, X410).
 */
export async function setupX11(client: Client): Promise<X11Options> {
  const target = displayTarget()
  const cookie = await localCookie(target.display)
  client.on('x11', (_info, accept, reject) => {
    const sock: Socket = target.path ? connect(target.path) : connect(target.port!, target.host!)
    let accepted = false
    sock.once('connect', () => {
      accepted = true
      const ch = accept()
      sock.pipe(ch).pipe(sock)
      const end = (): void => {
        sock.destroy()
        ch.close()
      }
      sock.on('error', end)
      ch.on('error', end)
    })
    sock.once('error', () => {
      if (!accepted) reject()
    })
  })
  return cookie ? { protocol: 'MIT-MAGIC-COOKIE-1', cookie } : { single: false }
}
