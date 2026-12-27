import { describe, it, expect } from 'vitest'
import { isStale, saneDuration, plausibleDuration, groupExercises, e1rm } from '../session'

const T0 = Date.parse('2026-11-18T18:00:00Z')
const iso = (ms: number) => new Date(ms).toISOString()
const H = 3600_000

describe('Trainingsdauer', () => {
  it('normales Training: Start bis jetzt', () => {
    const d = saneDuration(iso(T0), iso(T0 + 60 * 60_000), T0 + 65 * 60_000)
    expect(d).toMatchObject({ seconds: 65 * 60, corrected: false })
  })
  it('vergessenes Training (2 Tage offen): zählt bis zum letzten Satz + 2 min', () => {
    const d = saneDuration(iso(T0), iso(T0 + 58 * 60_000), T0 + 47.5 * H)
    expect(d.corrected).toBe(true)
    expect(d.seconds).toBe(60 * 60)
    expect(d.endedAt).toBe(iso(T0 + 60 * 60_000))
  })
  it('vergessen und Sätze erst Tage später nachgetragen: höchstens 4 Stunden', () => {
    const d = saneDuration(iso(T0), iso(T0 + 30 * H), T0 + 31 * H)
    expect(d.seconds).toBe(4 * 3600)
  })
  it('vergessen ohne Sätze: Dauer 0', () => {
    expect(saneDuration(iso(T0), null, T0 + 10 * H)).toMatchObject({ seconds: 0, corrected: true })
  })
  it('isStale ab 5 Stunden', () => {
    expect(isStale(iso(T0), T0 + 4.9 * H)).toBe(false)
    expect(isStale(iso(T0), T0 + 5.1 * H)).toBe(true)
  })
  it('plausible Dauern: 5 Minuten bis 4 Stunden', () => {
    expect(plausibleDuration(60 * 60)).toBe(true)
    expect(plausibleDuration(5224 * 60)).toBe(false)   // echter Ausreißer aus den Daten (87 h)
    expect(plausibleDuration(120)).toBe(false)
    expect(plausibleDuration(null)).toBe(false)
  })
})

describe('Übungen zusammenführen', () => {
  const time: Record<string, string> = { s1: '2026-09-01', s2: '2026-10-01', s3: '2026-11-01' }
  const t = (id: string) => time[id]
  const log = (session_id: string, plan_exercise_id: string | null, exercise_name: string) => ({ session_id, plan_exercise_id, exercise_name })

  it('Umbenennung: gleiche Plan-Übung mit altem und neuem Namen ist EINE Übung mit neuestem Namen', () => {
    const g = groupExercises([log('s1', 'e1', 'Hip Thrust'), log('s2', 'e1', 'Hip Thrust'), log('s3', 'e1', 'Glute Drive')], t)
    expect(g).toHaveLength(1)
    expect(g[0].name).toBe('Glute Drive')
    expect(g[0].logs).toHaveLength(3)
  })
  it('gleicher Name an zwei Trainingstagen (zwei Plan-Übungen) ist EINE Übung', () => {
    const g = groupExercises([log('s1', 'mo', 'Bankdrücken'), log('s2', 'fr', 'Bankdrücken')], t)
    expect(g).toHaveLength(1)
  })
  it('verschiedene Übungen bleiben getrennt, Groß-/Kleinschreibung egal', () => {
    const g = groupExercises([log('s1', 'a', 'Rudern'), log('s2', null, 'rudern'), log('s2', 'b', 'Latzug')], t)
    expect(g.map(x => x.name).sort()).toEqual(['Latzug', 'rudern'])
  })
  it('e1RM nach Epley', () => {
    expect(Math.round(e1rm(100, 5))).toBe(117)
  })
})
