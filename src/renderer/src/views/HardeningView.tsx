import { Fragment, useEffect, useMemo, useState } from 'react'
import { baselineProfile, newStep } from '../../../shared/hardening'
import { newId } from '../../../shared/merge'
import type {
  HardeningProfile,
  HardeningResult,
  HardeningState,
  HardeningStep,
  HardeningStepResult,
  Host
} from '../../../shared/types'
import { api, bridge, errMsg } from '../api'
import { fmt, useT } from '../i18n'
import { confirmDialog } from '../lib'
import { useStore } from '../store'
import { Field } from '../components/ui'

const S = {
  id: {
    title: 'Hardening',
    intro:
      'Checklist hardening server. Tiap langkah punya perintah cek (exit 0 = sudah beres) dan perintah apply. Profil dan hasil cek disimpan di vault dan ikut sync.',
    profiles: 'Profil',
    newProfile: 'Profil baru',
    addBaseline: 'Tambah contoh Linux baseline',
    noProfiles: 'Belum ada profil. Mulai dari contoh Linux baseline, lalu sesuaikan perintahnya.',
    edit: 'Edit',
    done: 'Selesai edit',
    label: 'Nama profil',
    description: 'Keterangan',
    steps: 'Langkah',
    stepTitle: 'Judul',
    check: 'Perintah cek (exit 0 = sudah dilakukan)',
    apply: 'Perintah apply (kosongkan untuk langkah cek saja)',
    root: 'Jalankan sebagai root (pakai sudo kalau user bukan root)',
    addStep: 'Tambah langkah',
    up: 'Naik',
    down: 'Turun',
    removeStep: 'Hapus langkah',
    save: 'Simpan',
    saved: 'Profil disimpan',
    removeProfile: 'Hapus profil',
    removeProfileConfirm: 'Hapus profil "%s" beserta hasil ceknya di semua host?',
    remove: 'Hapus',
    hosts: 'Host',
    filter: 'Cari host…',
    noHosts: 'Belum ada host SSH.',
    neverChecked: 'belum dicek',
    passed: '%s dari %s beres',
    checkedAt: 'dicek %s',
    checkAll: 'Cek',
    harden: 'Mulai auto hardening',
    applyOne: 'Apply',
    recheck: 'Cek ulang',
    running: 'berjalan…',
    applying: 'menerapkan…',
    checking: 'mengecek…',
    pass: 'beres',
    fail: 'belum',
    error: 'error',
    manual: 'manual',
    output: 'Output',
    hardenTitle: 'Auto hardening',
    hardenConfirm:
      'Terapkan langkah yang belum beres di %s?\n\n%s\n\nPerintah dijalankan satu per satu dan berhenti di langkah pertama yang gagal. Baca perintahnya dulu: perubahan SSH dan firewall bisa memutus akses.',
    nothing: 'Semua langkah sudah beres di host ini.',
    applyTitle: 'Apply langkah',
    applyConfirm: 'Jalankan perintah apply "%s" di %s?',
    doneToast: '%s: %s dari %s langkah beres',
    needSave: 'Simpan profil dulu sebelum menjalankannya.',
    sudoHint:
      'Langkah root memakai sudo bila user login bukan root. Password host yang tersimpan dikirim ke sudo lewat stdin; tanpa password tersimpan, sudo harus NOPASSWD.'
  },
  en: {
    title: 'Hardening',
    intro:
      'Server hardening checklists. Each step has a check command (exit 0 = already done) and an apply command. Profiles and results are stored in the vault and synced.',
    profiles: 'Profiles',
    newProfile: 'New profile',
    addBaseline: 'Add the Linux baseline example',
    noProfiles: 'No profiles yet. Start from the Linux baseline example, then adjust the commands.',
    edit: 'Edit',
    done: 'Done editing',
    label: 'Profile name',
    description: 'Description',
    steps: 'Steps',
    stepTitle: 'Title',
    check: 'Check command (exit 0 = already done)',
    apply: 'Apply command (leave empty for a check-only step)',
    root: 'Run as root (through sudo when the user is not root)',
    addStep: 'Add step',
    up: 'Up',
    down: 'Down',
    removeStep: 'Remove step',
    save: 'Save',
    saved: 'Profile saved',
    removeProfile: 'Delete profile',
    removeProfileConfirm: 'Delete profile "%s" and its results on every host?',
    remove: 'Delete',
    hosts: 'Hosts',
    filter: 'Search hosts…',
    noHosts: 'No SSH hosts yet.',
    neverChecked: 'not checked yet',
    passed: '%s of %s done',
    checkedAt: 'checked %s',
    checkAll: 'Check',
    harden: 'Start auto hardening',
    applyOne: 'Apply',
    recheck: 'Re-check',
    running: 'running…',
    applying: 'applying…',
    checking: 'checking…',
    pass: 'done',
    fail: 'not done',
    error: 'error',
    manual: 'manual',
    output: 'Output',
    hardenTitle: 'Auto hardening',
    hardenConfirm:
      'Apply the steps that are not done yet on %s?\n\n%s\n\nCommands run one by one and stop at the first step that fails. Read them first: SSH and firewall changes can cut off access.',
    nothing: 'Every step is already done on this host.',
    applyTitle: 'Apply step',
    applyConfirm: 'Run the apply command of "%s" on %s?',
    doneToast: '%s: %s of %s steps done',
    needSave: 'Save the profile before running it.',
    sudoHint:
      "Root steps use sudo when the login user is not root. The host's saved password is sent to sudo on stdin; without a saved password, sudo must be NOPASSWD."
  }
}

