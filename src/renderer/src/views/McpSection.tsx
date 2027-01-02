import { useEffect, useState } from 'react'
import type { McpStatus } from '../../../shared/api'
import { api, bridge, errMsg } from '../api'
import { useT } from '../i18n'
import { useStore } from '../store'
import { Check, Field } from '../components/ui'
import { confirmDialog } from '../lib'

const S = {
  id: {
    title: 'MCP server (agent AI)',
    intro:
      'Agent AI seperti Claude Code, Claude Desktop atau Cursor bisa memakai host di Termos: menjalankan perintah, melihat folder, membaca dan menulis file. Password dan key tidak pernah diberikan ke agent. Server hanya bisa diakses dari komputer ini.',
    running: 'Berjalan',
    stopped: 'Mati',
    start: 'Start',
    stop: 'Stop',
    port: 'Port',
    portHint: 'Hentikan server dulu untuk mengganti port.',
    confirm: 'Minta persetujuan sebelum agent menjalankan perintah atau menulis file',
    confirmHint:
      'Kalau dimatikan, agent bisa langsung menjalankan perintah apa pun di semua host SSH kamu.',
    confirmOffTitle: 'Matikan persetujuan?',
    confirmOffBody:
      'Agent AI akan bisa menjalankan perintah dan menimpa file di semua host tanpa bertanya dulu.',
    turnOff: 'Matikan',
    autoStart: 'Jalankan otomatis setiap vault dibuka',
    client: 'Pasang di',
    copy: 'Salin',
    copied: 'Disalin',
    show: 'Tampilkan token',
    hide: 'Sembunyikan token',
    regen: 'Buat token baru',
    regenTitle: 'Buat token baru?',
    regenBody: 'Agent yang sudah terpasang harus dikonfigurasi ulang dengan token baru.',
    regenOk: 'Buat baru',
    startFirst: 'Start server sekali untuk membuat token.',
    recent: 'Aktivitas terakhir',
    none: 'Belum ada panggilan.',
    time: 'Waktu',
    tool: 'Tool',
    host: 'Host',
    detail: 'Detail',
    ok: 'OK',
    failed: 'Gagal'
  },
  en: {
    title: 'MCP server (AI agents)',
    intro:
      'AI agents such as Claude Code, Claude Desktop or Cursor can use your Termos hosts: run commands, list folders, read and write files. Passwords and keys are never handed to the agent. The server is reachable from this computer only.',
    running: 'Running',
    stopped: 'Stopped',
    start: 'Start',
    stop: 'Stop',
    port: 'Port',
    portHint: 'Stop the server first to change the port.',
    confirm: 'Ask before the agent runs a command or writes a file',
    confirmHint: 'When off, the agent can run any command on all your SSH hosts right away.',
    confirmOffTitle: 'Turn off approval?',
    confirmOffBody:
      'AI agents will be able to run commands and overwrite files on every host without asking.',
    turnOff: 'Turn off',
    autoStart: 'Start automatically whenever the vault is unlocked',
    client: 'Set up in',
    copy: 'Copy',
    copied: 'Copied',
    show: 'Show token',
    hide: 'Hide token',
    regen: 'New token',
    regenTitle: 'Create a new token?',
    regenBody: 'Agents already set up must be reconfigured with the new token.',
    regenOk: 'Create',
    startFirst: 'Start the server once to create a token.',
    recent: 'Recent activity',
    none: 'No calls yet.',
    time: 'Time',
    tool: 'Tool',
    host: 'Host',
    detail: 'Detail',
    ok: 'OK',
    failed: 'Failed'
  }
}

type Client = 'claude-code' | 'json' | 'claude-desktop'

function snippet(client: Client, url: string, token: string): string {
  const auth = `Bearer ${token}`
  switch (client) {
    case 'claude-code':
      return `claude mcp add --transport http termos ${url} --header "Authorization: ${auth}"`
    case 'json':
      return JSON.stringify(
        { mcpServers: { termos: { type: 'http', url, headers: { Authorization: auth } } } },
        null,
        2
      )
    case 'claude-desktop':
      // Claude Desktop's config file only starts local programs; mcp-remote bridges to HTTP.
      // The header goes through env because spaces inside args break on Windows.
      return JSON.stringify(
        {
          mcpServers: {
            termos: {
              command: 'npx',
              args: ['-y', 'mcp-remote', url, '--header', 'Authorization:${TERMOS_AUTH}'],
              env: { TERMOS_AUTH: auth }
            }
          }
        },
        null,
        2
      )
  }
}

