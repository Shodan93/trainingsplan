import { useSyncExternalStore } from 'react'

// Zustand des Plus-Schnellzugriffs (von überall aus zu öffnen)
export type QuickTab = 'Kalorien' | 'Gewicht'
let state: { open: boolean; tab: QuickTab | null } = { open: false, tab: null }
const subs = new Set<() => void>()
const set = (s: typeof state) => { state = s; subs.forEach(fn => fn()) }

export const openQuick = (tab: QuickTab | null = null) => set({ open: true, tab })
export const closeQuick = () => set({ open: false, tab: null })
export function useQuick() {
  return useSyncExternalStore((fn) => { subs.add(fn); return () => { subs.delete(fn) } }, () => state)
}
