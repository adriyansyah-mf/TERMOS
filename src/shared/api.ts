import type {
  CollectionName,
  Entity,
  ContainerList,
  ForwardStatus,
  HostStats,
  Language,
  OpenSessionRequest,
  ProxmoxServer,
  PveResource,
  SessionEvent,
  Settings,
  SftpEntry,
  LocalEntry,
  RecordingInfo,
  SshKey,
  VaultData,
  HardeningResult,
  HardeningStepResult
} from './types'
import type { IacCommand, IacOutput, IacTool } from './iac'
import type {
  ContainerAction,
  DockerContainer,
  DockerImage,
  DockerRunSpec,
  DockerRuntime
} from './docker'

export interface HardeningProgress {
  hostId: string
  profileId: string
  stepId: string
  phase: 'check' | 'apply' | 'done'
  result?: HardeningStepResult
}

export interface SyncStatus {
  connected: boolean
  serverUrl: string
  userId?: string
  username?: string
  isAdmin?: boolean
  lastSyncAt?: number
  lastError?: string
  syncing: boolean
  fingerprint?: string
  teams: { id: string; label: string; role?: string }[]
}

export interface ShareInfo {
  sessionId: string
  link: string
  allowInput: boolean
  viewers: { id: string; username: string }[]
}

export interface SyncDevice {
  id: string
  name: string
  createdAt: number
  lastSeen: number
  current: boolean
}

export type SignupMode = 'open' | 'invite' | 'closed'

export interface AdminUser {
  id: string
  username: string
  isAdmin: boolean
  createdAt: number
  devices: number
  lastSeen: number | null
  /** Personal vault usage; contents stay encrypted and are never sent. */
  records: number
  bytes: number
  teamsOwned: number
  current: boolean
}

export interface AdminInvite {
  id: string
  note: string
  createdAt: number
  expiresAt: number
  usedAt: number | null
  usedBy: string | null
  createdBy: string | null
}

export interface AdminOverview {
  signup: SignupMode
  /** null: follows TERMOS_SIGNUP on the server. */
  signupSetting: SignupMode | null
  envSignup: string
  maxRecords: number
  maxBytes: number
  users: AdminUser[]
  invites: AdminInvite[]
}

export interface VaultStatus {
  exists: boolean
  unlocked: boolean
  quickUnlock: boolean
  /** From plaintext prefs.json; the UI language is known even before unlock. */
  language: Language
}

export interface PveSnapshot {
  name: string
  description?: string
  snaptime?: number
}

export interface PveTask {
  upid: string
  type: string
  id?: string
  user: string
  status?: string
  starttime: number
  endtime?: number
}

export type GuestType = 'qemu' | 'lxc'
export type GuestAction = 'start' | 'shutdown' | 'stop' | 'reboot' | 'suspend' | 'resume'

export interface TransferProgress {
  transferId: string
  name: string
  done: number
  total: number
  finished?: boolean
  error?: string
}

export interface ImportResult {
  added: number
  updated: number
  keys: number
  skipped: string[]
}

export interface McpCall {
  at: number
  tool: string
  /** Host label, when the tool works on one. */
  host?: string
  /** Short description: the command, the path. */
  detail?: string
  ok: boolean
  error?: string
}

export interface McpStatus {
  running: boolean
  url: string
  /** Why the last start failed (port in use, ...). */
  error?: string
  /** Most recent tool calls, newest first. */
  recent: McpCall[]
}

/** Request/response calls (ipcMain.handle). Every method returns a Promise in the renderer. */
export interface TermosApi {
  vaultStatus(): VaultStatus
  vaultCreate(password: string): void
  vaultUnlock(password: string): void
  vaultQuickUnlock(): void
  vaultLock(): void
  vaultChangePassword(oldPassword: string, newPassword: string): void
  vaultSetQuickUnlock(enabled: boolean): void
  vaultSnapshot(): VaultData
  upsert<T extends Entity>(collection: CollectionName, entity: T): T
  remove(collection: CollectionName, id: string): void
  updateSettings(patch: Partial<Settings>): Settings