export function McpSection(): React.JSX.Element {
  const t = useT(S)
  const mcp = useStore((s) => s.data!.settings.mcp)
  const { toast } = useStore.getState()
  const [status, setStatus] = useState<McpStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [client, setClient] = useState<Client>('claude-code')
  const [reveal, setReveal] = useState(false)
  const [port, setPort] = useState(String(mcp.port))

  useEffect(() => {
    void api.mcpStatus().then(setStatus)
    return bridge.on('mcp:status', setStatus)
  }, [])
  useEffect(() => setPort(String(mcp.port)), [mcp.port])

  const running = !!status?.running
  const url = status?.url ?? `http://127.0.0.1:${mcp.port}/mcp`
  const set = (patch: Partial<typeof mcp>): void =>
    void api.updateSettings({ mcp: { ...mcp, ...patch } })

  const toggle = async (): Promise<void> => {
    setBusy(true)
    try {
      setStatus(await (running ? api.mcpStop() : api.mcpStart()))
    } catch (e) {
      toast(errMsg(e), 'error')
    } finally {
      setBusy(false)
    }
  }

  const copy = (text: string): void => {
    void navigator.clipboard.writeText(text)
    toast(t.copied)
  }

  const shown = snippet(client, url, reveal ? mcp.token : '•'.repeat(12))

  return (
    <>
      <div className="section-title">{t.title}</div>
      <p className="muted small">{t.intro}</p>
      <div className="row" style={{ alignItems: 'center', gap: 10, margin: '8px 0 12px' }}>
        <span className={`dot ${running ? 'running' : status?.error ? 'error' : ''}`} />
        <span>{running ? t.running : t.stopped}</span>
        {running && <code className="mono small">{url}</code>}
        <button
          className={`btn ${running ? '' : 'primary'}`}
          style={{ marginLeft: 'auto' }}
          disabled={busy}
          onClick={() => void toggle()}
        >
          {running ? t.stop : t.start}
        </button>
      </div>
      {status?.error && !running && <div className="side-error small">{status.error}</div>}

      <Field label={t.port} hint={running ? t.portHint : undefined}>
        <input
          className="input"
          style={{ maxWidth: 140 }}
          type="number"
          min={1024}
          max={65535}
          disabled={running}
          value={port}
          onChange={(e) => setPort(e.target.value)}
          onBlur={() => {
            const n = Number(port)
            if (Number.isInteger(n) && n >= 1024 && n <= 65535) set({ port: n })
            else setPort(String(mcp.port))
          }}
        />
      </Field>
      <Field label="" hint={t.confirmHint}>
        <Check
          label={t.confirm}
          checked={mcp.confirm}
          onChange={async (v) => {
            if (
              !v &&
              !(await confirmDialog(t.confirmOffTitle, t.confirmOffBody, {
                okLabel: t.turnOff,
                danger: true
              }))
            )
              return
            set({ confirm: v })
          }}
        />
      </Field>
      <Check label={t.autoStart} checked={mcp.autoStart} onChange={(v) => set({ autoStart: v })} />

      <Field label={t.client}>
        {mcp.token ? (
          <>
            <select
              className="select"
              style={{ maxWidth: 240, marginBottom: 8 }}
              value={client}
              onChange={(e) => setClient(e.target.value as Client)}
            >
              <option value="claude-code">Claude Code</option>
              <option value="claude-desktop">Claude Desktop</option>
              <option value="json">Cursor / .mcp.json</option>
            </select>
            <pre className="code-block">{shown}</pre>
            <div className="row" style={{ marginTop: 8, gap: 8 }}>
              <button className="btn sm" onClick={() => copy(snippet(client, url, mcp.token))}>
                {t.copy}
              </button>
              <button className="btn sm ghost" onClick={() => setReveal((r) => !r)}>
                {reveal ? t.hide : t.show}
              </button>
              <button
                className="btn sm ghost"
                onClick={async () => {
                  if (!(await confirmDialog(t.regenTitle, t.regenBody, { okLabel: t.regenOk })))
                    return
                  setStatus(await api.mcpRegenerateToken())
                }}
              >
                {t.regen}
              </button>
            </div>
          </>
        ) : (
          <p className="muted small">{t.startFirst}</p>
        )}
      </Field>

      <Field label={t.recent}>
        {status?.recent.length ? (
          <table className="table">
            <thead>
              <tr>
                <th>{t.time}</th>
                <th>{t.tool}</th>
                <th>{t.host}</th>
                <th>{t.detail}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {status.recent.map((c, i) => (
                <tr key={`${c.at}-${i}`}>
                  <td className="muted small">{new Date(c.at).toLocaleTimeString()}</td>
                  <td className="mono small">{c.tool}</td>
                  <td className="small">{c.host ?? ''}</td>
                  <td className="mono small" title={c.error ?? c.detail}>
                    {(c.detail ?? '').slice(0, 80)}
                  </td>
                  <td className="small" title={c.error}>
                    {c.ok ? t.ok : t.failed}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="muted small">{t.none}</p>
        )}
      </Field>
    </>
  )
}
