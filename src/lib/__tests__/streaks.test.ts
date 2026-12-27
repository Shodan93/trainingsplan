import { describe, it, expect } from 'vitest'
import { dayStreak, weekStreak, weekStartOf, addDays, nextMilestone } from '../streaks'

const TODAY = '2026-12-27' // Sonntag
const back = (n: number) => addDays(TODAY, -n)

describe('Datumshelfer', () => {
  it('Wochenstart ist der Montag, auch über Jahres- und Zeitumstellungsgrenzen', () => {
    expect(weekStartOf('2026-12-27')).toBe('2026-12-21')
    expect(weekStartOf('2026-12-21')).toBe('2026-12-21')
    expect(weekStartOf('2027-01-01')).toBe('2026-12-28')
    expect(addDays('2026-03-28', 2)).toBe('2026-03-30') // Zeitumstellung am 29.03.
    expect(addDays('2026-10-24', 2)).toBe('2026-10-26') // Zeitumstellung am 25.10.
  })
})

describe('Wiege-Serie', () => {
  it('zählt aufeinanderfolgende Tage bis heute', () => {
    const s = dayStreak([back(0), back(1), back(2)], TODAY)
    expect(s).toMatchObject({ current: 3, best: 3, doneToday: true, alive: true })
  })
  it('bleibt bis zum Tagesende bestehen, wenn heute noch nicht gewogen wurde', () => {
    const s = dayStreak([back(1), back(2), back(3), back(4)], TODAY)
    expect(s).toMatchObject({ current: 4, doneToday: false, alive: true })
  })
  it('reißt nach einem ausgelassenen Tag', () => {
    const s = dayStreak([back(2), back(3), back(4)], TODAY)
    expect(s).toMatchObject({ current: 0, best: 3, alive: false })
  })
  it('mehrere Messungen am selben Tag zählen einmal', () => {
    expect(dayStreak([back(0), back(0), back(1)], TODAY).current).toBe(2)
  })
  it('merkt sich den Bestwert aus früheren Serien', () => {
    const old = Array.from({ length: 10 }, (_, i) => back(30 + i))
    const s = dayStreak([...old, back(0), back(1)], TODAY)
    expect(s.current).toBe(2)
    expect(s.best).toBe(10)
  })
  it('liefert die letzten 7 Tage mit heute als letztem Eintrag', () => {
    const s = dayStreak([back(0), back(2)], TODAY)
    expect(s.last7.map(d => d.done)).toEqual([false, false, false, false, true, false, true])
    expect(s.last7[6].day).toBe(TODAY)
  })
  it('ohne Einträge ist alles null', () => {
    expect(dayStreak([], TODAY)).toMatchObject({ current: 0, best: 0, doneToday: false, alive: false })
  })
})

describe('Wochen-Serie', () => {
  const mon = weekStartOf(TODAY) // 2026-12-21
  // n Trainings in der Woche, die k Wochen zurückliegt
  const week = (k: number, n: number) => Array.from({ length: n }, (_, i) => addDays(mon, -7 * k + i))

  it('zählt Wochen mit erreichtem Ziel, die laufende Woche erst wenn geschafft', () => {
    const s = weekStreak({ sessionDays: [...week(0, 2), ...week(1, 4), ...week(2, 4)], targets: {}, fallbackTarget: 4, today: TODAY })
    expect(s.current).toBe(2)
    expect(s.thisWeek).toMatchObject({ done: 2, target: 4, met: false })
  })
  it('laufende Woche zählt mit, sobald das Ziel erreicht ist', () => {
    const s = weekStreak({ sessionDays: [...week(0, 4), ...week(1, 4)], targets: {}, fallbackTarget: 4, today: TODAY })
    expect(s.current).toBe(2)
    expect(s.thisWeek.met).toBe(true)
  })
  it('eine verfehlte Woche unterbricht die Serie', () => {
    const s = weekStreak({ sessionDays: [...week(1, 4), ...week(2, 1), ...week(3, 4), ...week(4, 4), ...week(5, 4)], targets: {}, fallbackTarget: 4, today: TODAY })
    expect(s.current).toBe(1)
    expect(s.best).toBe(3)
  })
  it('nutzt das Ziel der jeweiligen Woche, sonst das nächstliegende bekannte', () => {
    const targets = { [addDays(mon, -14)]: 3 }
    const s = weekStreak({ sessionDays: [...week(1, 3), ...week(2, 3)], targets, fallbackTarget: 5, today: TODAY })
    expect(s.current).toBe(2)            // Woche -1 erbt Ziel 3 aus Woche -2
    expect(s.thisWeek.target).toBe(3)
  })
  it('erkennt, dass das Wochenziel heute erreicht wurde', () => {
    const days = [addDays(mon, 0), addDays(mon, 2), addDays(mon, 4), TODAY]
    expect(weekStreak({ sessionDays: days, targets: {}, fallbackTarget: 4, today: TODAY }).reachedToday).toBe(true)
    // schon gestern erreicht → heute kein neuer Anlass
    const earlier = [addDays(mon, 0), addDays(mon, 1), addDays(mon, 2), addDays(mon, 3)]
    expect(weekStreak({ sessionDays: earlier, targets: {}, fallbackTarget: 4, today: TODAY }).reachedToday).toBe(false)
  })
  it('liefert die letzten Wochen mit der aktuellen zuletzt', () => {
    const s = weekStreak({ sessionDays: week(1, 4), targets: {}, fallbackTarget: 4, today: TODAY, recentWeeks: 4 })
    expect(s.recent.map(w => w.met)).toEqual([false, false, true, false])
    expect(s.recent[3].weekStart).toBe(mon)
  })
  it('Ziel 0 wird wie 1 behandelt – leere Wochen zählen nie', () => {
    const s = weekStreak({ sessionDays: [], targets: { [mon]: 0 }, fallbackTarget: 0, today: TODAY })
    expect(s.current).toBe(0)
    expect(s.thisWeek.met).toBe(false)
  })
})

describe('Meilensteine', () => {
  it('nennt den nächsten Meilenstein', () => {
    expect(nextMilestone(5, [3, 7, 14])).toBe(7)
    expect(nextMilestone(7, [3, 7, 14])).toBe(14)
    expect(nextMilestone(20, [3, 7, 14])).toBeNull()
  })
})
