import { app, safeStorage } from 'electron'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  COLLECTIONS,
  DEFAULT_SETTINGS,
  emptyVault,
  type CollectionName,
  type Entity,
  type Settings,
  type VaultData
} from '../shared/types'
import {
  b64,
  deriveKey,
  newKdfParams,
  open,
  seal,
  unb64,
  type KdfParams,
  type SealedBox
} from './crypto'
import { fmt, tr } from './i18n'

const S = {
  id: {
    corruptFile: 'File vault rusak atau kosong: %s',
    notVaultFile: 'Bukan file vault Termos yang valid: %s',
    existsAlready: 'Vault sudah ada',
    wrongPassword: 'Master password salah',
    keychainUnavailable: 'Keychain sistem tidak tersedia; buka dengan master password',
    keychainInsecure:
      'Keychain sistem tidak tersedia atau tidak aman (tidak ada gnome-keyring/kwallet). Quick unlock tidak diaktifkan.',
    locked: 'Vault terkunci',
    wrongOldPassword: 'Password lama salah'
  },
  en: {
    corruptFile: 'Vault file is corrupt or empty: %s',
    notVaultFile: 'Not a valid Termos vault file: %s',
    existsAlready: 'Vault already exists',
    wrongPassword: 'Wrong master password',
    keychainUnavailable: 'System keychain unavailable; unlock with the master password',
    keychainInsecure:
      'System keychain unavailable or insecure (no gnome-keyring/kwallet). Quick unlock not enabled.',
    locked: 'Vault is locked',
    wrongOldPassword: 'Old password is wrong'
  }
}

interface VaultFile extends SealedBox {
  format: 'termos-vault'
  v: 1
  kdf: KdfParams
}

export function dataDir(): string {
  const dir = join(app.getPath('userData'), 'data')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  return dir
}

/**
 * Is the OS keychain real? On Linux without a keyring (no gnome-keyring/kwallet),
 * Electron falls back to "basic_text", which only obfuscates with a hardcoded key.
 */
export function osKeychainUsable(): boolean {
  if (!safeStorage.isEncryptionAvailable()) return false
  if (process.platform !== 'linux') return true
  const backend = safeStorage.getSelectedStorageBackend()
  return backend !== 'basic_text' && backend !== 'unknown'
}

class Vault extends EventEmitter {
  private key: Uint8Array | null = null
  private kdf: KdfParams | null = null
  private data: VaultData | null = null
  private saveTimer: NodeJS.Timeout | null = null

  private get file(): string {
    return join(dataDir(), 'vault.json')
  }

  private get quickFile(): string {
    return join(dataDir(), 'quick-unlock.bin')
  }

  exists(): boolean {
    return existsSync(this.file)
  }

  /** Read and validate vault.json; a corrupt file must not surface as a raw SyntaxError. */
  private readFile(): VaultFile {
    let raw: VaultFile
    try {
      // Windows editors (old Notepad, PowerShell redirects) can prepend a UTF-8 BOM,
      // which alone would make JSON.parse throw "Unexpected token".
      raw = JSON.parse(readFileSync(this.file, 'utf8').replace(/^\uFEFF/, '')) as VaultFile
    } catch {
      throw new Error(fmt(tr(S).corruptFile, this.file))
    }
    if (raw?.format !== 'termos-vault' || !raw.kdf)
      throw new Error(fmt(tr(S).notVaultFile, this.file))
    return raw
  }

  isUnlocked(): boolean {
    return this.data !== null
  }

  quickUnlockAvailable(): boolean {
    return existsSync(this.quickFile) && osKeychainUsable()
  }

  async create(password: string): Promise<void> {
    if (this.exists()) throw new Error(tr(S).existsAlready)
    this.kdf = newKdfParams()
    this.key = await deriveKey(password, this.kdf)
    this.data = emptyVault()
    this.flush()
  }

  async unlock(password: string): Promise<void> {
    const raw = this.readFile()
    const key = await deriveKey(password, raw.kdf)
    let text: string
    try {
      text = open(key, raw)
    } catch {
      throw new Error(tr(S).wrongPassword)
    }
    this.kdf = raw.kdf
    this.key = key
    this.data = this.normalize(JSON.parse(text))
  }

  /** Unlock with the key cached in the OS keychain (libsecret/Keychain/DPAPI). */
  quickUnlock(): void {
    if (!osKeychainUsable()) throw new Error(tr(S).keychainUnavailable)
    const raw = this.readFile()
    const key = unb64(safeStorage.decryptString(readFileSync(this.quickFile)))
    this.kdf = raw.kdf
    this.key = key
    this.data = this.normalize(JSON.parse(open(key, raw)))
  }

  setQuickUnlock(enabled: boolean): void {
    if (!enabled) {
      rmSync(this.quickFile, { force: true })
      return
    }
    if (!this.key) throw new Error(tr(S).locked)
    if (!osKeychainUsable()) throw new Error(tr(S).keychainInsecure)
    writeFileSync(this.quickFile, safeStorage.encryptString(b64(this.key)), { mode: 0o600 })
  }

  async changePassword(oldPassword: string, newPassword: string): Promise<void> {
    if (!this.kdf || !this.data) throw new Error(tr(S).locked)
    const check = await deriveKey(oldPassword, this.kdf)
    if (b64(check) !== b64(this.key!)) throw new Error(tr(S).wrongOldPassword)
    this.kdf = newKdfParams()
    this.key = await deriveKey(newPassword, this.kdf)
    this.flush()
    if (existsSync(this.quickFile)) this.setQuickUnlock(true)
  }

