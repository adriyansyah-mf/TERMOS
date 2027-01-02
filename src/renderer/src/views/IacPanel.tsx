import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  IAC_TEMPLATES,
  isIacFile,
  iacTemplate,
  type IacCommand,
  type IacTemplateId,
  type IacTool
} from '../../../shared/iac'
import { tokenizeHcl } from '../../../shared/hcl'
import type { ProxmoxServer, PveResource } from '../../../shared/types'
import { api, bridge, errMsg } from '../api'
import { fmt, useT } from '../i18n'
import { useStore } from '../store'
import { confirmDialog, promptOne } from '../lib'

const S = {
  id: {
    noTool:
      'Terraform atau OpenTofu belum terpasang. Pasang salah satunya dan pastikan ada di PATH, lalu tekan Cek lagi.',
    recheck: 'Cek lagi',
    files: 'File',
    newFile: 'File baru',
    newFileHint: 'Nama file, berakhiran .tf atau .tfvars',
    badName: 'Nama file tidak valid',
    deleteFile: 'Hapus file',
    deleteConfirm: 'Hapus %s dari workspace?',
    remove: 'Hapus',
    save: 'Simpan',
    saved: 'Tersimpan',
    unsaved: 'Belum disimpan',
    insert: 'Sisipkan contoh…',
    clone: 'VM dari template (clone)',
    empty: 'VM kosong (boot dari ISO)',
    lxc: 'Container LXC',
    init: 'Init',
    validate: 'Validate',
    format: 'Format',
    plan: 'Plan',
    apply: 'Apply',
    destroy: 'Destroy',
    cancel: 'Batal',
    folder: 'Buka folder',
    running: 'Menjalankan %s…',
    finished: '%s selesai',
    failed: '%s gagal',
    applyTitle: 'Apply plan',
    applyConfirm:
      'Terapkan plan terakhir ke "%s"? VM dan resource yang ada di plan akan dibuat, diubah atau dihapus.',
    destroyTitle: 'Destroy',
    destroyConfirm:
      'Hapus SEMUA resource yang dikelola kode ini di "%s"? VM beserta disknya akan hilang.',
    needPlan: 'Apply memakai hasil plan terakhir. Jalankan Plan dulu setelah mengubah kode.',
    output: 'Output',
    clear: 'Bersihkan',
    empty_out: 'Belum ada output. Mulai dengan Init, lalu Plan.',
    hint: 'Kredensial server ini dikirim ke provider lewat environment, tidak ditulis ke file. State Terraform disimpan tidak terenkripsi di folder workspace.'
  },
  en: {
    noTool:
      'Terraform or OpenTofu is not installed. Install one of them, make sure it is on your PATH, then press Check again.',
    recheck: 'Check again',
    files: 'Files',
    newFile: 'New file',
    newFileHint: 'File name, ending in .tf or .tfvars',
    badName: 'Invalid file name',
    deleteFile: 'Delete file',
    deleteConfirm: 'Delete %s from the workspace?',
    remove: 'Delete',
    save: 'Save',
    saved: 'Saved',
    unsaved: 'Unsaved changes',
    insert: 'Insert example…',
    clone: 'VM from a template (clone)',
    empty: 'Empty VM (boot from ISO)',
    lxc: 'LXC container',
    init: 'Init',
    validate: 'Validate',
    format: 'Format',
    plan: 'Plan',
    apply: 'Apply',
    destroy: 'Destroy',
    cancel: 'Cancel',
    folder: 'Open folder',
    running: 'Running %s…',
    finished: '%s finished',
    failed: '%s failed',
    applyTitle: 'Apply plan',
    applyConfirm:
      'Apply the last plan to "%s"? VMs and other resources in the plan will be created, changed or deleted.',
    destroyTitle: 'Destroy',
    destroyConfirm:
      'Delete EVERY resource managed by this code on "%s"? VMs and their disks will be gone.',
    needPlan: 'Apply uses the last plan. Run Plan again after changing the code.',
    output: 'Output',
    clear: 'Clear',
    empty_out: 'No output yet. Start with Init, then Plan.',
    hint: "This server's credentials reach the provider through the environment and are never written to a file. Terraform state is stored unencrypted in the workspace folder."
  }
}

const OUT_LIMIT = 300_000

