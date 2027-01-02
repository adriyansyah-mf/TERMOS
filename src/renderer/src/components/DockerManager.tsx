import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  isContainerRef,
  type ContainerAction,
  type DockerContainer,
  type DockerImage,
  type DockerRunSpec,
  type DockerRuntime
} from '../../../shared/docker'
import { api, errMsg } from '../api'
import { fmt, useT } from '../i18n'
import { confirmDialog } from '../lib'
import { useStore, type Pane } from '../store'
import { Field, Modal } from './ui'

const S = {
  id: {
    title: 'Kelola %s · %s',
    containers: 'Container',
    images: 'Image',
    refresh: 'Muat ulang',
    filter: 'Saring…',
    run: 'Jalankan container',
    loading: 'Memuat…',
    noContainers: 'Belum ada container di host ini.',
    noImages: 'Belum ada image di host ini.',
    noMatch: 'Tidak ada yang cocok.',
    name: 'Nama',
    status: 'Status',
    ports: 'Port',
    image: 'Image',
    size: 'Ukuran',
    created: 'Dibuat',
    start: 'Start',
    stop: 'Stop',
    restart: 'Restart',
    close: 'Tutup',
    pause: 'Pause',
    unpause: 'Lanjutkan',
    kill: 'Kill',
    remove: 'Hapus',
    logs: 'Log',
    inspect: 'Inspect',
    shell: 'Shell',
    back: '← Kembali',
    tail: 'Baris terakhir',
    auto: 'Muat ulang otomatis',
    removeTitle: 'Hapus container',
    removeConfirm:
      'Hapus container "%s"? Container yang sedang jalan akan dihentikan paksa. Volume tidak ikut dihapus.',
    killTitle: 'Kill container',
    killConfirm: 'Kirim SIGKILL ke "%s"? Prosesnya langsung mati tanpa shutdown.',
    stopTitle: 'Stop container',
    stopConfirm: 'Stop "%s"?',
    rmiTitle: 'Hapus image',
    rmiConfirm: 'Hapus image %s?',
    sent: '%s: %s',
    pull: 'Pull',
    pullPh: 'nginx:latest',
    pulling: 'Menarik %s…',
    pulled: '%s selesai ditarik',
    runImage: 'Jalankan',
    runTitle: 'Jalankan container baru',
    runPorts: 'Port (satu per baris)',
    runPortsHint: 'host:container, misal 8080:80 atau 127.0.0.1:5432:5432',
    runEnv: 'Environment (satu per baris)',
    runEnvHint: 'KEY=value',
    runVolumes: 'Volume (satu per baris)',
    runVolumesHint:
      '/path/di/host:/path/di/container atau nama-volume:/data, tambah :ro untuk read-only',
    runRestart: 'Restart policy',
    runCommand: 'Perintah (opsional)',
    started: 'Container %s dijalankan',
    cancel: 'Batal',
    needImage: 'Image wajib diisi',
    permHint:
      'Kalau muncul "permission denied", user SSH ini belum boleh memakai %s. Tambahkan ke grup docker atau login sebagai user yang boleh.',
    shellUnavailable: 'Shell hanya untuk host tersimpan atau koneksi cepat'
  },
  en: {
    title: 'Manage %s · %s',
    containers: 'Containers',
    images: 'Images',
    refresh: 'Refresh',
    filter: 'Filter…',
    run: 'Run container',
    loading: 'Loading…',
    noContainers: 'No containers on this host yet.',
    noImages: 'No images on this host yet.',
    noMatch: 'Nothing matches.',
    name: 'Name',
    status: 'Status',
    ports: 'Ports',
    image: 'Image',
    size: 'Size',
    created: 'Created',
    start: 'Start',
    stop: 'Stop',
    restart: 'Restart',
    close: 'Close',
    pause: 'Pause',
    unpause: 'Resume',
    kill: 'Kill',
    remove: 'Remove',
    logs: 'Logs',
    inspect: 'Inspect',
    shell: 'Shell',
    back: '← Back',
    tail: 'Last lines',
    auto: 'Auto refresh',
    removeTitle: 'Remove container',
    removeConfirm:
      'Remove container "%s"? A running container is force-stopped. Its volumes are kept.',
    killTitle: 'Kill container',
    killConfirm: 'Send SIGKILL to "%s"? Its processes die at once, with no shutdown.',
    stopTitle: 'Stop container',
    stopConfirm: 'Stop "%s"?',
    rmiTitle: 'Remove image',
    rmiConfirm: 'Remove image %s?',
    sent: '%s: %s',
    pull: 'Pull',
    pullPh: 'nginx:latest',
    pulling: 'Pulling %s…',
    pulled: '%s pulled',
    runImage: 'Run',
    runTitle: 'Run a new container',
    runPorts: 'Ports (one per line)',
    runPortsHint: 'host:container, for example 8080:80 or 127.0.0.1:5432:5432',
    runEnv: 'Environment (one per line)',
    runEnvHint: 'KEY=value',
    runVolumes: 'Volumes (one per line)',
    runVolumesHint: '/host/path:/container/path or volume-name:/data, add :ro for read-only',
    runRestart: 'Restart policy',
    runCommand: 'Command (optional)',
    started: 'Container %s started',
    cancel: 'Cancel',
    needImage: 'Image is required',
    permHint:
      'If you see "permission denied", this SSH user may not use %s. Add it to the docker group or log in as a user who can.',
    shellUnavailable: 'Shell works for saved hosts and quick connections'
  }
}

