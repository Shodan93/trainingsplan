import { getCompletedSessionTimes, getWeeklyTargets, getWeighTimes } from './db'
import { dayStreak, weekStreak, weekStartOf, addDays, DayStreak, WeekStreak } from './streaks'
import { localDateISO, todayISO } from './utils'

const WEEKS_BACK = 60

export type StreakSource = { sessionTimes: string[]; targets: Record<string, number> }

// Rohdaten für die Wochen-Serie: Trainings und Wochenziele der letzten gut 13 Monate
export async function loadStreakSource(uid: string): Promise<StreakSource> {
  const since = addDays(weekStartOf(todayISO()), -7 * WEEKS_BACK)
  const [sessionTimes, rows] = await Promise.all([
    getCompletedSessionTimes(uid, new Date(since + 'T00:00:00').toISOString()),
    getWeeklyTargets(uid, since)
  ])
  const targets: Record<string, number> = {}
  for (const r of rows) targets[r.week_start] = r.target_workouts
  return { sessionTimes, targets }
}

export function weekStreakFrom(src: StreakSource, fallbackTarget: number, today = todayISO()): WeekStreak {
  return weekStreak({
    sessionDays: src.sessionTimes.map(t => localDateISO(new Date(t))),
    targets: src.targets, fallbackTarget, today
  })
}

export function weighStreakFrom(times: string[], today = todayISO()): DayStreak {
  return dayStreak(times.map(t => localDateISO(new Date(t))), today)
}

export async function loadWeighStreak(uid: string, extraTimes: string[] = []): Promise<DayStreak> {
  return weighStreakFrom([...extraTimes, ...await getWeighTimes(uid)])
}
