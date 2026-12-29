import { useEffect, useRef, useState } from 'react'
import jsQR from 'jsqr'
import { parseMigration, parseTotp, totpNow } from '../../../shared/totp'
import { useStore } from '../store'
import { fmt, useT } from '../i18n'

const S = {
  id: {
    placeholder: 'Secret base32 atau otpauth://totp/…',
    scan: 'Scan QR dari gambar…',
    pasteHint: 'Atau tempel screenshot QR (Ctrl+V) / seret gambarnya ke kolom ini.',
    noQr: 'Tidak ada QR code yang terbaca di gambar itu',
    notTotp: 'QR itu bukan kode TOTP (otpauth://totp)',
    hotp: 'Kode berbasis counter (HOTP) tidak didukung, hanya TOTP',
    noAccounts: 'Export Google Authenticator itu tidak berisi akun TOTP',
    pick: 'QR export ini berisi beberapa akun. Pilih yang dipakai untuk host ini:',
    imported: 'Secret 2FA terbaca dari QR',
    invalid: 'Secret tidak valid',
    currentCode: 'Kode sekarang',
    seconds: '%s dtk',
    show: 'Lihat',
    hide: 'Sembunyikan',
    clear: 'Hapus',
    copied: 'Kode disalin'
  },
  en: {
    placeholder: 'Base32 secret or otpauth://totp/…',
    scan: 'Scan QR from image…',
    pasteHint: 'Or paste a QR screenshot (Ctrl+V) / drop the image onto this field.',
    noQr: 'No QR code could be read from that image',
    notTotp: 'That QR is not a TOTP code (otpauth://totp)',
    hotp: 'Counter-based codes (HOTP) are not supported, only TOTP',
    noAccounts: 'That Google Authenticator export has no TOTP accounts',
    pick: 'This export QR holds several accounts. Pick the one for this host:',
    imported: '2FA secret read from the QR code',
    invalid: 'Invalid secret',
    currentCode: 'Current code',
    seconds: '%ss',
    show: 'Show',
    hide: 'Hide',
    clear: 'Clear',
    copied: 'Code copied'
  }
}

async function decodeQr(file: Blob): Promise<string | null> {
  const bmp = await createImageBitmap(file)
  // Try full size first, then smaller copies: jsQR copes better with a QR that is not
  // tiny inside a huge screenshot once the image is scaled down.
  for (const max of [Infinity, 1600, 800]) {
    const scale = Math.min(1, max / Math.max(bmp.width, bmp.height))
    if (scale === 1 && max !== Infinity) continue
    const w = Math.round(bmp.width * scale)
    const h = Math.round(bmp.height * scale)
    const canvas = new OffscreenCanvas(w, h)
    const g = canvas.getContext('2d')!
    g.fillStyle = '#fff'
    g.fillRect(0, 0, w, h)
    g.drawImage(bmp, 0, 0, w, h)
    const img = g.getImageData(0, 0, w, h)
    const hit = jsQR(img.data, w, h, { inversionAttempts: 'attemptBoth' })
    if (hit?.data) return hit.data
  }
  return null
}

function useTick(active: boolean): number {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!active) return
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [active])
  return now
}

/** TOTP (Google Authenticator) secret input with QR import and a live code preview. */
export function TotpField(props: {
  value?: string
  onChange(v: string | undefined): void
}): React.JSX.Element {
  const t = useT(S)
  const toast = useStore((s) => s.toast)
  const fileRef = useRef<HTMLInputElement>(null)
  const [reveal, setReveal] = useState(false)
  const [choices, setChoices] = useState<{ name: string; uri: string }[]>([])

  const value = props.value ?? ''
  let preview: { code: string; remaining: number } | null = null
  let error: string | null = null
  const now = useTick(!!value.trim())
  if (value.trim()) {
    try {
      preview = totpNow(value, now)
    } catch (e) {
      error = (e as Error).message || t.invalid
    }
  }
  let account = ''
  if (preview) {
    const p = parseTotp(value)
    account = [p.issuer, p.label].filter(Boolean).join(' · ')
  }

  const applyText = (text: string): void => {
    const s = text.trim()
    if (/^otpauth-migration:\/\//i.test(s)) {
      const list = parseMigration(s)
      if (!list.length) return toast(t.noAccounts, 'error')
      if (list.length === 1) {
        props.onChange(list[0].uri)
        toast(t.imported, 'info')
      } else setChoices(list)
      return
    }
    if (/^otpauth:\/\/hotp/i.test(s)) return toast(t.hotp, 'error')
    if (!/^otpauth:\/\/totp/i.test(s)) return toast(t.notTotp, 'error')
    props.onChange(s)
    toast(t.imported, 'info')
  }

  const fromImage = async (file: Blob): Promise<void> => {
    try {
      const text = await decodeQr(file)
      if (!text) return toast(t.noQr, 'error')
      applyText(text)
    } catch (e) {
      toast((e as Error).message || t.noQr, 'error')
    }
  }

  const imageIn = (items: DataTransferItemList | null): File | null => {
    for (const it of Array.from(items ?? []))
      if (it.kind === 'file' && it.type.startsWith('image/')) return it.getAsFile()
    return null
  }

  return (
    <div>
      <div className="row">
        <input
          className="input mono"
          type={reveal ? 'text' : 'password'}
          autoComplete="off"
          spellCheck={false}
          placeholder={t.placeholder}
          value={value}
          onChange={(e) => props.onChange(e.target.value.trim() ? e.target.value : undefined)}
          onPaste={(e) => {
            const img = imageIn(e.clipboardData.items)
            if (img) {
              e.preventDefault()
              void fromImage(img)
            }
          }}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            const img = imageIn(e.dataTransfer.items)
            if (img) {
              e.preventDefault()
              void fromImage(img)
            }
          }}
        />
        {value && (
          <button type="button" className="btn sm ghost" onClick={() => setReveal(!reveal)}>
            {reveal ? t.hide : t.show}
          </button>
        )}
        {value && (
          <button type="button" className="btn sm ghost" onClick={() => props.onChange(undefined)}>
            {t.clear}
          </button>
        )}
        <button type="button" className="btn sm" onClick={() => fileRef.current?.click()}>
          {t.scan}
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0]
            e.target.value = ''
            if (f) void fromImage(f)
          }}
        />
      </div>
      {choices.length > 0 && (
        <div className="totp-choices">
          <div className="small muted">{t.pick}</div>
          {choices.map((c) => (
            <button
              type="button"
              key={c.uri}
              className="btn sm"
              onClick={() => {
                props.onChange(c.uri)
                setChoices([])
                toast(t.imported, 'info')
              }}
            >
              {c.name}
            </button>
          ))}
        </div>
      )}
      {preview && (
        <div className="totp-preview small">
          <span className="muted">{t.currentCode}</span>
          <code
            className="totp-code"
            title="Copy"
            onClick={() => {
              void navigator.clipboard.writeText(preview!.code)
              toast(t.copied, 'info')
            }}
          >
            {preview.code.replace(/^(\d{3})(\d+)$/, '$1 $2')}
          </code>
          <span className="dim">{fmt(t.seconds, String(preview.remaining))}</span>
          {account && <span className="dim">· {account}</span>}
        </div>
      )}
      {error && (
        <div className="small" style={{ color: 'var(--danger)' }}>
          {error}
        </div>
      )}
      {!value && <div className="hint">{t.pasteHint}</div>}
    </div>
  )
}
