import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon } from '@xterm/addon-search'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { WebglAddon } from '@xterm/addon-webgl'
import { Terminal } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import { TrzszFilter } from 'trzsz'
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { resolveConfig } from '../../../shared/merge'
import type { Host } from '../../../shared/types'
import { api, bridge } from '../api'
import { fmt, useT } from '../i18n'
import { confirmDialog } from '../lib'
import { subscribeOutput, terminals, useStore, type Pane, type TerminalHandle } from '../store'
import { themeFor } from '../themes'
import { dangerousCommand } from '../danger'

export type { TerminalHandle }

const S = {
  id: {
    reconnect: 'Sambung ulang',
    closePane: 'Tutup panel',
    closePaneLabel: 'Tutup panel %s',
    connFailed: 'Koneksi gagal',
    sessionEnded: 'Sesi berakhir',
    close: 'Tutup',
    recording: 'Merekam',
    dragHint: 'Seret untuk memindah panel',
    dropUpload: 'Lepas untuk mengunggah lewat trzsz (butuh trz di server)',
    dangerTitle: 'Perintah berbahaya di %s',
    dangerBody: '“%s” cocok dengan pola %s. Tetap jalankan?',
    run: 'Jalankan'
  },
  en: {
    reconnect: 'Reconnect',
    closePane: 'Close pane',
    closePaneLabel: 'Close pane %s',
    connFailed: 'Connection failed',
    sessionEnded: 'Session ended',
    close: 'Close',
    recording: 'Recording',
    dragHint: 'Drag to move the pane',
    dropUpload: 'Drop to upload with trzsz (needs trz on the server)',
    dangerTitle: 'Dangerous command on %s',
    dangerBody: '“%s” matches the pattern %s. Run it anyway?',
    run: 'Run'
  }
}

const PANE_MIME = 'application/x-termos-pane'

/** trzsz frames are ASCII (base64) unless binary mode is used; map bytes 1:1 to chars. */
function bytesToString(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000)
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return s
}

/** Text of the line the cursor is on, joined across soft wraps. */
function currentLine(term: Terminal): string {
  const buf = term.buffer.active
  let y = buf.cursorY + buf.viewportY
  const parts: string[] = []
  let line = buf.getLine(y)
  while (line) {
    parts.unshift(line.translateToString(true))
    if (!line.isWrapped || y === 0) break
    line = buf.getLine(--y)
  }
  return parts.join('')
}

export const TerminalPane = forwardRef<
  TerminalHandle,
  {
    pane: Pane
    index: number
    focused: boolean
    onFocus(): void
    onClose(): void
    onReconnect(): void
    onMove(from: number, to: number): void
  }
