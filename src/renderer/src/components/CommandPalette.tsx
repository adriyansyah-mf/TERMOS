import { useMemo, useRef, useState } from 'react'
import type { PaneLayout } from '../../../shared/types'
import { api } from '../api'
import { fmt, useT } from '../i18n'
import { IMPORT_LABELS, runImport, type ImportKind } from '../importHosts'
import { promptOne, resolveSnippet } from '../lib'
import { MAX_PANES, terminals, useStore, type View } from '../store'

const S = {
  id: {
    placeholder: 'Ketik perintah, host, snippet… (user@host:port untuk konek langsung)',
    connect: 'Konek',
    split: 'Buka di panel baru',
    workspace: 'Workspace',
    snippet: 'Snippet',
    go: 'Buka',
    action: 'Aksi',
    adhoc: 'Konek langsung ke %s',
    newLocal: 'Terminal lokal baru',
    local: 'Lokal',
    sftp: 'Tampilkan/sembunyikan SFTP',
    monitor: 'Monitor host (CPU, RAM, disk)',
    containers: 'Container & pod (docker, podman, kubectl)',
    recStart: 'Mulai rekam sesi',
    recStop: 'Hentikan rekaman sesi',
    recordings: 'Rekaman sesi',
    saveWs: 'Simpan tab ini sebagai workspace',
    wsName: 'Nama workspace',
    layoutGrid: 'Tata letak: grid',
    layoutCols: 'Tata letak: kolom berdampingan',
    layoutRows: 'Tata letak: baris bertumpuk',
    clear: 'Bersihkan layar terminal',
    lock: 'Kunci vault',
    importFrom: 'Import host dari %s',
    empty: 'Tidak ada yang cocok',
    hint: '↑↓ pilih · Enter jalankan · Shift+Enter buka host di panel baru · Esc tutup',
    hosts: 'Hosts',
    keychain: 'Keychain',
    snippets: 'Snippets',
    forwards: 'Port forwarding',
    proxmox: 'Proxmox',
    hardening: 'Hardening',
    knownHosts: 'Known hosts',
    history: 'Riwayat',
    sync: 'Sync & tim',
    settings: 'Settings'
  },
  en: {
    placeholder: 'Type a command, host, snippet… (user@host:port to connect directly)',
    connect: 'Connect',
    split: 'Open in a new pane',
    workspace: 'Workspace',
    snippet: 'Snippet',
    go: 'Go to',
    action: 'Action',
    adhoc: 'Connect directly to %s',
    newLocal: 'New local terminal',
    local: 'Local',
    sftp: 'Toggle SFTP',
    monitor: 'Host monitor (CPU, RAM, disk)',
    containers: 'Containers & pods (docker, podman, kubectl)',
    recStart: 'Start recording the session',
    recStop: 'Stop recording the session',
    recordings: 'Session recordings',
    saveWs: 'Save this tab as a workspace',
    wsName: 'Workspace name',
    layoutGrid: 'Layout: grid',
    layoutCols: 'Layout: side-by-side columns',
    layoutRows: 'Layout: stacked rows',
    clear: 'Clear the terminal screen',
    lock: 'Lock the vault',
    importFrom: 'Import hosts from %s',
    empty: 'Nothing matches',
    hint: '↑↓ select · Enter run · Shift+Enter open host in a new pane · Esc close',
    hosts: 'Hosts',
    keychain: 'Keychain',
    snippets: 'Snippets',
    forwards: 'Port forwarding',
    proxmox: 'Proxmox',
    hardening: 'Hardening',
    knownHosts: 'Known hosts',
    history: 'History',
    sync: 'Sync & teams',
    settings: 'Settings'
  }
}

interface Item {
  id: string
  group: string
  title: string
  detail?: string
  run(shift: boolean): void
}

const VIEWS: View[] = [
  'hosts',
  'keychain',
  'snippets',
  'forwards',
  'proxmox',
  'hardening',
  'knownHosts',
  'history',
  'sync',
  'settings'
]

