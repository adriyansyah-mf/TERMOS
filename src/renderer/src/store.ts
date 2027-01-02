import { create } from 'zustand'
import type { VaultStatus } from '../../shared/api'
import type { Language } from '../../shared/types'
import type {
  OpenSessionRequest,
  PaneLayout,
  SessionEvent,
  SessionTarget,
  VaultData,
  Workspace
} from '../../shared/types'
import { newId } from '../../shared/merge'
import { api, bridge, errMsg } from './api'

/** Imperative handle each mounted terminal registers (palette, snippets, broadcast). */
export interface TerminalHandle {
  paste(text: string): void
  focus(): void
  search(term: string, backwards?: boolean): void
  clear(): void
}
export const terminals = new Map<string, TerminalHandle>()

export const MAX_PANES = 6
export type SidePanel = 'stats' | 'containers'

export type View =
  | 'hosts'
  | 'keychain'
  | 'snippets'
  | 'forwards'
  | 'proxmox'
  | 'hardening'
  | 'knownHosts'
  | 'history'
  | 'sync'
  | 'settings'

export type SessionStatus = 'connecting' | 'connected' | 'closed' | 'error'

export interface Pane {
  sessionId: string
  label: string
  hostId?: string
  target: SessionTarget
  status: SessionStatus
  message?: string
  recording?: boolean
}

export interface Tab {
  id: string
  panes: Pane[]
  /** Index of the pane that receives snippets / keyboard focus. */
  focused: number
  sftp?: { hostId: string }
  layout?: PaneLayout
  side?: SidePanel
}

export type PendingRequest = Extract<SessionEvent, { requestId: string }>

export interface Toast {
  id: number
  kind: 'info' | 'error'
  text: string
}

interface State {
  status: VaultStatus | null
  data: VaultData | null
  /** UI language; follows prefs.json before unlock and vault settings after. */
  lang: Language
  view: View
  tabs: Tab[]
  /** null means the home (vault) screen is shown. */
  activeTab: string | null
  requests: PendingRequest[]
  toasts: Toast[]
  /** Group open in the Hosts view; kept here so it survives switching to a terminal tab. */
  hostsGroupId: string | null
  /** Hosts view layout, remembered across restarts. */
  hostsLayout: HostsLayout

  refreshStatus(): Promise<void>
  refreshData(): Promise<void>
  setView(v: View): void
  openSession(target: SessionTarget, opts?: { tabId?: string; label?: string }): Promise<void>
  closePane(tabId: string, sessionId: string): void
  closeTab(tabId: string): void
  reconnect(tabId: string, sessionId: string): Promise<void>
  setActiveTab(id: string | null): void
  focusPane(tabId: string, index: number): void
  toggleSftp(tabId: string): void
  toggleSide(tabId: string, panel: SidePanel): void
  setLayout(tabId: string, layout: PaneLayout): void
  movePane(tabId: string, from: number, to: number): void
  toggleRecording(sessionId: string): Promise<void>
  saveWorkspace(tabId: string, label: string): Promise<void>
  openWorkspace(ws: Workspace): Promise<void>
  setHostsGroup(id: string | null): void
  setHostsLayout(layout: HostsLayout): void
  answer(requestId: string, value: unknown): void
  toast(text: string, kind?: Toast['kind']): void
  dismissToast(id: number): void
}

export type HostsLayout = 'list' | 'cards'
const LAYOUT_KEY = 'termos.hostsLayout'

function savedLayout(): HostsLayout {
  try {
    return localStorage.getItem(LAYOUT_KEY) === 'cards' ? 'cards' : 'list'
  } catch {
    return 'list'
  }
}

const S_REC = {
  id: {
    saved: 'Rekaman disimpan. Buka lewat palet perintah: Rekaman.',
    wsSaved: 'Workspace disimpan'
  },
  en: {
    saved: 'Recording saved. Open it from the command palette: Recordings.',
    wsSaved: 'Workspace saved'
  }
}

let toastSeq = 0
/** Status events can beat sessionOpen's reply; keep the latest one per session. */
const lastStatus = new Map<string, { status: SessionStatus; message?: string }>()
const DEFAULT_SIZE = { cols: 100, rows: 30 }
/** Hidden sessions (SFTP, forwards) never mount a terminal; do not hoard their output. */
const EARLY_MAX = 256 * 1024

/** Forget per-session bookkeeping once a session is closed. */
function forget(sessionIds: string[]): (s: State) => Partial<State> {
  for (const id of sessionIds) {
    lastStatus.delete(id)
    earlyOutput.delete(id)
  }
  // Prompts for a closed session can no longer be answered meaningfully.
  return (s: State) => ({ requests: s.requests.filter((r) => !sessionIds.includes(r.sessionId)) })
}

