// Shared data model between main and renderer.

export type Protocol = 'ssh' | 'mosh' | 'telnet' | 'serial' | 'local'

export interface Entity {
  id: string
  updatedAt: number
  deleted?: boolean
  /** When set, the entity lives in a team vault and syncs there. */
  teamId?: string
}

export interface EnvVar {
  key: string
  value: string
}

export interface KnockStep {
  port: number
  protocol: 'tcp' | 'udp'
}

/** Connection settings. Every field is optional so hosts can inherit from groups. */
export interface ConnConfig {
  port?: number
  username?: string
  password?: string
  /** 2FA: otpauth://totp URI or base32 secret; codes are answered automatically. */
  totp?: string
  /**
   * Where the code goes. 'auto' (default): a "Verification code" prompt gets it, and so
   * does the password prompt when no password is saved. 'password': the code IS the
   * password. 'append': saved password followed by the code.
   */
  totpMode?: 'auto' | 'password' | 'append'
  identityId?: string
  keyId?: string
  useAgent?: boolean
  agentForwarding?: boolean
  timeout?: number
  keepAliveInterval?: number
  strictHostKey?: boolean
  env?: EnvVar[]
  startupSnippetId?: string
  proxyId?: string
  hostChain?: string[]
  portKnocking?: KnockStep[]
  charset?: string
  theme?: string
  fontSize?: number
  moshCommand?: string
  logSession?: boolean
  forwardRuleIds?: string[]
  /** 'openssh' runs the system ssh binary (needed for certificates and FIDO2 sk-keys). */
  engine?: 'builtin' | 'openssh'
  /** Forward X11 to the local X server (built-in engine). */
  x11Forwarding?: boolean
  /** Ask before sending destructive commands (rm -rf, reboot, DROP TABLE, ...). */
  confirmDangerous?: boolean
}

export const CONFIG_KEYS: (keyof ConnConfig)[] = [
  'port',
  'username',
  'password',
  'totp',
  'totpMode',
  'identityId',
  'keyId',
  'useAgent',
  'agentForwarding',
  'timeout',
  'keepAliveInterval',
  'strictHostKey',
  'env',
  'startupSnippetId',
  'proxyId',
  'hostChain',
  'portKnocking',
  'charset',
  'theme',
  'fontSize',
  'moshCommand',
  'logSession',
  'forwardRuleIds',
  'engine',
  'x11Forwarding',
  'confirmDangerous'
]

export interface Group extends Entity {
  label: string
  parentId?: string
  config: ConnConfig
}

export interface Host extends Entity {
  label: string
  address: string
  protocol: Protocol
  groupId?: string
  tags: string[]
  config: ConnConfig
  serial?: { path: string; baudRate: number }
  source?: {
    kind:
      | 'aws'
      | 'azure'
      | 'digitalocean'
      | 'proxmox'
      | 'sshconfig'
      | 'putty'
      | 'mobaxterm'
      | 'securecrt'
      | 'csv'
    ref: string
  }
  lastConnectedAt?: number
  /** Distro id from the server's /etc/os-release (ubuntu, debian, ...), detected on connect. */
  os?: string
}

export interface Identity extends Entity {
  label: string
  username: string
  password?: string
  keyId?: string
}

export interface SshKey extends Entity {
  label: string
  keyType: string
  privateKey: string
  publicKey: string
  passphrase?: string
  certificate?: string
}

export interface KnownHost extends Entity {
  host: string
  port: number
  keyType: string
  fingerprint: string
  key: string
}

export interface ProxyDef extends Entity {
  label: string
  type: 'socks5' | 'socks4' | 'http' | 'command'
  host: string
  port: number
  username?: string
  password?: string
  command?: string
}

export interface ForwardRule extends Entity {
  label: string
  type: 'local' | 'remote' | 'dynamic'
  hostId: string
  bindAddress: string
  bindPort: number
  destHost?: string
  destPort?: number
  autoStart?: boolean
}

export interface Snippet extends Entity {
  label: string
  script: string
  packageId?: string
}

/** One item of a hardening checklist. `check` exits 0 when the step is already in place. */
export interface HardeningStep {
  id: string
  title: string
  description?: string
  /** Shell command; exit code 0 means done. */
  check: string
  /** Shell command that puts the step in place; empty means the step is check-only. */
  apply?: string
  /** Run through sudo when the login user is not root. */
  root?: boolean
}