  lock(): void {
    this.flush()
    this.key = null
    this.data = null
    this.emit('locked')
  }

  get(): VaultData {
    if (!this.data) throw new Error(tr(S).locked)
    return this.data
  }

  /** Data for the renderer: tombstones, sync bookkeeping and account keys stripped. */
  snapshot(): VaultData {
    const d = this.get()
    const out = { ...d, syncState: {} } as VaultData
    for (const c of COLLECTIONS) (out[c] as Entity[]) = (d[c] as Entity[]).filter((e) => !e.deleted)
    const s = d.settings.sync
    out.settings = {
      ...d.settings,
      sync: { ...s, token: s.token ? 'set' : '', syncKey: undefined, privateKey: undefined }
    }
    out.teams = d.teams.map((t) => ({ ...t, key: '' }))
    return out
  }

  /** Store a record pulled from the sync server as-is (keeps its updatedAt). */
  applyRemote(c: CollectionName, entity: Entity): void {
    const arr = this.get()[c] as Entity[]
    const i = arr.findIndex((e) => e.id === entity.id)
    if (i >= 0) arr[i] = entity
    else arr.push(entity)
  }

  /** Drop everything that belonged to a team we no longer have access to, without tombstones. */
  purgeTeam(teamId: string): void {
    const d = this.get()
    for (const c of COLLECTIONS) {
      const arr = d[c] as Entity[]
      for (const e of arr.filter((x) => x.teamId === teamId)) delete d.syncState[e.id]
      ;(d[c] as Entity[]) = arr.filter((e) => e.teamId !== teamId)
    }
    d.teams = d.teams.filter((t) => t.id !== teamId)
    this.changed()
  }

  list<T extends Entity>(c: CollectionName): T[] {
    return (this.get()[c] as unknown as T[]).filter((e) => !e.deleted)
  }

  find<T extends Entity>(c: CollectionName, id: string | undefined): T | undefined {
    if (!id) return undefined
    return this.list<T>(c).find((e) => e.id === id)
  }

  upsert<T extends Entity>(c: CollectionName, entity: T): T {
    const arr = this.get()[c] as unknown as T[]
    const next = { ...entity, updatedAt: Date.now() }
    const i = arr.findIndex((e) => e.id === entity.id)
    if (i >= 0) arr[i] = next
    else arr.push(next)
    this.changed()
    return next
  }

  remove(c: CollectionName, id: string): void {
    const arr = this.get()[c] as Entity[]
    const i = arr.findIndex((e) => e.id === id)
    if (i >= 0) {
      // Tombstone without payload so the deletion syncs but secrets do not linger.
      arr[i] = { id, updatedAt: Date.now(), deleted: true, teamId: arr[i].teamId }
      this.changed()
    }
  }

  updateSettings(patch: Partial<Settings>): Settings {
    const d = this.get()
    // Account fields are owned by the sync service, never by the renderer.
    // The MCP token is minted by the main process only.
    const mcp = { ...d.settings.mcp, ...patch.mcp, token: d.settings.mcp.token }
    d.settings = { ...d.settings, ...patch, sync: d.settings.sync, mcp }
    this.changed()
    return d.settings
  }

  setMcpToken(token: string): void {
    const d = this.get()
    d.settings.mcp = { ...d.settings.mcp, token }
    this.changed()
  }

  setSync(patch: Partial<Settings['sync']>): void {
    const d = this.get()
    d.settings.sync = { ...d.settings.sync, ...patch }
    this.changed()
  }

  replace(data: VaultData): void {
    this.data = this.normalize(data)
    this.changed()
  }

  /** Encrypt arbitrary payloads with the vault key (used by sync). */
  sealWithVaultKey(text: string): SealedBox & { kdf: KdfParams } {
    if (!this.key || !this.kdf) throw new Error(tr(S).locked)
    return { ...seal(this.key, text), kdf: this.kdf }
  }

  openWithVaultKey(box: SealedBox): string {
    if (!this.key) throw new Error(tr(S).locked)
    return open(this.key, box)
  }

  changed(): void {
    this.emit('changed')
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => {
      // Runs outside any caller: a write error (disk full, permissions) must not crash the
      // app. The data stays in memory and the next change or lock retries the write.
      try {
        this.flush()
      } catch (err) {
        console.error('vault: save failed:', err)
      }
    }, 300)
  }

  flush(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = null
    if (!this.key || !this.kdf || !this.data) return
    const file: VaultFile = {
      format: 'termos-vault',
      v: 1,
      kdf: this.kdf,
      ...seal(this.key, JSON.stringify(this.data))
    }
    const tmp = this.file + '.tmp'
    writeFileSync(tmp, JSON.stringify(file), { mode: 0o600 })
    renameSync(tmp, this.file)
  }

  private normalize(d: Partial<VaultData>): VaultData {
    const base = emptyVault()
    const out = { ...base, ...d } as VaultData
    out.settings = {
      ...DEFAULT_SETTINGS,
      ...(d.settings ?? {}),
      sync: { ...DEFAULT_SETTINGS.sync, ...(d.settings?.sync ?? {}) },
      ai: { ...DEFAULT_SETTINGS.ai, ...(d.settings?.ai ?? {}) },
      mcp: { ...DEFAULT_SETTINGS.mcp, ...(d.settings?.mcp ?? {}) }
    }
    for (const c of COLLECTIONS) if (!Array.isArray(out[c])) (out[c] as Entity[]) = []
    if (!Array.isArray(out.teams)) out.teams = []
    if (!out.syncState || typeof out.syncState !== 'object') out.syncState = {}
    return out
  }
}

export const vault = new Vault()