export const useStore = create<State>((set, get) => ({
  status: null,
  data: null,
  lang: 'id',
  view: 'hosts',
  tabs: [],
  activeTab: null,
  requests: [],
  toasts: [],
  hostsGroupId: null,
  hostsLayout: savedLayout(),

  refreshStatus: async () => {
    const status = await api.vaultStatus()
    set({ status, lang: status.language })
    if (status.unlocked) await get().refreshData()
    else set({ data: null, tabs: [], activeTab: null })
  },

  refreshData: async () => {
    try {
      const data = await api.vaultSnapshot()
      set({ data, lang: data.settings.language })
    } catch {
      /* vault locked meanwhile */
    }
  },

  setView: (view) => set({ view, activeTab: null }),

  openSession: async (target, opts) => {
    try {
      const req: OpenSessionRequest = { target, ...DEFAULT_SIZE }
      const { sessionId, label } = await api.sessionOpen(req)
      const pane: Pane = {
        sessionId,
        label: opts?.label ?? label,
        hostId: target.kind === 'host' ? target.hostId : undefined,
        target,
        status: 'connecting',
        ...lastStatus.get(sessionId)
      }
      set((s) => {
        if (opts?.tabId) {
          const tabs = s.tabs.map((t) =>
            t.id === opts.tabId ? { ...t, panes: [...t.panes, pane], focused: t.panes.length } : t
          )
          return { tabs, activeTab: opts.tabId }
        }
        const tab: Tab = { id: sessionId, panes: [pane], focused: 0 }
        return { tabs: [...s.tabs, tab], activeTab: tab.id }
      })
    } catch (err) {
      get().toast(errMsg(err), 'error')
    }
  },

  closePane: (tabId, sessionId) => {
    void api.sessionClose(sessionId)
    set(forget([sessionId]))
    set((s) => {
      const tabs = s.tabs
        .map((t) => {
          if (t.id !== tabId) return t
          const i = t.panes.findIndex((p) => p.sessionId === sessionId)
          const panes = t.panes.filter((p) => p.sessionId !== sessionId)
          // Keep focus on the same pane when another one closes.
          const focused = t.focused > i ? t.focused - 1 : Math.min(t.focused, panes.length - 1)
          return { ...t, panes, focused: Math.max(0, focused) }
        })
        .filter((t) => t.panes.length > 0)
      const activeTab = tabs.some((t) => t.id === s.activeTab)
        ? s.activeTab
        : (tabs.at(-1)?.id ?? null)
      return { tabs, activeTab }
    })
  },

  closeTab: (tabId) => {
    const tab = get().tabs.find((t) => t.id === tabId)
    for (const p of tab?.panes ?? []) void api.sessionClose(p.sessionId)
    set(forget(tab?.panes.map((p) => p.sessionId) ?? []))
    set((s) => {
      const i = s.tabs.findIndex((t) => t.id === tabId)
      const tabs = s.tabs.filter((t) => t.id !== tabId)
      const activeTab = s.activeTab === tabId ? (tabs[Math.max(0, i - 1)]?.id ?? null) : s.activeTab
      return { tabs, activeTab }
    })
  },

  reconnect: async (tabId, sessionId) => {
    const tab = get().tabs.find((t) => t.id === tabId)
    const pane = tab?.panes.find((p) => p.sessionId === sessionId)
    if (!tab || !pane) return
    void api.sessionClose(sessionId)
    set(forget([sessionId]))
    try {
      const { sessionId: newId } = await api.sessionOpen({ target: pane.target, ...DEFAULT_SIZE })
      set((s) => ({
        tabs: s.tabs.map((t) =>
          t.id === tabId
            ? {
                ...t,
                panes: t.panes.map((p) =>
                  p.sessionId === sessionId
                    ? {
                        ...p,
                        sessionId: newId,
                        status: 'connecting',
                        message: undefined,
                        recording: false,
                        ...lastStatus.get(newId)
                      }
                    : p
                )
              }
            : t
        )
      }))
    } catch (err) {
      get().toast(errMsg(err), 'error')
    }
  },

  setActiveTab: (id) => set({ activeTab: id }),
  focusPane: (tabId, index) =>
    set((s) => ({ tabs: s.tabs.map((t) => (t.id === tabId ? { ...t, focused: index } : t)) })),

  toggleSftp: (tabId) =>
    set((s) => ({
      tabs: s.tabs.map((t) => {
        if (t.id !== tabId) return t
        if (t.sftp) return { ...t, sftp: undefined }
        const hostId = t.panes[t.focused]?.hostId ?? t.panes.find((p) => p.hostId)?.hostId
        return hostId ? { ...t, sftp: { hostId } } : t
      })
    })),

  toggleSide: (tabId, panel) =>
    set((s) => ({
      tabs: s.tabs.map((t) =>
        t.id === tabId ? { ...t, side: t.side === panel ? undefined : panel } : t
      )
    })),

  setLayout: (tabId, layout) =>
    set((s) => ({ tabs: s.tabs.map((t) => (t.id === tabId ? { ...t, layout } : t)) })),

  movePane: (tabId, from, to) =>
    set((s) => ({
      tabs: s.tabs.map((t) => {
        if (t.id !== tabId || from === to || !t.panes[from] || !t.panes[to]) return t
        const panes = [...t.panes]
        const [p] = panes.splice(from, 1)
        panes.splice(to, 0, p)
        return { ...t, panes, focused: to }
      })
    })),

  toggleRecording: async (sessionId) => {
    const pane = get()
      .tabs.flatMap((t) => t.panes)
      .find((p) => p.sessionId === sessionId)
    if (!pane) return
    try {
      if (pane.recording) {
        await api.recordStop(sessionId)
        get().toast(S_REC[get().lang].saved)
      } else await api.recordStart(sessionId)
      set((s) => ({
        tabs: s.tabs.map((t) => ({
          ...t,
          panes: t.panes.map((p) =>
            p.sessionId === sessionId ? { ...p, recording: !pane.recording } : p
          )
        }))
      }))
    } catch (err) {
      get().toast(errMsg(err), 'error')
    }
  },

  saveWorkspace: async (tabId, label) => {
    const tab = get().tabs.find((t) => t.id === tabId)
    const panes = tab?.panes.filter((p) => p.hostId).map((p) => ({ hostId: p.hostId! })) ?? []
    if (!tab || !panes.length) return
    await api.upsert<Workspace>('workspaces', {
      id: newId(),
      updatedAt: Date.now(),
      label,
      tabs: [{ panes, layout: tab.layout }]
    })
    get().toast(S_REC[get().lang].wsSaved)
  },

  openWorkspace: async (ws) => {
    for (const wt of ws.tabs) {
      const [first, ...rest] = wt.panes
      if (!first) continue
      await get().openSession({ kind: 'host', hostId: first.hostId })
      const tabId = get().activeTab
      if (!tabId) continue
      if (wt.layout) get().setLayout(tabId, wt.layout)
      for (const p of rest.slice(0, MAX_PANES - 1))
        await get().openSession({ kind: 'host', hostId: p.hostId }, { tabId })
    }
  },

  setHostsGroup: (id) => set({ hostsGroupId: id }),
  setHostsLayout: (layout) => {
    try {
      localStorage.setItem(LAYOUT_KEY, layout)
    } catch {
      /* storage unavailable: keep it for this run only */
    }
    set({ hostsLayout: layout })
  },

  answer: (requestId, value) => {
    void api.sessionAnswer(requestId, value)
    set((s) => ({ requests: s.requests.filter((r) => r.requestId !== requestId) }))
  },

  toast: (text, kind = 'info') => {
    const id = ++toastSeq
    set((s) => ({ toasts: [...s.toasts, { id, kind, text }] }))
    setTimeout(() => get().dismissToast(id), kind === 'error' ? 7000 : 3500)
  },
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }))
}))