export interface HardeningProfile extends Entity {
  label: string
  description?: string
  steps: HardeningStep[]
}

export type HardeningState = 'pass' | 'fail' | 'error' | 'manual'

export interface HardeningStepResult {
  state: HardeningState
  at: number
  /** Last lines of the check or apply output. */
  output?: string
  /** Set when Termos applied the step itself. */
  appliedAt?: number
}

/** Last known checklist state of one host against one profile. */
export interface HardeningResult extends Entity {
  hostId: string
  profileId: string
  checkedAt?: number
  steps: Record<string, HardeningStepResult>
}

export interface SnippetPackage extends Entity {
  label: string
}

export type PaneLayout = 'grid' | 'cols' | 'rows'

export interface WorkspacePane {
  hostId: string
}

export interface Workspace extends Entity {
  label: string
  tabs: { panes: WorkspacePane[]; layout?: PaneLayout }[]
}

export interface ProxmoxServer extends Entity {
  label: string
  url: string
  authType: 'token' | 'password'
  tokenId?: string
  tokenSecret?: string
  username?: string
  password?: string
  realm?: string
  /** SHA-256 fingerprint pinned on first connect (TOFU) for self-signed certs. */
  fingerprint?: string
  /** Saved host used when opening an SSH session to a node. */
  sshHostId?: string
  /** SSH port used when no saved host is chosen (default 22). */
  sshPort?: number
}

export interface HistoryEntry extends Entity {
  hostId: string
  command: string
  at: number
}

export interface TeamVault {
  id: string
  label: string
  /** base64 32-byte symmetric key; the server only ever sees it sealed to members' public keys. */
  key: string
  role?: 'owner' | 'member'
}

/** Account on a self-hosted termos-server. Keys stay inside the local encrypted vault. */
export interface SyncSettings {
  enabled: boolean
  serverUrl: string
  token: string
  lastSyncAt?: number
  username?: string
  userId?: string
  isAdmin?: boolean
  /** Highest server change number already applied locally. */
  cursor?: number
  /** base64 key that encrypts personal records. */
  syncKey?: string
  publicKey?: string
  /** base64 X25519 private key used to open team keys. */
  privateKey?: string
  lastError?: string
}

/** Local MCP server that lets AI agents (Claude Code, Cursor, ...) use saved hosts. */
export interface McpSettings {
  port: number
  /** Bearer token clients must send; generated on first start. Never synced. */
  token: string
  /** Start the server whenever the vault is unlocked. */
  autoStart: boolean
  /** Ask in Termos before a tool runs a command or writes a file. */
  confirm: boolean
}

export interface Settings {
  theme: string
  fontFamily: string
  fontSize: number
  cursorBlink: boolean
  scrollback: number
  autocomplete: boolean
  recordHistory: boolean
  /** UI language. Mirrored in prefs.json so it is known before unlock. */
  language: Language
  /** Lock the vault after this many idle minutes; 0 disables. */
  autoLockMinutes: number
  /** Lock when the computer sleeps or the screen is locked. */
  lockOnSleep: boolean
  sync: SyncSettings
  ai: { enabled: boolean; apiKey: string; model: string }
  /** Offer the hybrid post-quantum key exchange (mlkem768x25519-sha256) first. */
  pqKex: boolean
  mcp: McpSettings
}

export type Language = 'id' | 'en'

/** Per-entity record of what the server last confirmed: updatedAt and scope. */
export type SyncState = Record<string, { t: number; s: string }>

export interface VaultData {
  version: 1
  hosts: Host[]
  groups: Group[]
  identities: Identity[]
  keys: SshKey[]
  knownHosts: KnownHost[]
  proxies: ProxyDef[]
  forwardRules: ForwardRule[]
  snippets: Snippet[]
  snippetPackages: SnippetPackage[]
  workspaces: Workspace[]
  proxmox: ProxmoxServer[]
  hardeningProfiles: HardeningProfile[]
  hardeningResults: HardeningResult[]
  history: HistoryEntry[]
  teams: TeamVault[]
  settings: Settings
  syncState: SyncState
}

export type CollectionName = Exclude<
  keyof VaultData,
  'version' | 'settings' | 'teams' | 'syncState'
>

/** Command history stays on the device; everything else syncs. */
export const SYNCED_COLLECTIONS: CollectionName[] = [
  'hosts',
  'groups',
  'identities',
  'keys',
  'knownHosts',
  'proxies',
  'forwardRules',
  'snippets',
  'snippetPackages',
  'workspaces',
  'proxmox',
  'hardeningProfiles',
  'hardeningResults'
]