  syncStatus(): SyncStatus
  syncServerInfo(serverUrl: string): { signup: string; users: number; version: string }
  syncRegister(serverUrl: string, username: string, password: string, inviteCode?: string): void
  syncLogin(serverUrl: string, username: string, password: string): void
  syncLogout(): void
  syncNow(): void
  syncChangePassword(oldPassword: string, newPassword: string): void
  syncDevices(): SyncDevice[]
  syncRevokeDevice(id: string): void
  teamCreate(name: string): void
  teamMembers(
    teamId: string
  ): { userId: string; username: string; role: string; fingerprint: string }[]
  teamPreviewMember(username: string): { username: string; fingerprint: string }
  teamAddMember(teamId: string, username: string, fingerprint: string): void
  teamRemoveMember(teamId: string, userId: string): void
  teamDelete(teamId: string): void

  adminOverview(): AdminOverview
  adminSetSignup(mode: SignupMode | null): void
  adminCreateInvite(hours: number, note: string): { id: string; code: string; expiresAt: number }
  adminRevokeInvite(id: string): void
  adminDeleteUser(userId: string): void
  adminRevokeDevices(userId: string): void
  adminSetAdmin(userId: string, isAdmin: boolean): void

  shareStart(sessionId: string, allowInput: boolean): ShareInfo
  shareStop(sessionId: string): void
  shareSetInput(sessionId: string, allow: boolean): void
  shareKick(sessionId: string, viewer: string): void
  shareList(): ShareInfo[]

  sessionOpen(req: OpenSessionRequest): { sessionId: string; label: string }
  sessionClose(id: string): void
  sessionAnswer(requestId: string, value: unknown): void
  serialPorts(): { path: string; label: string }[]
  sessionStats(sessionId: string): HostStats
  sessionContainers(sessionId: string): ContainerList
  dockerDetect(sessionId: string): DockerRuntime[]
  dockerContainers(
    sessionId: string,
    rt: DockerRuntime
  ): { items: DockerContainer[]; error?: string }
  dockerImages(sessionId: string, rt: DockerRuntime): { items: DockerImage[]; error?: string }
  dockerAction(sessionId: string, rt: DockerRuntime, action: ContainerAction, ref: string): void
  dockerLogs(sessionId: string, rt: DockerRuntime, ref: string, tail: number): string
  dockerInspect(sessionId: string, rt: DockerRuntime, ref: string): string
  dockerRemoveImage(sessionId: string, rt: DockerRuntime, ref: string): void
  dockerPull(sessionId: string, rt: DockerRuntime, ref: string): string
  /** Starts a detached container; returns its id. */
  dockerRun(sessionId: string, rt: DockerRuntime, spec: DockerRunSpec): string
  recordStart(sessionId: string): string
  recordStop(sessionId: string): string | null
  recordingList(): RecordingInfo[]
  recordingRead(file: string): string
  recordingDelete(file: string): void
  recordingReveal(file: string): void

  keyGenerate(label: string, kind: 'ed25519' | 'rsa' | 'ecdsa', passphrase?: string): SshKey
  keyImportFile(): SshKey | null
  keyImportText(
    label: string,
    privateKey: string,
    passphrase?: string,
    certificate?: string
  ): SshKey
  keyFingerprint(keyId: string): string
  importSshConfig(): ImportResult
  /** PuTTY reads the registry on Windows; the others ask for a file or folder. Null if cancelled. */
  importHosts(
    kind: 'putty' | 'mobaxterm' | 'securecrt' | 'csv' | 'aws' | 'digitalocean' | 'azure'
  ): ImportResult | null

  forwardStatus(): ForwardStatus[]
  forwardStart(ruleId: string): void
  forwardStop(ruleId: string): void