/** Session output listeners keyed by session id (terminals subscribe on mount). */
const outputListeners = new Map<string, (data: string) => void>()
/** Output that arrived before the terminal mounted. */
const earlyOutput = new Map<string, string>()

export function subscribeOutput(sessionId: string, fn: (data: string) => void): () => void {
  outputListeners.set(sessionId, fn)
  const early = earlyOutput.get(sessionId)
  if (early) {
    earlyOutput.delete(sessionId)
    fn(early)
  }
  return () => {
    if (outputListeners.get(sessionId) === fn) outputListeners.delete(sessionId)
  }
}

export function initEvents(): void {
  const { getState, setState } = useStore
  bridge.on('session:event', (ev) => {
    if (ev.type === 'data') {
      const fn = outputListeners.get(ev.sessionId)
      if (fn) fn(ev.data)
      else
        earlyOutput.set(
          ev.sessionId,
          ((earlyOutput.get(ev.sessionId) ?? '') + ev.data).slice(-EARLY_MAX)
        )
      return
    }
    if (ev.type === 'status') {
      lastStatus.set(ev.sessionId, { status: ev.status, message: ev.message })
      setState((s) => ({
        tabs: s.tabs.map((t) => ({
          ...t,
          panes: t.panes.map((p) =>
            p.sessionId === ev.sessionId
              ? {
                  ...p,
                  status: ev.status,
                  message: ev.message,
                  // The main process stops recording when the session ends.
                  recording: ev.status === 'closed' || ev.status === 'error' ? false : p.recording
                }
              : p
          )
        }))
      }))
      return
    }
    // Host-key and keyboard-interactive prompts queue up and show one at a time.
    setState((s) => ({ requests: [...s.requests, ev] }))
  })
  bridge.on('vault:changed', () => void getState().refreshData())
  bridge.on('vault:locked', () => void getState().refreshStatus())
}
