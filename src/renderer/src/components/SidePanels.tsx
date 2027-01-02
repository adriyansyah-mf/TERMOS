import { useEffect, useMemo, useState } from 'react'
import type { ContainerInfo, ContainerList, HostStats } from '../../../shared/types'
import { api, errMsg } from '../api'
import { fmt, useT } from '../i18n'
import { confirmDialog, formatBytes } from '../lib'
import { useStore, type Pane } from '../store'

const S = {
  id: {
    monitor: 'Monitor host',
    containers: 'Container & pod',
    close: 'Tutup',
    unsupported:
      'Monitor butuh sesi SSH bawaan (atau terminal lokal Linux/macOS) ke host Linux dengan /proc.',
    waiting: 'Menunggu koneksi…',
    cpu: 'CPU',
    cores: '%s core',
    memory: 'Memori',
    swap: 'Swap',
    disk: 'Disk %s',
    load: 'Load',
    uptime: 'Uptime',
    network: 'Jaringan',
    refresh: 'Muat ulang',
    filter: 'Saring…',
    none: 'Tidak ada docker, podman, atau kubectl yang bisa dipakai di host ini.',
    empty: 'Tidak ada container yang berjalan.',
    open: 'Buka shell',
    openHint: 'Buka shell di panel baru',
    stop: 'Stop',
    restart: 'Restart',
    stopTitle: 'Hentikan container',
    stopConfirm: 'Hentikan "%s"?',
    done: '%s: %s',
    loading: 'Memuat…',
    containersUnsupported: 'Daftar container butuh sesi SSH bawaan atau terminal lokal Linux/macOS.'
  },
  en: {
    monitor: 'Host monitor',
    containers: 'Containers & pods',
    close: 'Close',
    unsupported:
      'The monitor needs a built-in SSH session (or a Linux/macOS local terminal) to a Linux host with /proc.',
    waiting: 'Waiting for the connection…',
    cpu: 'CPU',
    cores: '%s cores',
    memory: 'Memory',
    swap: 'Swap',
    disk: 'Disk %s',
    load: 'Load',
    uptime: 'Uptime',
    network: 'Network',
    refresh: 'Refresh',
    filter: 'Filter…',
    none: 'No usable docker, podman or kubectl on this host.',
    empty: 'No running containers.',
    open: 'Open shell',
    openHint: 'Open a shell in a new pane',
    stop: 'Stop',
    restart: 'Restart',
    stopTitle: 'Stop container',
    stopConfirm: 'Stop "%s"?',
    done: '%s: %s',
    loading: 'Loading…',
    containersUnsupported:
      'The container list needs a built-in SSH session or a Linux/macOS local terminal.'
  }
}

function Meter({
  label,
  value,
  detail
}: {
  label: string
  value: number
  detail: string
}): React.JSX.Element {
  const pct = Math.max(0, Math.min(100, value))
  return (
    <div className="meter">
      <div className="row">
        <span className="small">{label}</span>
        <span className="grow" />
        <span className="small mono muted">{detail}</span>
      </div>
      <div
        className="meter-bar"
        role="meter"
        aria-valuenow={Math.round(pct)}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={label}
      >
        <i
          style={{ width: pct + '%' }}
          className={pct > 90 ? 'hot' : pct > 70 ? 'warm' : undefined}
        />
      </div>
    </div>
  )
}