const STATE_DOT: Record<HardeningState, string> = {
  pass: 'dot running',
  fail: 'dot error',
  error: 'dot error',
  manual: 'dot paused'
}

function StepEditor({
  step,
  index,
  count,
  onChange,
  onMove,
  onRemove
}: {
  step: HardeningStep
  index: number
  count: number
  onChange(s: HardeningStep): void
  onMove(delta: number): void
  onRemove(): void
}): React.JSX.Element {
  const t = useT(S)
  return (
    <div className="hd-step-edit">
      <div className="row">
        <span className="muted small mono">{index + 1}</span>
        <input
          className="input grow"
          placeholder={t.stepTitle}
          aria-label={t.stepTitle}
          value={step.title}
          onChange={(e) => onChange({ ...step, title: e.target.value })}
        />
        <button className="btn sm ghost" disabled={index === 0} onClick={() => onMove(-1)}>
          {t.up}
        </button>
        <button className="btn sm ghost" disabled={index === count - 1} onClick={() => onMove(1)}>
          {t.down}
        </button>
        <button className="btn sm ghost danger" onClick={onRemove}>
          {t.removeStep}
        </button>
      </div>
      <input
        className="input small"
        placeholder={t.description}
        aria-label={t.description}
        value={step.description ?? ''}
        onChange={(e) => onChange({ ...step, description: e.target.value || undefined })}
      />
      <Field label={t.check}>
        <textarea
          className="textarea"
          rows={2}
          spellCheck={false}
          value={step.check}
          onChange={(e) => onChange({ ...step, check: e.target.value })}
        />
      </Field>
      <Field label={t.apply}>
        <textarea
          className="textarea"
          rows={4}
          spellCheck={false}
          value={step.apply ?? ''}
          onChange={(e) => onChange({ ...step, apply: e.target.value })}
        />
      </Field>
      <label className="row small" style={{ gap: 6 }}>
        <input
          type="checkbox"
          checked={!!step.root}
          onChange={(e) => onChange({ ...step, root: e.target.checked })}
        />
        {t.root}
      </label>
    </div>
  )
}