/** Every query word must appear somewhere in the item; earlier title hits rank higher. */
function score(item: Item, words: string[]): number {
  if (!words.length) return 1
  const title = item.title.toLowerCase()
  const hay = `${title} ${item.detail ?? ''} ${item.group}`.toLowerCase()
  let s = 0
  for (const w of words) {
    const i = hay.indexOf(w)
    if (i < 0) return 0
    s += title.startsWith(w) ? 4 : title.includes(w) ? 2 : 1
  }
  return s
}

export function CommandPalette({
  onClose,
  onRecordings
}: {
  onClose(): void
  onRecordings(): void
}): React.JSX.Element {
  const t = useT(S)
  const data = useStore((s) => s.data)
  const tabs = useStore((s) => s.tabs)
  const activeTab = useStore((s) => s.activeTab)
  const [q, setQ] = useState('')
  const [sel, setSel] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)

  const tab = tabs.find((x) => x.id === activeTab)
  const pane = tab ? (tab.panes[tab.focused] ?? tab.panes[0]) : undefined

  const items = useMemo<Item[]>(() => {
    const st = useStore.getState()
    const out: Item[] = []
    const close = (fn: () => void) => () => {
      onClose()
      fn()
    }
    const hosts = [...(data?.hosts ?? [])].sort(
      (a, b) => (b.lastConnectedAt ?? 0) - (a.lastConnectedAt ?? 0)
    )
    for (const h of hosts)
      out.push({
        id: 'host:' + h.id,
        group: t.connect,
        title: h.label,
        detail: `${h.protocol} ${h.config.username ? h.config.username + '@' : ''}${h.address} ${h.tags.join(' ')}`,
        run: (shift) => {
          onClose()
          const split = shift && tab && tab.panes.length < MAX_PANES
          void st.openSession({ kind: 'host', hostId: h.id }, split ? { tabId: tab.id } : undefined)
        }
      })
    for (const ws of data?.workspaces ?? [])
      out.push({
        id: 'ws:' + ws.id,
        group: t.workspace,
        title: ws.label,
        detail: ws.tabs
          .flatMap((x) => x.panes)
          .map((p) => data?.hosts.find((h) => h.id === p.hostId)?.label ?? '?')
          .join(', '),
        run: close(() => void st.openWorkspace(ws))
      })
    if (pane)
      for (const sn of data?.snippets ?? [])
        out.push({
          id: 'snip:' + sn.id,
          group: t.snippet,
          title: sn.label,
          detail: sn.script.split('\n')[0],
          run: close(() => {
            void resolveSnippet(sn.label, sn.script).then((script) => {
              if (script === null) return
              const h = terminals.get(pane.sessionId)
              h?.paste(script.replace(/\r?\n/g, '\r') + '\r')
              h?.focus()
            })
          })
        })

    const action = (id: string, title: string, run: () => void, detail?: string): void => {
      out.push({ id: 'act:' + id, group: t.action, title, detail, run: close(run) })
    }
    action(
      'local',
      t.newLocal,
      () =>
        void st.openSession({
          kind: 'adhoc',
          host: { label: t.local, protocol: 'local', address: '' }
        })
    )
    if (tab && pane) {
      if (pane.hostId) action('sftp', t.sftp, () => st.toggleSftp(tab.id))
      action('monitor', t.monitor, () => st.toggleSide(tab.id, 'stats'))
      action('containers', t.containers, () => st.toggleSide(tab.id, 'containers'))
      action(
        'rec',
        pane.recording ? t.recStop : t.recStart,
        () => void st.toggleRecording(pane.sessionId)
      )
      action('clear', t.clear, () => terminals.get(pane.sessionId)?.clear())
      if (tab.panes.length > 1)
        for (const [l, title] of [
          ['grid', t.layoutGrid],
          ['cols', t.layoutCols],
          ['rows', t.layoutRows]
        ] as [PaneLayout, string][])
          action('layout-' + l, title, () => st.setLayout(tab.id, l))
      if (tab.panes.some((p) => p.hostId))
        action('savews', t.saveWs, async () => {
          const name = await promptOne(
            t.saveWs,
            t.wsName,
            tab.panes.map((p) => p.label).join(' + ')
          )
          if (name) await st.saveWorkspace(tab.id, name)
        })
    }
    action('recordings', t.recordings, onRecordings)
    for (const kind of Object.keys(IMPORT_LABELS) as ImportKind[])
      action('import-' + kind, fmt(t.importFrom, IMPORT_LABELS[kind]), () => void runImport(kind))
    action('lock', t.lock, () => void api.vaultLock())
    for (const v of VIEWS)
      out.push({ id: 'view:' + v, group: t.go, title: t[v], run: close(() => st.setView(v)) })
    return out
  }, [data, tab, pane, t, onClose, onRecordings])

  const adhoc = /^(?:([^@\s]+)@)([^\s:@]+)(?::(\d+))?$|^([^\s:@]+\.[^\s:@]+)(?::(\d+))?$/.exec(
    q.trim()
  )
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const shown = items
    .map((it) => ({ it, s: score(it, words) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, 80)
    .map((x) => x.it)
  if (adhoc) {
    const username = adhoc[1]
    const address = adhoc[2] ?? adhoc[4]
    const port = Number(adhoc[3] ?? adhoc[5]) || undefined
    shown.unshift({
      id: 'adhoc',
      group: t.connect,
      title: fmt(t.adhoc, q.trim()),
      run: (shift) => {
        onClose()
        const split = shift && tab && tab.panes.length < MAX_PANES
        void useStore.getState().openSession(
          {
            kind: 'adhoc',
            host: { label: address, address, protocol: 'ssh', config: { username, port } }
          },
          split ? { tabId: tab.id } : undefined
        )
      }
    })
  }
  const current = Math.min(sel, shown.length - 1)

  const move = (d: number): void => {
    const n = Math.max(0, Math.min(shown.length - 1, current + d))
    setSel(n)
    listRef.current?.children[n]?.scrollIntoView({ block: 'nearest' })
  }

  return (
    <div
      className="modal-back palette-back"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="palette" role="dialog" aria-modal="true" aria-label={t.placeholder}>
        <input
          className="input palette-input"
          autoFocus
          placeholder={t.placeholder}
          value={q}
          role="combobox"
          aria-expanded="true"
          aria-controls="palette-list"
          aria-activedescendant={shown[current] ? 'pal-' + current : undefined}
          onChange={(e) => {
            setQ(e.target.value)
            setSel(0)
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault()
              move(1)
            } else if (e.key === 'ArrowUp') {
              e.preventDefault()
              move(-1)
            } else if (e.key === 'PageDown') move(8)
            else if (e.key === 'PageUp') move(-8)
            else if (e.key === 'Escape') onClose()
            else if (e.key === 'Enter') {
              e.preventDefault()
              shown[current]?.run(e.shiftKey)
            }
          }}
        />
        <div className="palette-list" id="palette-list" role="listbox" ref={listRef}>
          {shown.map((it, i) => (
            <button
              key={it.id}
              id={'pal-' + i}
              role="option"
              aria-selected={i === current}
              className={'palette-item' + (i === current ? ' sel' : '')}
              onMouseMove={() => i !== current && setSel(i)}
              onClick={(e) => it.run(e.shiftKey)}
            >
              <span className="palette-group">{it.group}</span>
              <span className="palette-title ellipsis">{it.title}</span>
              {it.detail && <span className="palette-detail ellipsis mono">{it.detail}</span>}
            </button>
          ))}
          {!shown.length && (
            <div className="dim small" style={{ padding: 12 }}>
              {t.empty}
            </div>
          )}
        </div>
        <div className="palette-hint small dim">{t.hint}</div>
      </div>
    </div>
  )
}