export const COLLECTIONS: CollectionName[] = [
  'hosts',
  'groups',
  'identities',
  'keys',
  'knownHosts',
  'proxies',
  'forwardRules',
  'snippets',
  'snippetPackages',
  'workspaces',
  'proxmox',
  'hardeningProfiles',
  'hardeningResults',
  'history'
]

export const DEFAULT_SETTINGS: Settings = {
  theme: 'termos-dark',
  fontFamily: "ui-monospace, 'DejaVu Sans Mono', Menlo, Consolas, monospace",
  fontSize: 14,
  cursorBlink: true,
  scrollback: 10000,
  autocomplete: true,
  recordHistory: true,
  language: 'id',
  autoLockMinutes: 15,
  lockOnSleep: true,
  sync: { enabled: false, serverUrl: '', token: '' },
  ai: { enabled: false, apiKey: '', model: 'claude-sonnet-5-5' },
  pqKex: true,
  mcp: { port: 47322, token: '', autoStart: false, confirm: true }
}

export function emptyVault(): VaultData {
  return {
    version: 1,
    hosts: [],
    groups: [],
    identities: [],
    keys: [],
    knownHosts: [],
    proxies: [],
    forwardRules: [],
    snippets: [],
    snippetPackages: [],
    workspaces: [],
    proxmox: [],
    hardeningProfiles: [],
    hardeningResults: [],
    history: [],
    teams: [],
    syncState: {},
    settings: structuredClone(DEFAULT_SETTINGS)
  }
}

/** Events pushed from main to renderer on the 'session:event' channel. */
export type SessionEvent =
  | { type: 'data'; sessionId: string; data: string }
  | {
      type: 'status'
      sessionId: string
      status: 'connecting' | 'connected' | 'closed' | 'error'
      message?: string
    }
  | {
      type: 'hostkey'
      sessionId: string
      requestId: string
      host: string
      port: number
      keyType: string
      fingerprint: string
      changed: boolean
    }
  | {
      type: 'prompt'
      sessionId: string
      requestId: string
      title: string
      prompts: { prompt: string; echo: boolean }[]
    }

export type SessionTarget =
  | { kind: 'host'; hostId: string; command?: string; label?: string }
  | { kind: 'adhoc'; host: Partial<Host>; command?: string; label?: string }
  | { kind: 'proxmox'; serverId: string; node: string; vmType?: 'qemu' | 'lxc'; vmid?: number }
  | { kind: 'multiplayer'; invite: string }

export interface OpenSessionRequest {
  target: SessionTarget
  cols: number
  rows: number
}

export interface LocalEntry {
  name: string
  path: string
  isDir: boolean
  size: number
  mtime: number
}

export interface SftpEntry {
  name: string
  path: string
  isDir: boolean
  isLink: boolean
  size: number
  mode: number
  mtime: number
}

export interface ForwardStatus {
  ruleId: string
  active: boolean
  error?: string
}

/** Proxmox cluster resource as returned by /cluster/resources (subset). */
export interface PveResource {
  id: string
  type: 'node' | 'qemu' | 'lxc' | 'storage' | string
  node: string
  vmid?: number
  name?: string
  status: string
  cpu?: number
  maxcpu?: number
  mem?: number
  maxmem?: number
  disk?: number
  maxdisk?: number
  uptime?: number
  template?: number
  tags?: string
}

/** Live resource usage of a connected Linux host. */
export interface HostStats {
  /** Percent busy across all cores since the previous sample (absent on the first one). */
  cpu?: number
  cores?: number
  load: number[]
  mem: { total: number; available: number }
  swap: { total: number; free: number }
  disk?: { size: number; used: number; mount: string }
  uptime: number
  /** Bytes per second since the previous sample. */
  net?: { rx: number; tx: number }
}

export interface ContainerInfo {
  runtime: 'docker' | 'podman' | 'kubectl'
  id: string
  name: string
  /** Image for docker/podman, namespace for kubectl. */
  detail: string
  status: string
}

export interface ContainerList {
  items: ContainerInfo[]
  /** Runtime → error text, when the tool exists but listing failed (permissions, no cluster). */
  errors: Partial<Record<ContainerInfo['runtime'], string>>
}

export interface RecordingInfo {
  file: string
  title: string
  startedAt: number
  bytes: number
}