function ProfileEditor({
  profile,
  onDone
}: {
  profile: HardeningProfile
  onDone(): void
}): React.JSX.Element {
  const t = useT(S)
  const toast = useStore((s) => s.toast)
  const [p, setP] = useState(profile)
  const setStep = (i: number, s: HardeningStep): void =>
    setP({ ...p, steps: p.steps.map((x, j) => (j === i ? s : x)) })
  const move = (i: number, d: number): void => {
    const steps = [...p.steps]
    const [s] = steps.splice(i, 1)
    steps.splice(i + d, 0, s)
    setP({ ...p, steps })
  }
  const save = async (): Promise<void> => {
    try {
      await api.upsert('hardeningProfiles', {
        ...p,
        label: p.label.trim() || 'Profile',
        steps: p.steps.filter((s) => s.title.trim() || s.check.trim())
      })
      toast(t.saved)
      onDone()
    } catch (e) {
      toast(errMsg(e), 'error')
    }
  }
  return (
    <div className="hd-editor">
      <div className="grid-2">
        <Field label={t.label}>
          <input
            className="input"
            autoFocus
            value={p.label}
            onChange={(e) => setP({ ...p, label: e.target.value })}
          />
        </Field>
        <Field label={t.description}>
          <input
            className="input"
            value={p.description ?? ''}
            onChange={(e) => setP({ ...p, description: e.target.value || undefined })}
          />
        </Field>
      </div>
      <div className="cell-title" style={{ margin: '6px 0' }}>
        {t.steps}
      </div>
      {p.steps.map((s, i) => (
        <StepEditor
          key={s.id}
          step={s}
          index={i}
          count={p.steps.length}
          onChange={(x) => setStep(i, x)}
          onMove={(d) => move(i, d)}
          onRemove={() => setP({ ...p, steps: p.steps.filter((_, j) => j !== i) })}
        />
      ))}
      <div className="row" style={{ marginTop: 10 }}>
        <button className="btn sm" onClick={() => setP({ ...p, steps: [...p.steps, newStep()] })}>
          {t.addStep}
        </button>
        <span className="grow" />
        <button className="btn sm" onClick={onDone}>
          {t.done}
        </button>
        <button className="btn sm primary" onClick={() => void save()}>
          {t.save}
        </button>
      </div>
    </div>
  )
}

type Live = Record<string, 'check' | 'apply'>