function duration(sec: number): string {
  const d = Math.floor(sec / 86400)
  const h = Math.floor((sec % 86400) / 3600)
  const m = Math.floor((sec % 3600) / 60)
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`
}

export function StatsPanel({ pane, onClose }: { pane: Pane; onClose(): void }): React.JSX.Element {
  const t = useT(S)
  const [stats, setStats] = useState<HostStats | null>(null)
  const [error, setError] = useState<string | null>(null)
  const connected = pane.status === 'connected'

  useEffect(() => {
    if (!connected) return
    let stop = false
    let timer: ReturnType<typeof setTimeout>
    const tick = async (): Promise<void> => {
      try {
        const s = await api.sessionStats(pane.sessionId)
        if (stop) return
        setStats(s)
        setError(null)
        timer = setTimeout(tick, 3000)
      } catch (err) {
        if (stop) return
        setError(errMsg(err))
      }
    }
    void tick()
    return () => {
      stop = true
      clearTimeout(timer)
    }
  }, [pane.sessionId, connected])

  const memUsed = stats ? stats.mem.total - stats.mem.available : 0
  const swapUsed = stats ? stats.swap.total - stats.swap.free : 0
  return (
    <aside className="side-panel" aria-label={t.monitor}>
      <div className="side-head">
        <span className="cell-title grow ellipsis">
          {t.monitor} · {pane.label}
        </span>
        <button className="btn sm ghost" onClick={onClose} aria-label={t.close}>
          ✕
        </button>
      </div>
      <div className="side-body">
        {!connected && <div className="dim small">{t.waiting}</div>}
        {connected && error && <div className="dim small">{t.unsupported}</div>}
        {connected && !error && !stats && <div className="dim small">{t.loading}</div>}
        {stats && !error && (
          <>
            <Meter
              label={t.cpu}
              value={stats.cpu ?? 0}
              detail={
                (stats.cpu === undefined ? '…' : stats.cpu.toFixed(0) + '%') +
                (stats.cores ? ' · ' + fmt(t.cores, String(stats.cores)) : '')
              }
            />
            <Meter
              label={t.memory}
              value={stats.mem.total ? (memUsed / stats.mem.total) * 100 : 0}
              detail={`${formatBytes(memUsed)} / ${formatBytes(stats.mem.total)}`}
            />
            {stats.swap.total > 0 && (
              <Meter
                label={t.swap}
                value={(swapUsed / stats.swap.total) * 100}
                detail={`${formatBytes(swapUsed)} / ${formatBytes(stats.swap.total)}`}
              />
            )}
            {stats.disk && (
              <Meter
                label={fmt(t.disk, stats.disk.mount)}
                value={stats.disk.size ? (stats.disk.used / stats.disk.size) * 100 : 0}
                detail={`${formatBytes(stats.disk.used)} / ${formatBytes(stats.disk.size)}`}
              />
            )}
            <dl className="kv small">
              <dt>{t.load}</dt>
              <dd className="mono">{stats.load.map((l) => l.toFixed(2)).join('  ')}</dd>
              <dt>{t.uptime}</dt>
              <dd className="mono">{duration(stats.uptime)}</dd>
              {stats.net && (
                <>
                  <dt>{t.network}</dt>
                  <dd className="mono">
                    ↓ {formatBytes(stats.net.rx)}/s ↑ {formatBytes(stats.net.tx)}/s
                  </dd>
                </>
              )}
            </dl>
          </>
        )}
      </div>
    </aside>
  )
}

const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,252}$/
const SHELL = `sh -c 'command -v bash >/dev/null 2>&1 && exec bash || exec sh'`

/** Shell command that opens an interactive shell inside the container or pod. */
function containerShell(c: ContainerInfo): string | null {
  if (!SAFE_NAME.test(c.id) || (c.runtime === 'kubectl' && !SAFE_NAME.test(c.detail))) return null
  if (c.runtime === 'kubectl') return `kubectl exec -it -n ${c.detail} ${c.id} -- ${SHELL}`
  return `${c.runtime} exec -it ${c.id} ${SHELL}`
}

export function ContainersPanel({
  tabId,
  pane,
  onClose
}: {
  tabId: string
  pane: Pane
  onClose(): void
}): React.JSX.Element {
  const t = useT(S)
  const [list, setList] = useState<ContainerList | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const toast = useStore((s) => s.toast)
  const connected = pane.status === 'connected'
  const canOpen = pane.target.kind === 'host' || pane.target.kind === 'adhoc'

  const load = async (): Promise<void> => {
    setLoading(true)
    try {
      setList(await api.sessionContainers(pane.sessionId))
      setError(null)
    } catch (err) {
      setError(errMsg(err))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (connected) void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pane.sessionId, connected])

  const items = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return (list?.items ?? []).filter(
      (c) =>
        !needle ||
        c.name.toLowerCase().includes(needle) ||
        c.detail.toLowerCase().includes(needle) ||
        c.runtime.includes(needle)
    )
  }, [list, q])

  const act = async (c: ContainerInfo, action: 'stop' | 'restart'): Promise<void> => {
    if (c.runtime === 'kubectl' || !SAFE_NAME.test(c.id)) return
    if (
      action === 'stop' &&
      !(await confirmDialog(t.stopTitle, fmt(t.stopConfirm, c.name), { okLabel: t.stop }))
    )
      return
    setBusy(c.id)
    try {
      await api.dockerAction(pane.sessionId, c.runtime, action, c.id)
      toast(fmt(t.done, c.name, action))
      await load()
    } catch (err) {
      toast(errMsg(err), 'error')
    } finally {
      setBusy(null)
    }
  }

  const open = (c: ContainerInfo): void => {
    const command = containerShell(c)
    if (!command || !canOpen) return
    const label = `${pane.label} › ${c.name}`
    const target =
      pane.target.kind === 'host'
        ? { kind: 'host' as const, hostId: pane.target.hostId, command, label }
        : pane.target.kind === 'adhoc'
          ? { kind: 'adhoc' as const, host: pane.target.host, command, label }
          : null
    if (target) void useStore.getState().openSession(target, { tabId })
  }

  return (
    <aside className="side-panel" aria-label={t.containers}>
      <div className="side-head">
        <span className="cell-title grow ellipsis">{t.containers}</span>
        <button
          className="btn sm ghost"
          onClick={() => void load()}
          disabled={!connected || loading}
        >
          {t.refresh}
        </button>
        <button className="btn sm ghost" onClick={onClose} aria-label={t.close}>
          ✕
        </button>
      </div>
      <div className="side-body">
        {!connected && <div className="dim small">{t.waiting}</div>}
        {connected && error && <div className="dim small">{t.containersUnsupported}</div>}
        {connected && !error && !list && <div className="dim small">{t.loading}</div>}
        {list && !error && (
          <>
            <input
              className="input"
              placeholder={t.filter}
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
            {Object.entries(list.errors).map(([rt, msg]) => (
              <div key={rt} className="side-error small">
                <b>{rt}</b>: <span className="mono">{msg}</span>
              </div>
            ))}
            {!list.items.length && !Object.keys(list.errors).length && (
              <div className="dim small">{t.none}</div>
            )}
            {!!list.items.length && !items.length && <div className="dim small">{t.empty}</div>}
            <div className="ctr-list">
              {items.map((c) => (
                <div key={c.runtime + c.detail + c.id} className="ctr-item">
                  <div className="grow" style={{ minWidth: 0 }}>
                    <div className="cell-title ellipsis">{c.name}</div>
                    <div className="muted small mono ellipsis">
                      {c.runtime} · {c.detail}
                    </div>
                    <div className="dim small ellipsis">{c.status}</div>
                  </div>
                  <div className="ctr-actions">
                    <button
                      className="btn sm"
                      title={t.openHint}
                      disabled={!canOpen || !containerShell(c)}
                      onClick={() => open(c)}
                    >
                      {t.open}
                    </button>
                    {c.runtime !== 'kubectl' && (
                      <>
                        <button
                          className="btn sm"
                          disabled={busy === c.id}
                          onClick={() => void act(c, 'restart')}
                        >
                          {t.restart}
                        </button>
                        <button
                          className="btn sm ghost danger"
                          disabled={busy === c.id}
                          onClick={() => void act(c, 'stop')}
                        >
                          {t.stop}
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </aside>
  )
}