export function IacPanel({ server }: { server: ProxmoxServer }): React.JSX.Element {
  const t = useT(S)
  const toast = useStore((s) => s.toast)
  const id = server.id
  const [tool, setTool] = useState<IacTool | null>(null)
  const [files, setFiles] = useState<string[]>([])
  const [cur, setCur] = useState('main.tf')
  const [text, setText] = useState('')
  const [disk, setDisk] = useState('')
  const [out, setOut] = useState('')
  const [busy, setBusy] = useState<IacCommand | null>(null)
  const [hasPlan, setHasPlan] = useState(false)
  const [res, setRes] = useState<PveResource[]>([])
  const gutter = useRef<HTMLPreElement>(null)
  const hl = useRef<HTMLPreElement>(null)
  const outRef = useRef<HTMLPreElement>(null)
  const tokens = useMemo(() => tokenizeHcl(text), [text])
  const curRef = useRef(cur)
  curRef.current = cur

  const dirty = text !== disk

  const refreshState = useCallback(async () => {
    const s = await api.iacState(id)
    setHasPlan(s.hasPlan)
    setBusy((b) => (s.running ? b : null))
  }, [id])

  const openFile = useCallback(
    async (name: string) => {
      try {
        const body = await api.iacRead(id, name)
        setCur(name)
        setText(body)
        setDisk(body)
      } catch (e) {
        toast(errMsg(e), 'error')
      }
    },
    [id, toast]
  )

  const loadFiles = useCallback(
    async (select?: string) => {
      const list = await api.iacFiles(id)
      setFiles(list)
      await openFile(select && list.includes(select) ? select : (list[0] ?? 'main.tf'))
    },
    [id, openFile]
  )

  useEffect(() => {
    void api.iacTool().then(setTool)
    void loadFiles().catch((e) => toast(errMsg(e), 'error'))
    void refreshState()
    api
      .pveResources(id)
      .then(setRes)
      .catch(() => {})
  }, [id, loadFiles, refreshState, toast])

  useEffect(() => {
    return bridge.on('iac:output', (o) => {
      if (o.serverId !== id) return
      if (o.chunk) setOut((prev) => (prev + o.chunk).slice(-OUT_LIMIT))
      if (!o.done) return
      setBusy(null)
      const name = S[useStore.getState().lang][o.code === 0 ? 'finished' : 'failed']
      toast(fmt(name, o.cmd), o.code === 0 ? undefined : 'error')
      void refreshState()
      if (o.cmd === 'fmt' && o.code === 0) void loadFiles(curRef.current)
    })
  }, [id, refreshState, loadFiles, toast])

  useEffect(() => {
    if (outRef.current) outRef.current.scrollTop = outRef.current.scrollHeight
  }, [out])

  const save = async (): Promise<void> => {
    try {
      await api.iacWrite(id, cur, text)
      setDisk(text)
      setHasPlan(false)
    } catch (e) {
      toast(errMsg(e), 'error')
    }
  }

  const run = async (cmd: IacCommand): Promise<void> => {
    if (cmd === 'apply') {
      if (!(await confirmDialog(t.applyTitle, fmt(t.applyConfirm, server.label)))) return
    }
    if (cmd === 'destroy') {
      if (
        !(await confirmDialog(t.destroyTitle, fmt(t.destroyConfirm, server.label), {
          danger: true,
          okLabel: t.destroy
        }))
      )
        return
    }
    try {
      if (dirty) await save()
      setBusy(cmd)
      setOut((o) => `${o}${o ? '\n' : ''}$ ${tool?.bin} ${cmd}\n`)
      await api.iacRun(id, cmd)
    } catch (e) {
      setBusy(null)
      toast(errMsg(e), 'error')
    }
  }

  const insert = (tpl: IacTemplateId): void => {
    const node = res.find((r) => r.type === 'node')?.node ?? 'pve'
    const template = res.find((r) => r.type === 'qemu' && r.template && r.node === node)
    const storage = res.find(
      (r) =>
        r.type === 'storage' &&
        r.node === node &&
        ((r as PveResource & { content?: string }).content ?? '').includes('images')
    ) as (PveResource & { storage?: string }) | undefined
    const block = iacTemplate(tpl, {
      node,
      templateVmid: template?.vmid,
      datastore: storage?.storage
    })
    setText((cur) => cur.replace(/\s*$/, '') + '\n\n' + block)
  }

  const addFile = async (): Promise<void> => {
    const name = await promptOne(t.newFile, t.newFileHint, 'variables.tf')
    if (!name) return
    if (!isIacFile(name)) return toast(t.badName, 'error')
    try {
      if (!files.includes(name)) await api.iacWrite(id, name, '')
      await loadFiles(name)
    } catch (e) {
      toast(errMsg(e), 'error')
    }
  }

  const removeFile = async (): Promise<void> => {
    if (
      !(await confirmDialog(t.deleteFile, fmt(t.deleteConfirm, cur), {
        danger: true,
        okLabel: t.remove
      }))
    )
      return
    try {
      await api.iacDelete(id, cur)
      await loadFiles()
    } catch (e) {
      toast(errMsg(e), 'error')
    }
  }

  const onKey = (e: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.key === 'Tab') {
      e.preventDefault()
      const el = e.currentTarget
      el.setRangeText('  ', el.selectionStart, el.selectionEnd, 'end')
      setText(el.value)
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault()
      void save()
    }
  }

  if (tool && !tool.bin)
    return (
      <div className="alert warn small">
        <div>{t.noTool}</div>
        <div style={{ marginTop: 8 }}>
          <button className="btn sm" onClick={() => void api.iacTool(true).then(setTool)}>
            {t.recheck}
          </button>
        </div>
      </div>
    )

  const lines = Array.from({ length: text.split('\n').length }, (_, i) => i + 1).join('\n')
  const locked = busy !== null

  return (
    <div className="iac">
      <div className="row iac-bar">
        <button className="btn sm" disabled={locked} onClick={() => void run('init')}>
          {t.init}
        </button>
        <button className="btn sm" disabled={locked} onClick={() => void run('validate')}>
          {t.validate}
        </button>
        <button className="btn sm" disabled={locked} onClick={() => void run('fmt')}>
          {t.format}
        </button>
        <button className="btn sm" disabled={locked} onClick={() => void run('plan')}>
          {t.plan}
        </button>
        <button
          className="btn sm primary"
          disabled={locked || !hasPlan || dirty}
          title={hasPlan && !dirty ? undefined : t.needPlan}
          onClick={() => void run('apply')}
        >
          {t.apply}
        </button>
        <button className="btn sm danger" disabled={locked} onClick={() => void run('destroy')}>
          {t.destroy}
        </button>
        {locked && (
          <>
            <button className="btn sm" onClick={() => void api.iacCancel(id)}>
              {t.cancel}
            </button>
            <span className="muted small">{fmt(t.running, busy ?? '')}</span>
          </>
        )}
        <span className="grow" />
        <span className="muted small">{tool?.version}</span>
        <button className="btn sm ghost" onClick={() => void api.iacOpenFolder(id)}>
          {t.folder}
        </button>
      </div>

      <div className="row iac-bar">
        <span className="muted small">{t.files}</span>
        {files.map((f) => (
          <button
            key={f}
            className={'btn sm mono' + (f === cur ? ' on' : '')}
            aria-pressed={f === cur}
            onClick={async () => {
              if (dirty) await save()
              void openFile(f)
            }}
          >
            {f}
          </button>
        ))}
        <button className="btn sm ghost" onClick={() => void addFile()}>
          +
        </button>
        <span className="grow" />
        <select
          className="select"
          style={{ width: 'auto' }}
          value=""
          aria-label={t.insert}
          onChange={(e) => {
            if (e.target.value) insert(e.target.value as IacTemplateId)
          }}
        >
          <option value="">{t.insert}</option>
          {IAC_TEMPLATES.map((k) => (
            <option key={k} value={k}>
              {t[k]}
            </option>
          ))}
        </select>
        {files.length > 1 && (
          <button className="btn sm ghost danger" onClick={() => void removeFile()}>
            {t.deleteFile}
          </button>
        )}
        <span className="muted small">{dirty ? t.unsaved : t.saved}</span>
        <button className="btn sm" disabled={!dirty} onClick={() => void save()}>
          {t.save}
        </button>
      </div>

      <div className="iac-editor">
        <pre className="iac-gutter mono" ref={gutter} aria-hidden>
          {lines}
        </pre>
        <div className="iac-code">
          <pre className="iac-hl iac-pre mono" ref={hl} aria-hidden>
            {tokens.map((tk, i) => (
              <span key={i} className={`hl-${tk.k}`}>
                {tk.s}
              </span>
            ))}
            {'\n'}
          </pre>
          <textarea
            className="iac-text iac-pre mono"
            spellCheck={false}
            wrap="off"
            aria-label={cur}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKey}
            onScroll={(e) => {
              const { scrollTop, scrollLeft } = e.currentTarget
              if (gutter.current) gutter.current.scrollTop = scrollTop
              if (hl.current) {
                hl.current.scrollTop = scrollTop
                hl.current.scrollLeft = scrollLeft
              }
            }}
          />
        </div>
      </div>

      <div className="row" style={{ margin: '12px 0 6px' }}>
        <span className="cell-title">{t.output}</span>
        <span className="grow" />
        <button className="btn sm ghost" onClick={() => setOut('')}>
          {t.clear}
        </button>
      </div>
      <pre className="iac-out mono" ref={outRef} aria-live="polite">
        {out || t.empty_out}
      </pre>
      <div className="muted small" style={{ marginTop: 8 }}>
        {t.hint}
      </div>
    </div>
  )
}