function HostRow({
  host,
  profile,
  result,
  live,
  busy
}: {
  host: Host
  profile: HardeningProfile
  result?: HardeningResult
  live: Live
  busy: boolean
}): React.JSX.Element {
  const t = useT(S)
  const toast = useStore((s) => s.toast)
  const [open, setOpen] = useState(false)
  const [shown, setShown] = useState<string | null>(null)
  const results = result?.steps ?? {}
  const done = profile.steps.filter((s) => results[s.id]?.state === 'pass').length
  const total = profile.steps.length
  const pending = profile.steps.filter((s) => results[s.id]?.state !== 'pass')

  const report = (r: HardeningResult): void => {
    const n = profile.steps.filter((s) => r.steps[s.id]?.state === 'pass').length
    toast(fmt(t.doneToast, host.label, String(n), String(total)), n === total ? undefined : 'error')
  }

  const run = async (kind: 'check' | 'apply', stepIds?: string[]): Promise<void> => {
    setOpen(true)
    try {
      const r =
        kind === 'check'
          ? await api.hardeningCheck(host.id, profile.id, stepIds)
          : await api.hardeningApply(host.id, profile.id, stepIds)
      report(r)
    } catch (e) {
      toast(errMsg(e), 'error')
    }
  }

  const harden = async (): Promise<void> => {
    // Unknown steps count as pending: apply re-checks each one before changing anything.
    if (result && !pending.length) return toast(t.nothing)
    const list = pending.map(
      (s, i) => `${i + 1}. ${s.title}${s.apply?.trim() ? '' : ` (${t.manual})`}`
    )
    const ok = await confirmDialog(
      t.hardenTitle,
      <div style={{ whiteSpace: 'pre-wrap' }}>
        {fmt(t.hardenConfirm, host.label, list.join('\n'))}
      </div>,
      { danger: true, okLabel: t.harden }
    )
    if (ok) await run('apply')
  }

  const applyOne = async (s: HardeningStep): Promise<void> => {
    const ok = await confirmDialog(
      t.applyTitle,
      <>
        <div>{fmt(t.applyConfirm, s.title, host.label)}</div>
        <pre className="hd-cmd mono">{s.apply}</pre>
      </>,
      { danger: true, okLabel: t.applyOne }
    )
    if (ok) await run('apply', [s.id])
  }

  const stateLabel = (r?: HardeningStepResult): string => (r ? t[r.state] : t.neverChecked)

  return (
    <>
      <tr>
        <td>
          <button className="pve-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
            <span aria-hidden>{open ? '▾' : '▸'}</span>
            <span className="cell-title">{host.label}</span>
          </button>
          <div className="muted small mono">{host.address}</div>
        </td>
        <td style={{ minWidth: 160 }}>
          {result ? (
            <>
              <div
                className="meter-bar"
                role="meter"
                aria-valuenow={done}
                aria-valuemin={0}
                aria-valuemax={total}
                aria-label={fmt(t.passed, String(done), String(total))}
              >
                <i style={{ width: total ? `${(done / total) * 100}%` : 0 }} />
              </div>
              <div className="small muted" style={{ marginTop: 4 }}>
                {fmt(t.passed, String(done), String(total))}
                {result.checkedAt &&
                  ' · ' + fmt(t.checkedAt, new Date(result.checkedAt).toLocaleString())}
              </div>
            </>
          ) : (
            <span className="muted small">{t.neverChecked}</span>
          )}
        </td>
        <td className="actions">
          {busy && <span className="muted small">{t.running} </span>}
          <button className="btn sm" disabled={busy} onClick={() => void run('check')}>
            {t.checkAll}
          </button>
          <button className="btn sm primary" disabled={busy} onClick={() => void harden()}>
            {t.harden}
          </button>
        </td>
      </tr>
      {open && (
        <tr>
          <td colSpan={3} className="pve-sub">
            <ol className="hd-checklist">
              {profile.steps.map((s) => {
                const r = results[s.id]
                const phase = live[s.id]
                return (
                  <li key={s.id}>
                    <div className="row">
                      <span className={r ? STATE_DOT[r.state] : 'dot'} aria-hidden />
                      <span className="grow">
                        <span className="cell-title">{s.title}</span>
                        {s.description && <div className="muted small">{s.description}</div>}
                      </span>
                      <span className="small muted">
                        {phase === 'apply'
                          ? t.applying
                          : phase === 'check'
                            ? t.checking
                            : stateLabel(r)}
                        {r?.appliedAt && r.state === 'pass' ? ' · Termos' : ''}
                      </span>
                      {r?.output && (
                        <button
                          className={'btn sm ghost' + (shown === s.id ? ' on' : '')}
                          aria-pressed={shown === s.id}
                          onClick={() => setShown(shown === s.id ? null : s.id)}
                        >
                          {t.output}
                        </button>
                      )}
                      <button
                        className="btn sm ghost"
                        disabled={busy}
                        onClick={() => void run('check', [s.id])}
                      >
                        {t.recheck}
                      </button>
                      {s.apply?.trim() && r?.state !== 'pass' && (
                        <button className="btn sm" disabled={busy} onClick={() => void applyOne(s)}>
                          {t.applyOne}
                        </button>
                      )}
                    </div>
                    {shown === s.id && r?.output && <pre className="hd-cmd mono">{r.output}</pre>}
                  </li>
                )
              })}
            </ol>
          </td>
        </tr>
      )}
    </>
  )
}