>(function TerminalPane({ pane, index, focused, onFocus, onClose, onReconnect, onMove }, ref) {
  const t = useT(S)
  const hostRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<Terminal | null>(null)
  const searchRef = useRef<SearchAddon | null>(null)
  const trzszRef = useRef<TrzszFilter | null>(null)
  const [dropping, setDropping] = useState<'pane' | 'files' | null>(null)
  const settings = useStore((s) => s.data?.settings)
  const groups = useStore((s) => s.data?.groups)
  const host = useStore((s) => s.data?.hosts.find((h) => h.id === pane.hostId)) as Host | undefined
  const themeName = host?.config.theme || settings?.theme
  const fontSize = host?.config.fontSize || settings?.fontSize || 14

  // Read inside the xterm callbacks, which are created once per session.
  const guardRef = useRef<{ on: boolean; label: string }>({ on: false, label: '' })
  guardRef.current = {
    on:
      !!host &&
      (!!resolveConfig(host, groups ?? []).confirmDangerous ||
        host.tags.some((tag) => /^prod(uction)?$/i.test(tag))),
    label: host?.label ?? pane.label
  }
  const tRef = useRef(t)
  tRef.current = t

  const handle: TerminalHandle = {
    paste: (text) => termRef.current?.paste(text),
    focus: () => termRef.current?.focus(),
    search: (term, back) =>
      back ? searchRef.current?.findPrevious(term) : searchRef.current?.findNext(term),
    clear: () => termRef.current?.clear()
  }
  useImperativeHandle(ref, () => handle)

  // One xterm instance per session.
  useEffect(() => {
    const el = hostRef.current!
    const term = new Terminal({
      fontFamily: settings?.fontFamily,
      fontSize,
      cursorBlink: settings?.cursorBlink ?? true,
      scrollback: settings?.scrollback ?? 10000,
      theme: themeFor(themeName),
      allowProposedApi: true,
      macOptionIsMeta: true,
      rightClickSelectsWord: false
    })
    const fit = new FitAddon()
    const search = new SearchAddon()
    term.loadAddon(fit)
    term.loadAddon(search)
    term.loadAddon(new WebLinksAddon((_e, uri) => void api.openExternal(uri)))
    term.open(el)
    try {
      const webgl = new WebglAddon()
      webgl.onContextLoss(() => webgl.dispose())
      term.loadAddon(webgl)
    } catch {
      /* fall back to the DOM renderer */
    }
    termRef.current = term
    searchRef.current = search
    const sessionId = pane.sessionId
    terminals.set(sessionId, handle)

    // trzsz: `trz` / `tsz` on the server (or dropping files on the pane) transfers files
    // inside the terminal stream. Everything else passes straight through.
    const trzsz = new TrzszFilter({
      writeToTerminal: (out) => {
        if (typeof out === 'string') term.write(out)
        else if (out instanceof Uint8Array) term.write(out)
        else if (out instanceof ArrayBuffer) term.write(new Uint8Array(out))
      },
      sendToServer: (input) =>
        bridge.write(sessionId, typeof input === 'string' ? input : bytesToString(input)),
      terminalColumns: term.cols,
      isWindowsShell: false
    })
    trzszRef.current = trzsz

    // Destructive commands on guarded hosts wait for a confirmation before Enter goes out.
    // The screen line can lag behind the keyboard (the server has not echoed the last
    // keys yet), so what was typed since the last Enter is checked as well. History
    // recall (arrow keys) only shows up on screen, hence both.
    let asking = false
    let typed = ''
    const track = (data: string): void => {
      // eslint-disable-next-line no-control-regex
      for (const ch of data.replace(/\x1b(?:\[[0-9;?]*[ -/]*[@-~]|O.|.)/g, '')) {
        if (ch === '\r' || ch === '\n' || ch === '\x03' || ch === '\x15') typed = ''
        else if (ch === '\x7f' || ch === '\b') typed = typed.slice(0, -1)
        else if (ch >= ' ') typed += ch
      }
    }
    const send = (data: string): void => {
      const g = guardRef.current
      if (!g.on || asking || !/[\r\n]/.test(data)) {
        if (g.on) track(data)
        return trzsz.processTerminalInput(data)
      }
      const hit = dangerousCommand(currentLine(term) + data) ?? dangerousCommand(typed + data)
      if (!hit) {
        track(data)
        return trzsz.processTerminalInput(data)
      }
      asking = true
      const tt = tRef.current
      void confirmDialog(
        fmt(tt.dangerTitle, g.label),
        fmt(tt.dangerBody, hit.text.slice(0, 160), hit.rule),
        { danger: true, okLabel: tt.run }
      ).then((ok) => {
        asking = false
        if (ok) {
          track(data)
          trzsz.processTerminalInput(data)
        }
        term.focus()
      })
    }

    // Copy/paste shortcuts:
    // - Ctrl+Shift+C / Ctrl+Shift+V, like most Linux terminals.
    // - Ctrl+C copies when text is selected (otherwise it is still SIGINT), and
    //   Ctrl+V pastes, like Windows Terminal.
    // - Cmd+C / Cmd+V on macOS (there is no application menu to provide them).
    const copySel = (): boolean => {
      const sel = term.getSelection()
      if (!sel) return false
      void navigator.clipboard.writeText(sel).catch(() => {})
      term.clearSelection()
      return true
    }
    const pasteClip = (): void => {
      void navigator.clipboard
        .readText()
        .then((txt) => txt && term.paste(txt))
        .catch(() => {})
    }
    term.attachCustomKeyEventHandler((e) => {
      const mod = e.ctrlKey || e.metaKey
      if (!mod || e.altKey) return true
      const isC = e.code === 'KeyC'
      const isV = e.code === 'KeyV'
      if (!isC && !isV) return true
      // Swallow keyup/keypress too, so xterm never sends ^V for a handled paste.
      if (e.type !== 'keydown') return !(isV || (isC && (e.shiftKey || e.metaKey)))
      if (isC) {
        if (e.shiftKey || e.metaKey) {
          copySel()
          return false
        }
        // Plain Ctrl+C: copy if there is a selection, else let ^C through.
        return !copySel()
      }
      e.preventDefault()
      pasteClip()
      return false
    })

    const unsub = subscribeOutput(sessionId, (d) => trzsz.processServerOutput(d))
    const onData = term.onData(send)
    const onBinary = term.onBinary((d) => trzsz.processBinaryInput(d))
    const onResize = term.onResize(({ cols, rows }) => {
      trzsz.setTerminalColumns(cols)
      bridge.resize(sessionId, cols, rows)
    })

    const doFit = (): void => {
      if (!el.offsetWidth || !el.offsetHeight) return
      try {
        fit.fit()
      } catch {
        /* element detached */
      }
    }
    const ro = new ResizeObserver(() => requestAnimationFrame(doFit))
    ro.observe(el)
    doFit()
    bridge.resize(sessionId, term.cols, term.rows)
    term.focus()

    return () => {
      ro.disconnect()
      unsub()
      onData.dispose()
      onBinary.dispose()
      onResize.dispose()
      term.dispose()
      terminals.delete(sessionId)
      termRef.current = null
      trzszRef.current = null
    }
    // Settings changes are applied below without recreating the terminal.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pane.sessionId])

  useEffect(() => {
    const term = termRef.current
    if (!term) return
    term.options.theme = themeFor(themeName)
    term.options.fontSize = fontSize
    if (settings?.fontFamily) term.options.fontFamily = settings.fontFamily
    term.options.cursorBlink = settings?.cursorBlink ?? true
  }, [themeName, fontSize, settings?.fontFamily, settings?.cursorBlink])

  useEffect(() => {
    if (focused) termRef.current?.focus()
  }, [focused])

  const bg = themeFor(themeName).background
  const ended = pane.status === 'closed' || pane.status === 'error'

  return (
    <div
      className={'pane' + (focused ? ' focused' : '') + (dropping ? ' drop-' + dropping : '')}
      style={{ ['--term-bg' as string]: bg }}
      onMouseDown={onFocus}
      onDragOver={(e) => {
        const types = e.dataTransfer.types
        if (types.includes(PANE_MIME)) setDropping('pane')
        else if (types.includes('Files') && !ended) setDropping('files')
        else return
        e.preventDefault()
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropping(null)
      }}
      onDrop={(e) => {
        setDropping(null)
        const from = e.dataTransfer.getData(PANE_MIME)
        if (from !== '') {
          e.preventDefault()
          onMove(Number(from), index)
        } else if (e.dataTransfer.files.length && trzszRef.current) {
          e.preventDefault()
          void trzszRef.current.uploadFiles(e.dataTransfer.items).catch(() => {})
        }
      }}
    >
      <div
        className="pane-head"
        draggable
        title={t.dragHint}
        onDragStart={(e) => {
          e.dataTransfer.setData(PANE_MIME, String(index))
          e.dataTransfer.effectAllowed = 'move'
        }}
      >
        <span className={'dot ' + pane.status} aria-label={pane.status} />
        <span className="ellipsis">{pane.label}</span>
        {pane.recording && (
          <span className="rec-badge" title={t.recording}>
            ● REC
          </span>
        )}
        <span className="grow" />
        {ended && (
          <button className="btn sm ghost" onClick={onReconnect}>
            {t.reconnect}
          </button>
        )}
        <button
          className="btn sm ghost"
          onClick={onClose}
          title={t.closePane}
          aria-label={fmt(t.closePaneLabel, pane.label)}
        >
          ✕
        </button>
      </div>
      <div
        className="pane-body"
        ref={hostRef}
        onContextMenu={(e) => {
          // Right click: copy selection if any, otherwise paste (PuTTY-style).
          e.preventDefault()
          const term = termRef.current
          if (!term) return
          const sel = term.getSelection()
          if (sel) {
            void navigator.clipboard.writeText(sel).catch(() => {})
            term.clearSelection()
          } else
            void navigator.clipboard
              .readText()
              .then((x) => x && term.paste(x))
              .catch(() => {})
        }}
      />
      {dropping === 'files' && <div className="pane-drop">{t.dropUpload}</div>}
      {ended && (
        <div className="pane-overlay" style={{ pointerEvents: 'none' }}>
          <div style={{ pointerEvents: 'auto', textAlign: 'center' }}>
            <div className="muted" style={{ marginBottom: 10 }}>
              {pane.status === 'error' ? pane.message || t.connFailed : t.sessionEnded}
            </div>
            <div className="row" style={{ justifyContent: 'center' }}>
              <button className="btn primary" onClick={onReconnect}>
                {t.reconnect}
              </button>
              <button className="btn" onClick={onClose}>
                {t.close}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
})