  sftpConnect(hostId: string): { sftpId: string; home: string }
  sftpClose(sftpId: string): void
  sftpList(sftpId: string, dir: string): SftpEntry[]
  sftpRealpath(sftpId: string, path: string): string
  sftpMkdir(sftpId: string, path: string): void
  sftpRename(sftpId: string, from: string, to: string): void
  sftpRemove(sftpId: string, path: string, isDir: boolean): void
  sftpChmod(sftpId: string, path: string, mode: number): void
  sftpReadText(sftpId: string, path: string): string
  sftpWriteText(sftpId: string, path: string, text: string): void
  /** Asks for a local folder, then downloads into it. Returns the folder or null. */
  sftpDownload(sftpId: string, remotePaths: { path: string; isDir: boolean }[]): string | null
  /** Asks for local files, then uploads them. Returns how many were chosen. */
  sftpUploadDialog(sftpId: string, remoteDir: string): number
  sftpUploadPaths(sftpId: string, localPaths: string[], remoteDir: string): void
  /** Downloads remote items into a known local folder (dual-pane mode). */
  sftpDownloadTo(
    sftpId: string,
    remotePaths: { path: string; isDir: boolean }[],
    localDir: string
  ): void
  localHome(): string
  localList(dir: string): LocalEntry[]

  pveVersion(server: ProxmoxServer): { version: string; release: string }
  pveProbe(url: string): { fingerprint: string; subject: string }
  pveResources(serverId: string): PveResource[]
  pveAction(
    serverId: string,
    node: string,
    type: GuestType,
    vmid: number,
    action: GuestAction
  ): void
  pveSnapshots(serverId: string, node: string, type: GuestType, vmid: number): PveSnapshot[]
  pveSnapshotCreate(
    serverId: string,
    node: string,
    type: GuestType,
    vmid: number,
    name: string
  ): void
  pveSnapshotRollback(
    serverId: string,
    node: string,
    type: GuestType,
    vmid: number,
    name: string
  ): void
  pveSnapshotDelete(
    serverId: string,
    node: string,
    type: GuestType,
    vmid: number,
    name: string
  ): void
  pveTasks(serverId: string, node: string): PveTask[]
  pveGuestAddresses(serverId: string, node: string, type: GuestType, vmid: number): string[]
  pveOpenConsole(
    serverId: string,
    node: string,
    type?: GuestType,
    vmid?: number,
    name?: string
  ): void

  /** Runs the profile's checks on the host (read-only) and stores the results in the vault. */
  hardeningCheck(hostId: string, profileId: string, stepIds?: string[]): HardeningResult
  /** Applies the steps that do not pass yet, re-checking each; stops at the first failure. */
  hardeningApply(hostId: string, profileId: string, stepIds?: string[]): HardeningResult
  hardeningRunning(hostId: string): boolean

  iacTool(refresh?: boolean): IacTool
  iacFiles(serverId: string): string[]
  iacRead(serverId: string, name: string): string
  iacWrite(serverId: string, name: string, content: string): void
  iacDelete(serverId: string, name: string): void
  /** Starts a Terraform/OpenTofu command; output arrives as `iac:output` events. */
  iacRun(serverId: string, cmd: IacCommand): void
  iacCancel(serverId: string): void
  iacState(serverId: string): { running: boolean; hasPlan: boolean }
  iacOpenFolder(serverId: string): void

  mcpStatus(): McpStatus
  mcpStart(): McpStatus
  mcpStop(): McpStatus
  /** New token; clients must be reconfigured. */
  mcpRegenerateToken(): McpStatus

  openExternal(url: string): void
  appVersion(): string
}

export type Promisified<T> = {
  [K in keyof T]: T[K] extends (...args: infer A) => infer R
    ? (...args: A) => Promise<Awaited<R>>
    : never
}

/** Events pushed from main to renderer. */
export interface TermosEvents {
  'session:event': SessionEvent
  'vault:changed': void
  'vault:locked': void
  'forwards:status': ForwardStatus[]
  'sftp:progress': TransferProgress
  'sync:status': SyncStatus
  'share:status': ShareInfo[]
  'mcp:status': McpStatus
  'iac:output': IacOutput
  'hardening:progress': HardeningProgress
}

export interface PreloadBridge {
  invoke(method: keyof TermosApi, ...args: unknown[]): Promise<unknown>
  write(sessionId: string, data: string): void
  resize(sessionId: string, cols: number, rows: number): void
  on<K extends keyof TermosEvents>(channel: K, fn: (payload: TermosEvents[K]) => void): () => void
  pathForFile(file: File): string
}