const SHELL = `sh -c 'command -v bash >/dev/null 2>&1 && exec bash || exec sh'`

type View =
  | { kind: 'list' }
  | { kind: 'logs'; c: DockerContainer }
  | { kind: 'inspect'; title: string; ref: string }
  | { kind: 'run'; image: string }

const lines = (s: string): string[] =>
  s
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)

function dotClass(state: string): string {
  if (state === 'running') return 'dot running'
  if (state === 'paused') return 'dot paused'
  if (state === 'dead' || state === 'restarting') return 'dot error'
  return 'dot'
}

export function DockerManager({
  tabId,
  pane,
  runtimes,
  onClose
}: {
  tabId: string
  pane: Pane
  runtimes: DockerRuntime[]
  onClose(): void
}): React.JSX.Element {
  const t = useT(S)
  const toast = useStore((s) => s.toast)
  const sid = pane.sessionId
  const [rt, setRt] = useState<DockerRuntime>(runtimes[0] ?? 'docker')
  const [tab, setTab] = useState<'containers' | 'images'>('containers')
  const [view, setView] = useState<View>({ kind: 'list' })
  const [ctrs, setCtrs] = useState<DockerContainer[] | null>(null)
  const [imgs, setImgs] = useState<DockerImage[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState<Set<string>>(new Set())
  const [q, setQ] = useState('')
  const [pullRef, setPullRef] = useState('')
  const canShell = pane.target.kind === 'host' || pane.target.kind === 'adhoc'

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const r =
        tab === 'containers' ? await api.dockerContainers(sid, rt) : await api.dockerImages(sid, rt)
      if (tab === 'containers') setCtrs(r.items as DockerContainer[])
      else setImgs(r.items as DockerImage[])
      setError(r.error ?? null)
    } catch (e) {
      setError(errMsg(e))
    } finally {
      setLoading(false)
    }
  }, [sid, rt, tab])

  useEffect(() => {
    if (view.kind === 'list') void load()
  }, [load, view.kind])

  // Running containers' CPU and memory change; keep the list fresh while it is shown.
  useEffect(() => {
    if (view.kind !== 'list' || tab !== 'containers') return
    const timer = setInterval(() => void load(), 8000)
    return () => clearInterval(timer)
  }, [load, view.kind, tab])

  const mark = (id: string, on: boolean): void =>
    setBusy((b) => {
      const n = new Set(b)
      if (on) n.add(id)
      else n.delete(id)
      return n
    })

  const act = async (c: DockerContainer, a: ContainerAction): Promise<void> => {
    const ask: Partial<Record<ContainerAction, [string, string, boolean, string]>> = {
      rm: [t.removeTitle, t.removeConfirm, true, t.remove],
      kill: [t.killTitle, t.killConfirm, true, t.kill],
      stop: [t.stopTitle, t.stopConfirm, false, t.stop]
    }
    const q = ask[a]
    if (q && !(await confirmDialog(q[0], fmt(q[1], c.name), { danger: q[2], okLabel: q[3] })))
      return
    mark(c.id, true)
    try {
      await api.dockerAction(sid, rt, a, c.id)
      toast(fmt(t.sent, c.name, a))
      await load()
    } catch (e) {
      toast(errMsg(e), 'error')
    } finally {
      mark(c.id, false)
    }
  }

  const openShell = (c: DockerContainer): void => {
    if (!canShell || !isContainerRef(c.id)) return
    const command = `${rt} exec -it ${c.id} ${SHELL}`
    const label = `${pane.label} › ${c.name}`
    const target =
      pane.target.kind === 'host'
        ? { kind: 'host' as const, hostId: pane.target.hostId, command, label }
        : pane.target.kind === 'adhoc'
          ? { kind: 'adhoc' as const, host: pane.target.host, command, label }
          : null
    if (target) {
      void useStore.getState().openSession(target, { tabId })
      onClose()
    }
  }

  const removeImage = async (img: DockerImage): Promise<void> => {
    const label = img.repo !== '<none>' ? `${img.repo}:${img.tag}` : img.id
    if (
      !(await confirmDialog(t.rmiTitle, fmt(t.rmiConfirm, label), {
        danger: true,
        okLabel: t.remove
      }))
    )
      return
    mark(img.id, true)
    try {
      await api.dockerRemoveImage(sid, rt, img.id)
      await load()
    } catch (e) {
      toast(errMsg(e), 'error')
    } finally {
      mark(img.id, false)
    }
  }

  const pull = async (): Promise<void> => {
    const ref = pullRef.trim()
    if (!ref) return
    mark('pull', true)
    toast(fmt(t.pulling, ref))
    try {
      await api.dockerPull(sid, rt, ref)
      toast(fmt(t.pulled, ref))
      setPullRef('')
      await load()
    } catch (e) {
      toast(errMsg(e), 'error')
    } finally {
      mark('pull', false)
    }
  }

  const needle = q.trim().toLowerCase()
  const shownCtrs = useMemo(
    () =>
      (ctrs ?? []).filter(
        (c) =>
          !needle ||
          c.name.toLowerCase().includes(needle) ||
          c.image.toLowerCase().includes(needle) ||
          c.id.startsWith(needle)
      ),
    [ctrs, needle]
  )
  const shownImgs = useMemo(
    () =>
      (imgs ?? []).filter(
        (i) =>
          !needle || `${i.repo}:${i.tag}`.toLowerCase().includes(needle) || i.id.startsWith(needle)
      ),
    [imgs, needle]
  )

  const title = fmt(t.title, rt === 'docker' ? 'Docker' : 'Podman', pane.label)

  if (view.kind === 'logs')
    return (
      <Modal xl title={`${t.logs} · ${view.c.name}`} onClose={onClose}>
        <LogsView
          load={(tail) => api.dockerLogs(sid, rt, view.c.id, tail)}
          back={() => setView({ kind: 'list' })}
        />
      </Modal>
    )

  if (view.kind === 'inspect')
    return (
      <Modal xl title={`${t.inspect} · ${view.title}`} onClose={onClose}>
        <LogsView
          load={() => api.dockerInspect(sid, rt, view.ref)}
          back={() => setView({ kind: 'list' })}
          noTail
        />
      </Modal>
    )

  if (view.kind === 'run')
    return (
      <RunForm
        image={view.image}
        onCancel={() => setView({ kind: 'list' })}
        onRun={async (spec) => {
          const id = await api.dockerRun(sid, rt, spec)
          toast(fmt(t.started, spec.name || id.slice(0, 12)))
          setTab('containers')
          setView({ kind: 'list' })
        }}
      />
    )

  return (
    <Modal
      xl
      title={title}
      onClose={onClose}
      footer={
        <button className="btn" onClick={onClose}>
          {t.close}
        </button>
      }
    >
      <div className="row" style={{ marginBottom: 12, flexWrap: 'wrap' }}>
        <div className="row" role="tablist" style={{ gap: 6 }}>
          {(['containers', 'images'] as const).map((k) => (
            <button
              key={k}
              role="tab"
              aria-selected={tab === k}
              className={'btn sm' + (tab === k ? ' on' : '')}
              onClick={() => setTab(k)}
            >
              {t[k]}
              {k === 'containers' && ctrs ? ` (${ctrs.length})` : ''}
              {k === 'images' && imgs ? ` (${imgs.length})` : ''}
            </button>
          ))}
        </div>
        {runtimes.length > 1 && (
          <select
            className="select"
            style={{ width: 'auto' }}
            value={rt}
            aria-label="Runtime"
            onChange={(e) => {
              setRt(e.target.value as DockerRuntime)
              setCtrs(null)
              setImgs(null)
            }}
          >
            {runtimes.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
        )}
        <input
          className="input search"
          style={{ width: 200 }}
          placeholder={t.filter}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <span className="grow" />
        <button className="btn sm" disabled={loading} onClick={() => void load()}>
          {t.refresh}
        </button>
        <button className="btn sm primary" onClick={() => setView({ kind: 'run', image: '' })}>
          {t.run}
        </button>
      </div>

      {error && (
        <div className="alert error small">
          <div className="mono" style={{ whiteSpace: 'pre-wrap' }}>
            {error}
          </div>
          {/permission denied/i.test(error) && (
            <div style={{ marginTop: 6 }}>{fmt(t.permHint, rt)}</div>
          )}
        </div>
      )}

      {tab === 'containers' && (
        <>
          {!ctrs && !error && <div className="dim small">{t.loading}</div>}
          {ctrs && !ctrs.length && !error && <div className="dim small">{t.noContainers}</div>}
          {ctrs && !!ctrs.length && !shownCtrs.length && (
            <div className="dim small">{t.noMatch}</div>
          )}
          {!!shownCtrs.length && (
            <table className="table dk-table">
              <thead>
                <tr>
                  <th>{t.name}</th>
                  <th>{t.status}</th>
                  <th>{t.ports}</th>
                  <th>CPU</th>
                  <th>RAM</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {shownCtrs.map((c) => {
                  const running = c.state === 'running'
                  const paused = c.state === 'paused'
                  const isBusy = busy.has(c.id)
                  return (
                    <tr key={c.id}>
                      <td>
                        <div className="row" style={{ gap: 8 }}>
                          <span className={dotClass(c.state)} aria-label={c.state} />
                          <span className="cell-title">{c.name}</span>
                        </div>
                        <div className="muted small mono ellipsis" title={c.image}>
                          {c.image} · {c.id.slice(0, 12)}
                        </div>
                      </td>
                      <td className="small">
                        {c.status}
                        {isBusy && <span className="muted"> …</span>}
                      </td>
                      <td className="small mono dk-ports" title={c.ports}>
                        {c.ports
                          .split(', ')
                          .filter((p) => !p.startsWith('[::]'))
                          .join('\n') || '-'}
                      </td>
                      <td className="small mono">{running ? (c.cpu ?? '') : ''}</td>
                      <td className="small mono" title={c.mem}>
                        {running ? (c.mem?.split(' / ')[0] ?? '') : ''}
                      </td>
                      <td className="actions">
                        {!running && !paused && (
                          <button
                            className="btn sm"
                            disabled={isBusy}
                            onClick={() => void act(c, 'start')}
                          >
                            {t.start}
                          </button>
                        )}
                        {running && (
                          <>
                            <button
                              className="btn sm"
                              disabled={!canShell}
                              title={canShell ? undefined : t.shellUnavailable}
                              onClick={() => openShell(c)}
                            >
                              {t.shell}
                            </button>
                            <button
                              className="btn sm"
                              disabled={isBusy}
                              onClick={() => void act(c, 'stop')}
                            >
                              {t.stop}
                            </button>
                            <button
                              className="btn sm"
                              disabled={isBusy}
                              onClick={() => void act(c, 'restart')}
                            >
                              {t.restart}
                            </button>
                            <button
                              className="btn sm"
                              disabled={isBusy}
                              onClick={() => void act(c, 'pause')}
                            >
                              {t.pause}
                            </button>
                          </>
                        )}
                        {paused && (
                          <button
                            className="btn sm"
                            disabled={isBusy}
                            onClick={() => void act(c, 'unpause')}
                          >
                            {t.unpause}
                          </button>
                        )}
                        <button className="btn sm" onClick={() => setView({ kind: 'logs', c })}>
                          {t.logs}
                        </button>
                        <button
                          className="btn sm ghost"
                          onClick={() => setView({ kind: 'inspect', title: c.name, ref: c.id })}
                        >
                          {t.inspect}
                        </button>
                        {running && (
                          <button
                            className="btn sm ghost danger"
                            disabled={isBusy}
                            onClick={() => void act(c, 'kill')}
                          >
                            {t.kill}
                          </button>
                        )}
                        <button
                          className="btn sm ghost danger"
                          disabled={isBusy}
                          onClick={() => void act(c, 'rm')}
                        >
                          {t.remove}
                        </button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
        </>
      )}

      {tab === 'images' && (
        <>
          <div className="row" style={{ marginBottom: 10 }}>
            <input
              className="input mono"
              style={{ maxWidth: 320 }}
              placeholder={t.pullPh}
              value={pullRef}
              aria-label={t.pull}
              onChange={(e) => setPullRef(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void pull()}
            />
            <button
              className="btn sm"
              disabled={!pullRef.trim() || busy.has('pull')}
              onClick={() => void pull()}
            >
              {busy.has('pull') ? fmt(t.pulling, '') : t.pull}
            </button>
          </div>
          {!imgs && !error && <div className="dim small">{t.loading}</div>}
          {imgs && !imgs.length && !error && <div className="dim small">{t.noImages}</div>}
          {imgs && !!imgs.length && !shownImgs.length && (
            <div className="dim small">{t.noMatch}</div>
          )}
          {!!shownImgs.length && (
            <table className="table dk-table">
              <thead>
                <tr>
                  <th>{t.image}</th>
                  <th>ID</th>
                  <th>{t.size}</th>
                  <th>{t.created}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {shownImgs.map((img) => {
                  const ref = img.repo !== '<none>' ? `${img.repo}:${img.tag}` : ''
                  return (
                    <tr key={img.id + img.repo + img.tag}>
                      <td className="mono small">{ref || '<none>'}</td>
                      <td className="mono small muted">{img.id.slice(0, 12)}</td>
                      <td className="small">{img.size}</td>
                      <td className="small muted">{img.age}</td>
                      <td className="actions">
                        <button
                          className="btn sm"
                          onClick={() => setView({ kind: 'run', image: ref || img.id })}
                        >
                          {t.runImage}
                        </button>
                        <button
                          className="btn sm ghost"
                          onClick={() =>
                            setView({ kind: 'inspect', title: ref || img.id, ref: ref || img.id })
                          }
                        >
                          {t.inspect}
                        </button>
                        <button
                          className="btn sm ghost danger"
                          disabled={busy.has(img.id)}
                          onClick={() => void removeImage(img)}
                        >
                          {t.remove}
                        </button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
        </>
      )}
    </Modal>
  )
}

function LogsView({
  load,
  back,
  noTail
}: {
  load(tail: number): Promise<string>
  back(): void
  noTail?: boolean
}): React.JSX.Element {
  const t = useT(S)
  const [tail, setTail] = useState(200)
  const [auto, setAuto] = useState(false)
  const [text, setText] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const fetchNow = useCallback(async () => {
    try {
      setText(await load(tail))
      setError(null)
    } catch (e) {
      setError(errMsg(e))
    }
    // load is recreated by the parent each render; tail is what matters here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tail])

  useEffect(() => {
    void fetchNow()
  }, [fetchNow])

  useEffect(() => {
    if (!auto) return
    const timer = setInterval(() => void fetchNow(), 3000)
    return () => clearInterval(timer)
  }, [auto, fetchNow])

  return (
    <>
      <div className="row" style={{ marginBottom: 10 }}>
        <button className="btn sm" onClick={back}>
          {t.back}
        </button>
        <span className="grow" />
        {!noTail && (
          <>
            <label className="small muted" htmlFor="dk-tail">
              {t.tail}
            </label>
            <select
              id="dk-tail"
              className="select"
              style={{ width: 'auto' }}
              value={tail}
              onChange={(e) => setTail(Number(e.target.value))}
            >
              {[100, 200, 1000, 5000].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
            <label className="row small" style={{ gap: 6 }}>
              <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
              {t.auto}
            </label>
          </>
        )}
        <button className="btn sm" onClick={() => void fetchNow()}>
          {t.refresh}
        </button>
      </div>
      {error && <div className="alert error small mono">{error}</div>}
      <pre className="dk-log mono">{text ?? t.loading}</pre>
    </>
  )
}

function RunForm({
  image,
  onCancel,
  onRun
}: {
  image: string
  onCancel(): void
  onRun(spec: DockerRunSpec): Promise<void>
}): React.JSX.Element {
  const t = useT(S)
  const [img, setImg] = useState(image)
  const [name, setName] = useState('')
  const [ports, setPorts] = useState('')
  const [env, setEnv] = useState('')
  const [vols, setVols] = useState('')
  const [restart, setRestart] = useState<NonNullable<DockerRunSpec['restart']>>('unless-stopped')
  const [command, setCommand] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async (): Promise<void> => {
    if (!img.trim()) return setError(t.needImage)
    setBusy(true)
    setError(null)
    try {
      await onRun({
        image: img.trim(),
        name: name.trim() || undefined,
        ports: lines(ports),
        env: lines(env),
        volumes: lines(vols),
        restart,
        command: command.trim() || undefined
      })
    } catch (e) {
      setError(errMsg(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      wide
      title={t.runTitle}
      onClose={onCancel}
      footer={
        <>
          <button className="btn" onClick={onCancel}>
            {t.cancel}
          </button>
          <button className="btn primary" disabled={busy} onClick={() => void submit()}>
            {busy ? t.loading : t.runImage}
          </button>
        </>
      }
    >
      <div className="grid-2">
        <Field label={t.image}>
          <input
            className="input mono"
            autoFocus
            placeholder="nginx:latest"
            value={img}
            onChange={(e) => setImg(e.target.value)}
          />
        </Field>
        <Field label={t.name}>
          <input
            className="input mono"
            placeholder="web"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
      </div>
      <div className="grid-2">
        <Field label={t.runPorts} hint={t.runPortsHint}>
          <textarea
            className="textarea"
            rows={3}
            placeholder="8080:80"
            value={ports}
            onChange={(e) => setPorts(e.target.value)}
          />
        </Field>
        <Field label={t.runEnv} hint={t.runEnvHint}>
          <textarea
            className="textarea"
            rows={3}
            placeholder="TZ=Asia/Jakarta"
            value={env}
            onChange={(e) => setEnv(e.target.value)}
          />
        </Field>
      </div>
      <Field label={t.runVolumes} hint={t.runVolumesHint}>
        <textarea
          className="textarea"
          rows={2}
          placeholder="/srv/web:/usr/share/nginx/html:ro"
          value={vols}
          onChange={(e) => setVols(e.target.value)}
        />
      </Field>
      <div className="grid-2">
        <Field label={t.runRestart}>
          <select
            className="select"
            value={restart}
            onChange={(e) => setRestart(e.target.value as typeof restart)}
          >
            {(['no', 'always', 'unless-stopped', 'on-failure'] as const).map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t.runCommand}>
          <input
            className="input mono"
            value={command}
            onChange={(e) => setCommand(e.target.value)}
          />
        </Field>
      </div>
      {error && <div className="alert error small mono">{error}</div>}
    </Modal>
  )
}
