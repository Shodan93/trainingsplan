// Serien: tägliches Wiegen und durchgezogene Trainingswochen.
// Reine Funktionen auf lokalen Datumsangaben (JJJJ-MM-TT), damit sie testbar bleiben.

export const DAY_MILESTONES = [3, 7, 14, 21, 30, 50, 75, 100, 150, 200, 300, 365]
export const WEEK_MILESTONES = [2, 4, 8, 12, 16, 26, 39, 52]

function parse(iso: string) {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(y, m - 1, d, 12)
}
function fmt(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
export function addDays(iso: string, n: number) {
  const d = parse(iso)
  d.setDate(d.getDate() + n)
  return fmt(d)
}
// Montag der Woche, in der der Tag liegt
export function weekStartOf(iso: string) {
  const d = parse(iso)
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7))
  return fmt(d)
}

export type DayStreak = {
  current: number        // Tage in Folge (heute zählt, sobald erledigt; sonst läuft die Serie bis gestern weiter)
  best: number
  doneToday: boolean
  alive: boolean         // Serie besteht noch (heute oder gestern erledigt)
  last7: { day: string; done: boolean }[]   // die letzten 7 Tage, heute zuletzt
}

export function dayStreak(days: Iterable<string>, today: string): DayStreak {
  const set = new Set(days)
  const doneToday = set.has(today)
  let current = 0
  for (let d = doneToday ? today : addDays(today, -1); set.has(d); d = addDays(d, -1)) current++

  let best = current
  const sorted = [...set].filter(d => d <= today).sort()
  let run = 0
  let prev: string | null = null
  for (const d of sorted) {
    run = prev != null && addDays(prev, 1) === d ? run + 1 : 1
    if (run > best) best = run
    prev = d
  }
  const last7 = Array.from({ length: 7 }, (_, i) => {
    const day = addDays(today, i - 6)
    return { day, done: set.has(day) }
  })
  return { current, best, doneToday, alive: current > 0, last7 }
}

export type WeekInfo = { weekStart: string; done: number; target: number; met: boolean }
export type WeekStreak = {
  current: number        // Wochen in Folge mit erreichtem Ziel (laufende Woche zählt, sobald geschafft)
  best: number
  thisWeek: WeekInfo
  recent: WeekInfo[]     // die letzten Wochen, aktuelle zuletzt
  reachedToday: boolean  // das Wochenziel wurde heute erreicht
}

export function weekStreak(input: {
  sessionDays: string[]                 // ein Eintrag pro abgeschlossenem Training (lokales Datum)
  targets: Record<string, number>       // Wochenstart → Ziel
  fallbackTarget: number
  today: string
  recentWeeks?: number
}): WeekStreak {
  const { sessionDays, targets, today } = input
  const thisStart = weekStartOf(today)
  const counts = new Map<string, number>()
  for (const d of sessionDays) {
    if (d > today) continue
    const w = weekStartOf(d)
    counts.set(w, (counts.get(w) ?? 0) + 1)
  }
  // Ziel einer Woche: eigener Eintrag, sonst das zeitlich nächste bekannte Ziel, sonst Standard
  const known = Object.keys(targets).sort()
  const targetFor = (w: string) => {
    if (targets[w] != null) return Math.max(1, targets[w])
    let earlier: string | null = null
    for (const k of known) { if (k < w) earlier = k; else break }
    const later = known.find(k => k > w)
    const pick = earlier ?? later
    return Math.max(1, pick != null ? targets[pick] : input.fallbackTarget)
  }
  const info = (w: string): WeekInfo => {
    const done = counts.get(w) ?? 0
    const target = targetFor(w)
    return { weekStart: w, done, target, met: done >= target }
  }

  const thisWeek = info(thisStart)
  let current = 0
  for (let w = thisWeek.met ? thisStart : addDays(thisStart, -7); info(w).met; w = addDays(w, -7)) current++

  let best = current
  const first = [...counts.keys()].sort()[0]
  if (first) {
    let run = 0
    for (let w = first; w <= thisStart; w = addDays(w, 7)) {
      run = info(w).met ? run + 1 : 0
      if (run > best) best = run
    }
  }
  const n = input.recentWeeks ?? 6
  const recent = Array.from({ length: n }, (_, i) => info(addDays(thisStart, (i - n + 1) * 7)))

  // Heute erreicht: Ziel erfüllt, und ohne die heutigen Trainings wäre es das noch nicht
  const todayCount = sessionDays.filter(d => d === today).length
  const reachedToday = thisWeek.met && todayCount > 0 && thisWeek.done - todayCount < thisWeek.target
  return { current, best, thisWeek, recent, reachedToday }
}

// Nächster Meilenstein über dem aktuellen Stand (null, wenn alle erreicht sind)
export function nextMilestone(current: number, milestones: number[]) {
  return milestones.find(m => m > current) ?? null
}
export function isMilestone(current: number, milestones: number[]) {
  return milestones.includes(current)
}
