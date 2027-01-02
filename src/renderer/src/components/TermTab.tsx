import { useEffect, useState } from 'react'
import type { DockerRuntime } from '../../../shared/docker'
import { api } from '../api'
import { DockerManager } from './DockerManager'
import type { PaneLayout } from '../../../shared/types'
import { fmt, useT } from '../i18n'
import { promptOne, resolveSnippet } from '../lib'
import { MAX_PANES, terminals, useStore, type Tab } from '../store'
import { HostPicker } from './HostPicker'
import { ShareDialog } from './ShareDialog'
import { SftpPanel } from './SftpPanel'
import { ContainersPanel, StatsPanel } from './SidePanels'
import { TerminalPane } from './TerminalPane'

const S = {
  id: {
    splitHint: 'Belah layar (maks %s)',
    openSftp: 'Buka file manager SFTP',
    sftpSshOnly: 'SFTP hanya untuk host SSH yang tersimpan',
    shareHint: 'Bagikan panel aktif secara live lewat server sync',
    share: 'Bagikan',
    noSnippets: 'Belum ada snippet. Buat di menu Snippets (Ctrl 3).',
    broadcastHint: 'Snippet dikirim ke semua panel',
    broadcast: 'Broadcast snippet',
    searchPlaceholder: 'Cari di terminal…',
    clearHint: 'Bersihkan layar',
    clear: 'Bersihkan',
    openInNewPane: 'Buka di panel baru',
    monitorHint: 'Monitor CPU, RAM, disk, dan jaringan host',
    containersHint: 'Daftar container docker/podman dan pod kubectl di host',
    dockerHint: 'Kelola container dan image %s di host ini',
    containers: 'Container',
    recHint: 'Rekam sesi ke file asciinema (.cast)',
    recStopHint: 'Hentikan rekaman',
    layout: 'Tata letak panel',
    grid: 'Grid',
    cols: 'Kolom',
    rows: 'Baris',
    saveWs: 'Simpan',
    saveWsHint: 'Simpan host dan tata letak tab ini sebagai workspace (buka lagi dari Ctrl+K)',
    wsName: 'Nama workspace'
  },
  en: {
    splitHint: 'Split pane (max %s)',
    openSftp: 'Open the SFTP file manager',
    sftpSshOnly: 'SFTP is only available for saved SSH hosts',
    shareHint: 'Share the active pane live via the sync server',
    share: 'Share',
    noSnippets: 'No snippets yet. Create them in the Snippets menu (Ctrl 3).',
    broadcastHint: 'Snippets are sent to all panes',
    broadcast: 'Broadcast snippet',
    searchPlaceholder: 'Search terminal…',
    clearHint: 'Clear screen',
    clear: 'Clear',
    openInNewPane: 'Open in a new pane',
    monitorHint: 'Monitor the host CPU, memory, disk and network',
    containersHint: 'List docker/podman containers and kubectl pods on the host',
    dockerHint: 'Manage %s containers and images on this host',
    containers: 'Containers',
    recHint: 'Record the session to an asciinema file (.cast)',
    recStopHint: 'Stop recording',
    layout: 'Pane layout',
    grid: 'Grid',
    cols: 'Columns',
    rows: 'Rows',
    saveWs: 'Save',
    saveWsHint: 'Save this tab’s hosts and layout as a workspace (reopen it from Ctrl+K)',
    wsName: 'Workspace name'
  }
}

function gridFor(n: number, layout: PaneLayout): { cols: number; rows: number } {
  if (layout === 'cols') return { cols: n, rows: 1 }
  if (layout === 'rows') return { cols: 1, rows: n }
  const cols = n === 1 ? 1 : n <= 4 ? 2 : 3
  return { cols, rows: Math.ceil(n / cols) }
}

