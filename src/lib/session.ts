// Reine Logik rund ums Training (ohne Datenbank) – getestet in __tests__/session.test.ts
import { SetLog } from './types'

export const STALE_AFTER_H = 5        // ab hier gilt ein offenes Training als „vergessen"
export const MAX_PLAUSIBLE_MIN = 240  // längere Dauern sind fast immer vergessene Trainings

// Ist ein offenes Training liegen geblieben?
export function isStale(startedAt: string, now = Date.now()): boolean {
  return now - new Date(startedAt).getTime() > STALE_AFTER_H * 3600_000
}

// Dauer eines Trainings beim Abschließen. Normalfall: Start bis jetzt. Wurde
// das Training vergessen (Stunden/Tage offen), zählt nur bis zum letzten
// gespeicherten Satz (+2 min für den Satz selbst) – nie mehr als 4 Stunden.
export function saneDuration(startedAt: string, lastSetAt: string | null, now = Date.now()):
  { seconds: number; endedAt: string; corrected: boolean } {
  const start = new Date(startedAt).getTime()
  const raw = Math.max(0, Math.round((now - start) / 1000))
  if (!isStale(startedAt, now)) return { seconds: raw, endedAt: new Date(now).toISOString(), corrected: false }
  const last = lastSetAt ? new Date(lastSetAt).getTime() : null
  const end = last && last > start ? Math.min(last + 120_000, start + MAX_PLAUSIBLE_MIN * 60_000) : start
  return { seconds: Math.round((end - start) / 1000), endedAt: new Date(end).toISOString(), corrected: true }
}

// Für Durchschnittswerte: nur plausible Dauern (5 min bis 4 h)
export const plausibleDuration = (sec: number | null | undefined) =>
  sec != null && sec >= 5 * 60 && sec <= MAX_PLAUSIBLE_MIN * 60

// Übungen über Umbenennungen und mehrere Trainingstage hinweg zusammenführen:
// Sätze gehören zur selben Übung, wenn sie dieselbe Plan-Übung ODER denselben
// Namen teilen. Der Anzeigename ist der zuletzt verwendete.
export function groupExercises<T extends Pick<SetLog, 'plan_exercise_id' | 'exercise_name' | 'session_id'>>(
  logs: T[], sessionTime: (sessionId: string) => string
): { name: string; logs: T[] }[] {
  const parent = new Map<string, string>()
  const find = (x: string): string => {
    let r = x
    while (parent.get(r) !== r) r = parent.get(r)!
    parent.set(x, r)
    return r
  }
  const add = (x: string) => { if (!parent.has(x)) parent.set(x, x) }
  const union = (a: string, b: string) => { add(a); add(b); const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb) }
  const nameKey = (l: T) => `n:${l.exercise_name.trim().toLowerCase()}`
  logs.forEach(l => {
    add(nameKey(l))
    if (l.plan_exercise_id) union(`i:${l.plan_exercise_id}`, nameKey(l))
  })
  const groups = new Map<string, T[]>()
  logs.forEach(l => {
    const root = find(nameKey(l))
    if (!groups.has(root)) groups.set(root, [])
    groups.get(root)!.push(l)
  })
  return [...groups.values()].map(list => {
    const latest = list.reduce((a, b) => sessionTime(b.session_id) > sessionTime(a.session_id) ? b : a)
    return { name: latest.exercise_name, logs: list }
  }).sort((a, b) => a.name.localeCompare(b.name, 'de'))
}

// Geschätztes Einer-Maximum (Epley)
export const e1rm = (weight: number, reps: number) => weight * (1 + reps / 30)
