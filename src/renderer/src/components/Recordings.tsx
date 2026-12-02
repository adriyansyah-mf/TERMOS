import { Terminal } from '@xterm/xterm'
import { useEffect, useRef, useState } from 'react'
import type { RecordingInfo } from '../../../shared/types'
import { api, errMsg } from '../api'
import { useT } from '../i18n'
import { confirmDialog, formatBytes, timeAgo } from '../lib'
import { useStore } from '../store'
import { themeFor } from '../themes'
import { Modal } from './ui'

const S = {
  id: {
    title: 'Rekaman sesi',
    empty: 'Belum ada rekaman. Mulai dari tombol Rec di toolbar terminal.',
    play: 'Putar',
    reveal: 'Buka folder',
    remove: 'Hapus',
    removeConfirm: 'Hapus rekaman %s?',
    close: 'Tutup',
    pause: 'Jeda',
    resume: 'Lanjut',
    restart: 'Ulang',
    speed: 'Kecepatan',
    hint: 'Format asciinema (.cast): bisa juga diputar dengan `asciinema play`.'
  },
  en: {
    title: 'Session recordings',
    empty: 'No recordings yet. Start one with the Rec button in the terminal toolbar.',
    play: 'Play',
    reveal: 'Show in folder',
    remove: 'Delete',
    removeConfirm: 'Delete recording %s?',
    close: 'Close',
    pause: 'Pause',
    resume: 'Resume',
    restart: 'Restart',
    speed: 'Speed',
    hint: 'asciinema format (.cast): it also plays with `asciinema play`.'
  }
}

type CastEvent = [number, string, string]

function parseCast(text: string): { width: number; height: number; events: CastEvent[] } {
  const lines = text.split('\n').filter(Boolean)
  const head = JSON.parse(lines[0] ?? '{}') as { width?: number; height?: number }
  const events: CastEvent[] = []
  for (const l of lines.slice(1)) {
    try {
      const e = JSON.parse(l) as CastEvent
      if (Array.isArray(e) && typeof e[0] === 'number') events.push(e)
    } catch {
      /* a truncated last line from an unclean stop */
    }
  }
  return { width: head.width ?? 100, height: head.height ?? 30, events }
}

/** Idle gaps longer than this are shortened, like `asciinema play -i 2`. */
const MAX_IDLE = 2

function Player({ rec, onClose }: { rec: RecordingInfo; onClose(): void }): React.JSX.Element {
  const t = useT(S)
  const box = useRef<HTMLDivElement>(null)
  const theme = useStore((s) => s.data?.settings.theme)
  const [paused, setPaused] = useState(false)
  const [speed, setSpeed] = useState(1)
  const [progress, setProgress] = useState(0)
  const [nonce, setNonce] = useState(0)
  const ctl = useRef({ paused: false, speed: 1 })
  ctl.current = { paused, speed }

  useEffect(() => {
    const term = new Terminal({ theme: themeFor(theme), disableStdin: true, scrollback: 5000 })
    term.open(box.current!)
    let stop = false
    let timer: ReturnType<typeof setTimeout>
    void api.recordingRead(rec.file).then((text) => {
      if (stop) return
      const cast = parseCast(text)
      term.resize(cast.width, cast.height)
      let i = 0
      const step = (): void => {
        if (stop) return
        if (ctl.current.paused) {
          timer = setTimeout(step, 100)
          return
        }
        const e = cast.events[i]
        if (!e) return setProgress(1)
        if (e[1] === 'o') term.write(e[2])
        else if (e[1] === 'r') {
          const [c, r] = e[2].split('x').map(Number)
          if (c && r) term.resize(c, r)
        }
        i++
        setProgress(i / cast.events.length)
        const next = cast.events[i]
        if (!next) return setProgress(1)
        const gap = Math.min(next[0] - e[0], MAX_IDLE)
        timer = setTimeout(step, Math.max(0, (gap * 1000) / ctl.current.speed))
      }
      step()
    })
    return () => {
      stop = true
      clearTimeout(timer)
      term.dispose()
    }
  }, [rec.file, theme, nonce])

  return (
    <Modal
      title={rec.title}
      wide
      onClose={onClose}
      footer={
        <>
          <span className="small muted grow">{Math.round(progress * 100)}%</span>
          <label className="row small">
            {t.speed}
            <select
              className="select"
              value={speed}
              onChange={(e) => setSpeed(Number(e.target.value))}
            >
              {[0.5, 1, 2, 4, 8].map((s) => (
                <option key={s} value={s}>
                  {s}×
                </option>
              ))}
            </select>
          </label>
          <button className="btn" onClick={() => setPaused(!paused)}>
            {paused ? t.resume : t.pause}
          </button>
          <button
            className="btn"
            onClick={() => {
              setPaused(false)
              setProgress(0)
              setNonce(nonce + 1)
            }}
          >
            {t.restart}
          </button>
          <button className="btn primary" onClick={onClose}>
            {t.close}
          </button>
        </>
      }
    >
      <div className="player" ref={box} />
    </Modal>
  )
}

export function RecordingsDialog({ onClose }: { onClose(): void }): React.JSX.Element {
  const t = useT(S)
  const [list, setList] = useState<RecordingInfo[] | null>(null)
  const [playing, setPlaying] = useState<RecordingInfo | null>(null)
  const toast = useStore((s) => s.toast)

  const load = (): void => {
    api.recordingList().then(setList, (err) => toast(errMsg(err), 'error'))
  }
  useEffect(load, [toast])

  if (playing) return <Player rec={playing} onClose={() => setPlaying(null)} />
  return (
    <Modal
      title={t.title}
      wide
      onClose={onClose}
      footer={
        <>
          <span className="small dim grow">{t.hint}</span>
          <button className="btn primary" onClick={onClose}>
            {t.close}
          </button>
        </>
      }
    >
      {list && !list.length && <div className="dim small">{t.empty}</div>}
      <div style={{ maxHeight: 420, overflow: 'auto' }}>
        {list?.map((r) => (
          <div key={r.file} className="ctr-item">
            <div className="grow" style={{ minWidth: 0 }}>
              <div className="cell-title ellipsis">{r.title}</div>
              <div className="muted small">
                {timeAgo(r.startedAt)} · {formatBytes(r.bytes)}
              </div>
            </div>
            <button className="btn sm primary" onClick={() => setPlaying(r)}>
              {t.play}
            </button>
            <button className="btn sm" onClick={() => void api.recordingReveal(r.file)}>
              {t.reveal}
            </button>
            <button
              className="btn sm ghost"
              onClick={async () => {
                if (
                  !(await confirmDialog(t.title, t.removeConfirm.replace('%s', r.title), {
                    danger: true,
                    okLabel: t.remove
                  }))
                )
                  return
                await api.recordingDelete(r.file).catch((err) => toast(errMsg(err), 'error'))
                load()
              }}
            >
              {t.remove}
            </button>
          </div>
        ))}
      </div>
    </Modal>
  )
}