export function HardeningView(): React.JSX.Element {
  const t = useT(S)
  const toast = useStore((s) => s.toast)
  const profiles = useStore((s) => s.data?.hardeningProfiles ?? [])
  const results = useStore((s) => s.data?.hardeningResults ?? [])
  const allHosts = useStore((s) => s.data?.hosts ?? [])
  const [active, setActive] = useState<string | null>(null)
  const [editing, setEditing] = useState<HardeningProfile | null>(null)
  const [q, setQ] = useState('')
  const [live, setLive] = useState<Record<string, Live>>({})
  const [busy, setBusy] = useState<Set<string>>(new Set())
  const profile = profiles.find((p) => p.id === active) ?? profiles[0]

  useEffect(
    () =>
      bridge.on('hardening:progress', (p) => {
        setBusy((b) => new Set(b).add(p.hostId))
        setLive((l) => {
          const h = { ...(l[p.hostId] ?? {}) }
          if (p.phase === 'done') delete h[p.stepId]
          else h[p.stepId] = p.phase
          return { ...l, [p.hostId]: h }
        })
      }),
    []
  )

  // A run ends when its call returns; the store reload after the vault write follows.
  useEffect(() => {
    if (!busy.size) return
    const timer = setInterval(async () => {
      for (const id of busy) {
        if (!(await api.hardeningRunning(id)))
          setBusy((b) => {
            const n = new Set(b)
            n.delete(id)
            return n
          })
      }
    }, 1000)
    return () => clearInterval(timer)
  }, [busy])

  const hosts = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return allHosts
      .filter((h) => h.protocol === 'ssh')
      .filter(
        (h) =>
          !needle ||
          h.label.toLowerCase().includes(needle) ||
          h.address.toLowerCase().includes(needle) ||
          h.tags.some((x) => x.toLowerCase().includes(needle))
      )
      .sort((a, b) => a.label.localeCompare(b.label))
  }, [allHosts, q])

  const create = (base?: ReturnType<typeof baselineProfile>): void => {
    const p: HardeningProfile = {
      id: newId(),
      updatedAt: 0,
      ...(base ?? { label: '', steps: [newStep()] })
    }
    if (base) {
      void api.upsert('hardeningProfiles', p).then(() => setActive(p.id))
    } else setEditing(p)
  }

  const removeProfile = async (p: HardeningProfile): Promise<void> => {
    if (
      !(await confirmDialog(t.removeProfile, fmt(t.removeProfileConfirm, p.label), {
        danger: true,
        okLabel: t.remove
      }))
    )
      return
    try {
      for (const r of results.filter((x) => x.profileId === p.id))
        await api.remove('hardeningResults', r.id)
      await api.remove('hardeningProfiles', p.id)
      setActive(null)
    } catch (e) {
      toast(errMsg(e), 'error')
    }
  }

  return (
    <div className="view">
      <div className="view-head">
        <h1>{t.title}</h1>
        <span className="grow" />
        <button className="btn" onClick={() => create(baselineProfile())}>
          {t.addBaseline}
        </button>
        <button className="btn primary" onClick={() => create()}>
          {t.newProfile}
        </button>
      </div>
      <p className="muted small" style={{ marginTop: 0 }}>
        {t.intro}
      </p>

      {editing ? (
        <ProfileEditor
          key={editing.id}
          profile={editing}
          onDone={() => {
            setActive(editing.id)
            setEditing(null)
          }}
        />
      ) : !profile ? (
        <div className="empty">
          <p>{t.noProfiles}</p>
          <button className="btn primary" onClick={() => create(baselineProfile())}>
            {t.addBaseline}
          </button>
        </div>
      ) : (
        <>
          <div className="row" style={{ marginBottom: 12, flexWrap: 'wrap' }}>
            <span className="muted small">{t.profiles}</span>
            {profiles.map((p) => (
              <button
                key={p.id}
                className={'btn sm' + (p.id === profile.id ? ' on' : '')}
                aria-pressed={p.id === profile.id}
                onClick={() => setActive(p.id)}
              >
                {p.label}
              </button>
            ))}
            <span className="grow" />
            <button className="btn sm" onClick={() => setEditing(profile)}>
              {t.edit}
            </button>
            <button className="btn sm ghost danger" onClick={() => void removeProfile(profile)}>
              {t.removeProfile}
            </button>
          </div>
          {profile.description && <p className="small">{profile.description}</p>}

          <div className="row" style={{ marginBottom: 10 }}>
            <input
              className="input search"
              placeholder={t.filter}
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </div>
          {!hosts.length ? (
            <div className="dim small">{t.noHosts}</div>
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>{t.hosts}</th>
                  <th>{t.steps}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {hosts.map((h) => (
                  <Fragment key={h.id}>
                    <HostRow
                      host={h}
                      profile={profile}
                      result={results.find((r) => r.hostId === h.id && r.profileId === profile.id)}
                      live={live[h.id] ?? {}}
                      busy={busy.has(h.id)}
                    />
                  </Fragment>
                ))}
              </tbody>
            </table>
          )}
          <p className="muted small" style={{ marginTop: 10 }}>
            {t.sudoHint}
          </p>
        </>
      )}
    </div>
  )
}