export function TermTab({ tab, visible }: { tab: Tab; visible: boolean }): React.JSX.Element {
  const t = useT(S)
  const {
    closePane,
    reconnect,
    focusPane,
    toggleSftp,
    toggleSide,
    setLayout,
    movePane,
    toggleRecording,
    saveWorkspace,
    openSession
  } = useStore.getState()
  const snippets = useStore((s) => s.data?.snippets ?? [])
  const hosts = useStore((s) => s.data?.hosts ?? [])
  const [picking, setPicking] = useState(false)
  const [showSnippets, setShowSnippets] = useState(false)
  const [search, setSearch] = useState('')
  const [broadcast, setBroadcast] = useState(false)
  const [sharing, setSharing] = useState(false)

  const focusedPane = tab.panes[tab.focused] ?? tab.panes[0]
  const focusedHost = hosts.find((h) => h.id === focusedPane?.hostId)
  const [docker, setDocker] = useState<{ sid: string; rts: DockerRuntime[] } | null>(null)
  const [managing, setManaging] = useState(false)
  const focusedSid = focusedPane?.sessionId
  const focusedUp = focusedPane?.status === 'connected'
  // Detected once per session (cached in main); the Docker button appears only where it exists.
  useEffect(() => {
    if (!focusedSid || !focusedUp) return
    let live = true
    api
      .dockerDetect(focusedSid)
      .then((rts) => live && setDocker({ sid: focusedSid, rts }))
      .catch(() => {})
    return () => {
      live = false
    }
  }, [focusedSid, focusedUp])
  const dockerRts = docker && docker.sid === focusedSid ? docker.rts : []
  const sftpAvailable = focusedHost && focusedHost.protocol === 'ssh'
  const n = tab.panes.length
  const layout = tab.layout ?? 'grid'
  const { cols, rows } = gridFor(n, layout)
  const handle = (): ReturnType<typeof terminals.get> => terminals.get(focusedPane.sessionId)

  const runSnippet = async (label: string, raw: string): Promise<void> => {
    setShowSnippets(false)
    const script = await resolveSnippet(label, raw)
    if (script === null) return
    const text = script.replace(/\r?\n/g, '\r') + '\r'
    const targets = broadcast ? tab.panes : [focusedPane]
    for (const p of targets) if (p) terminals.get(p.sessionId)?.paste(text)
    handle()?.focus()
  }

  return (
    <div
      className="term-tab"
      style={{ display: visible ? 'flex' : 'none', flexDirection: 'column' }}
    >
      <div className="term-toolbar">
        <button
          className="btn sm"
          onClick={() => setPicking(true)}
          disabled={n >= MAX_PANES}
          title={fmt(t.splitHint, String(MAX_PANES))}
        >
          Split
        </button>
        {n > 1 && (
          <select
            className="select sm"
            aria-label={t.layout}
            title={t.layout}
            value={layout}
            onChange={(e) => setLayout(tab.id, e.target.value as PaneLayout)}
          >
            <option value="grid">{t.grid}</option>
            <option value="cols">{t.cols}</option>
            <option value="rows">{t.rows}</option>
          </select>
        )}
        <button
          className={'btn sm' + (tab.sftp ? ' on' : '')}
          aria-pressed={!!tab.sftp}
          disabled={!sftpAvailable && !tab.sftp}
          onClick={() => toggleSftp(tab.id)}
          title={sftpAvailable ? t.openSftp : t.sftpSshOnly}
        >
          SFTP
        </button>
        <button
          className={'btn sm' + (tab.side === 'stats' ? ' on' : '')}
          aria-pressed={tab.side === 'stats'}
          onClick={() => toggleSide(tab.id, 'stats')}
          title={t.monitorHint}
        >
          Monitor
        </button>
        <button
          className={'btn sm' + (tab.side === 'containers' ? ' on' : '')}
          aria-pressed={tab.side === 'containers'}
          onClick={() => toggleSide(tab.id, 'containers')}
          title={t.containersHint}
        >
          {t.containers}
        </button>
        {dockerRts.length > 0 && (
          <button
            className={'btn sm' + (managing ? ' on' : '')}
            aria-pressed={managing}
            onClick={() => setManaging(true)}
            title={fmt(t.dockerHint, dockerRts.join(' / '))}
          >
            {dockerRts[0] === 'docker' ? 'Docker' : 'Podman'}
          </button>
        )}
        <button
          className={'btn sm' + (focusedPane?.recording ? ' rec-on' : '')}
          aria-pressed={!!focusedPane?.recording}
          disabled={!focusedPane || focusedPane.status !== 'connected'}
          onClick={() => void toggleRecording(focusedPane.sessionId)}
          title={focusedPane?.recording ? t.recStopHint : t.recHint}
        >
          {focusedPane?.recording ? '■ Rec' : '● Rec'}
        </button>
        <button
          className="btn sm"
          disabled={!focusedPane || focusedPane.target.kind === 'multiplayer'}
          onClick={() => setSharing(true)}
          title={t.shareHint}
        >
          {t.share}
        </button>
        <div style={{ position: 'relative' }}>
          <button
            className={'btn sm' + (showSnippets ? ' on' : '')}
            aria-expanded={showSnippets}
            onClick={() => setShowSnippets(!showSnippets)}
          >
            Snippet
          </button>
          {showSnippets && (
            <div
              className="menu"
              onKeyDown={(e) => {
                if (e.key === 'Escape') setShowSnippets(false)
              }}
            >
              {!snippets.length && (
                <div className="muted small" style={{ padding: 10 }}>
                  {t.noSnippets}
                </div>
              )}
              {snippets.map((s, i) => (
                <button
                  key={s.id}
                  className="menu-item"
                  autoFocus={i === 0}
                  onClick={() => void runSnippet(s.label, s.script)}
                >
                  <div className="cell-title ellipsis">{s.label}</div>
                  <div className="muted small mono ellipsis">{s.script.split('\n')[0]}</div>
                </button>
              ))}
            </div>
          )}
        </div>
        {n > 1 && (
          <label className="row small muted" title={t.broadcastHint}>
            <input
              type="checkbox"
              checked={broadcast}
              onChange={(e) => setBroadcast(e.target.checked)}
            />
            {t.broadcast}
          </label>
        )}
        {tab.panes.some((p) => p.hostId) && (
          <button
            className="btn sm ghost"
            title={t.saveWsHint}
            onClick={async () => {
              const name = await promptOne(
                t.saveWsHint,
                t.wsName,
                tab.panes.map((p) => p.label).join(' + ')
              )
              if (name) await saveWorkspace(tab.id, name)
            }}
          >
            {t.saveWs}
          </button>
        )}
        <span className="grow" />
        <input
          className="input term-search"
          placeholder={t.searchPlaceholder}
          value={search}
          onChange={(e) => {
            setSearch(e.target.value)
            if (e.target.value) handle()?.search(e.target.value)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') handle()?.search(search, e.shiftKey)
            if (e.key === 'Escape') {
              setSearch('')
              handle()?.focus()
            }
          }}
        />
        <button className="btn sm ghost" title={t.clearHint} onClick={() => handle()?.clear()}>
          {t.clear}
        </button>
      </div>
      <div style={{ flex: 1, display: 'flex', minHeight: 0 }}>
        <div
          className="term-panes"
          style={{
            gridTemplateColumns: `repeat(${cols}, 1fr)`,
            gridTemplateRows: `repeat(${rows}, 1fr)`
          }}
        >
          {tab.panes.map((p, i) => (
            <TerminalPane
              key={p.sessionId}
              pane={p}
              index={i}
              focused={visible && i === tab.focused}
              onFocus={() => focusPane(tab.id, i)}
              onClose={() => closePane(tab.id, p.sessionId)}
              onReconnect={() => void reconnect(tab.id, p.sessionId)}
              onMove={(from, to) => movePane(tab.id, from, to)}
            />
          ))}
        </div>
        {tab.side === 'stats' && focusedPane && (
          <StatsPanel
            key={focusedPane.sessionId}
            pane={focusedPane}
            onClose={() => toggleSide(tab.id, 'stats')}
          />
        )}
        {managing && focusedPane && dockerRts.length > 0 && (
          <DockerManager
            key={focusedPane.sessionId}
            tabId={tab.id}
            pane={focusedPane}
            runtimes={dockerRts}
            onClose={() => setManaging(false)}
          />
        )}
        {tab.side === 'containers' && focusedPane && (
          <ContainersPanel
            key={focusedPane.sessionId}
            tabId={tab.id}
            pane={focusedPane}
            onClose={() => toggleSide(tab.id, 'containers')}
          />
        )}
        {tab.sftp && (
          <SftpPanel
            key={tab.sftp.hostId}
            hostId={tab.sftp.hostId}
            onClose={() => toggleSftp(tab.id)}
          />
        )}
      </div>
      {sharing && focusedPane && (
        <ShareDialog
          sessionId={focusedPane.sessionId}
          label={focusedPane.label}
          onClose={() => setSharing(false)}
        />
      )}
      {picking && (
        <HostPicker
          title={t.openInNewPane}
          onClose={() => setPicking(false)}
          onPick={(h) => {
            setPicking(false)
            void openSession({ kind: 'host', hostId: h.id }, { tabId: tab.id })
          }}
          onAdhoc={(spec) => {
            setPicking(false)
            void openSession(
              {
                kind: 'adhoc',
                host: {
                  address: spec.address,
                  protocol: 'ssh',
                  config: { username: spec.username, port: spec.port }
                }
              },
              { tabId: tab.id }
            )
          }}
        />
      )}
    </div>
  )
}
