import { create } from 'zustand'
import { translateError } from '@shared/i18n'
import {
  DEFAULT_SETTINGS,
  type AppSettings,
  type BootstrapInfo,
  type DashboardSnapshot,
  type LanSessionStatus,
  type LockState,
  type StorageState
} from '@shared/types'
import { getApi } from '../lib/api'

export type NavView = 'overview' | 'cards' | 'ledger' | 'installments' | 'settings'

export interface ToastItem {
  id: string
  kind: 'success' | 'error' | 'info'
  message: string
}

interface AppState {
  bootstrapped: boolean
  loading: boolean
  bootstrap: BootstrapInfo | null
  settings: AppSettings
  lock: LockState
  storage: StorageState
  snapshot: DashboardSnapshot | null
  snapshotRevision: number
  activeView: NavView
  lanStatus: LanSessionStatus
  toasts: ToastItem[]

  init: () => Promise<void>
  refreshSnapshot: () => Promise<void>
  refreshLockState: () => Promise<void>
  updateSettings: (patch: Partial<AppSettings>) => Promise<boolean>
  setActiveView: (view: NavView) => void
  setLock: (lock: LockState) => void
  setSettings: (settings: AppSettings) => void
  setStorage: (storage: StorageState) => void
  setLanStatus: (status: LanSessionStatus) => void
  pushToast: (kind: ToastItem['kind'], message: string) => void
  dismissToast: (id: string) => void
}

const DEFAULT_LOCK: LockState = {
  pinEnabled: false,
  locked: false,
  failedAttempts: 0,
  lockoutUntil: 0
}

const DEFAULT_STORAGE: StorageState = {
  mode: 'ok',
  issue: 'none',
  quarantineName: null
}

let toastCounter = 0

export const useAppStore = create<AppState>((set, get) => ({
  bootstrapped: false,
  loading: true,
  bootstrap: null,
  settings: DEFAULT_SETTINGS,
  lock: DEFAULT_LOCK,
  storage: DEFAULT_STORAGE,
  snapshot: null,
  snapshotRevision: 0,
  activeView: 'overview',
  lanStatus: { state: 'idle' },
  toasts: [],

  init: async () => {
    set({ loading: true })
    try {
      const api = getApi()
      const bootRes = await api.getBootstrap()
      if (!bootRes.ok) {
        set({ bootstrapped: true, loading: false })
        get().pushToast('error', translateError(get().settings.locale, bootRes.code))
        return
      }
      const info = bootRes.data
      set({
        bootstrap: info,
        settings: info.settings,
        lock: info.lock,
        storage: info.storage,
        bootstrapped: true
      })

      if (!info.lock.locked) {
        const snapRes = await api.getSnapshot()
        if (snapRes.ok) {
          set((s) => ({
            snapshot: snapRes.data,
            snapshotRevision: s.snapshotRevision + 1,
            loading: false
          }))
        } else {
          set({ loading: false })
        }
      } else {
        set({ snapshot: null, loading: false })
      }
    } catch {
      set({ bootstrapped: true, loading: false })
    }
  },

  refreshSnapshot: async () => {
    if (get().lock.locked) return
    const res = await getApi().getSnapshot()
    if (res.ok) {
      set((s) => ({
        snapshot: res.data,
        snapshotRevision: s.snapshotRevision + 1
      }))
    } else if (res.code === 'LOCKED') {
      await get().refreshLockState()
    }
  },

  refreshLockState: async () => {
    const res = await getApi().getLockState()
    if (res.ok) {
      const wasLocked = get().lock.locked
      set({ lock: res.data })
      if (res.data.locked) {
        set({ snapshot: null })
      } else if (wasLocked && !res.data.locked) {
        await get().refreshSnapshot()
      }
    }
  },

  updateSettings: async (patch) => {
    const res = await getApi().updateSettings(patch)
    if (res.ok) {
      set({ settings: res.data })
      return true
    }
    get().pushToast('error', translateError(get().settings.locale, res.code))
    return false
  },

  setActiveView: (view) => set({ activeView: view }),

  setLock: (lock) => {
    set((s) => ({
      lock,
      snapshot: lock.locked ? null : s.snapshot
    }))
  },

  setSettings: (settings) => set({ settings }),

  setStorage: (storage) =>
    set((s) => ({
      storage,
      bootstrap: s.bootstrap ? { ...s.bootstrap, storage } : s.bootstrap
    })),

  setLanStatus: (status) => set({ lanStatus: status }),

  pushToast: (kind, message) => {
    const id = `toast-${++toastCounter}`
    set((s) => ({
      toasts: [...s.toasts.slice(-3), { id, kind, message }]
    }))
    setTimeout(() => {
      get().dismissToast(id)
    }, 4200)
  },

  dismissToast: (id) =>
    set((s) => ({
      toasts: s.toasts.filter((item) => item.id !== id)
    }))
}))
