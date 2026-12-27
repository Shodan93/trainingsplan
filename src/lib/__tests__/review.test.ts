import { describe, it, expect } from 'vitest'
import { weekReview, ReviewInput } from '../review'

const today = '2026-12-27'
const days = (n: number, kcal: number, protein = 180) => Array.from({ length: n }, (_, i) => {
  const d = new Date('2026-12-26T12:00:00'); d.setDate(d.getDate() - i)
  return { day: d.toISOString().slice(0, 10), kcal, protein_g: protein }
})
const base: ReviewInput = { today, logs: days(7, 2400), kcalTarget: 2450, proteinTarget: 190, goal: 'cut', workouts7: 4, workoutTarget: 4, weightPerWeek: -0.4 }

describe('Wochenrückblick', () => {
  it('alles im Ziel → Lob', () => {
    const r = weekReview(base)
    expect(r.tone).toBe('good')
    expect(r).toMatchObject({ daysLogged: 7, avgKcal: 2400, workouts: 4 })
  })
  it('heute und Zukunft zählen nicht mit', () => {
    const r = weekReview({ ...base, logs: [...days(7, 2400), { day: today, kcal: 9000, protein_g: 0 }] })
    expect(r.avgKcal).toBe(2400)
  })
  it('zwei Trainings zu wenig hat Vorrang', () => {
    expect(weekReview({ ...base, workouts7: 2 }).tip).toMatch(/2 von 4 Trainings/)
  })
  it('zu wenige Tage eingetragen', () => {
    expect(weekReview({ ...base, logs: days(3, 2400) }).tip).toMatch(/3 von 7 Tagen/)
  })
  it('Cut, über Ziel und Gewicht steht → Hinweis auf Überschuss', () => {
    const r = weekReview({ ...base, logs: days(7, 2800), weightPerWeek: 0 })
    expect(r.tone).toBe('warn'); expect(r.tip).toMatch(/350 kcal über/)
  })
  it('zu schnelle Abnahme', () => {
    expect(weekReview({ ...base, weightPerWeek: -1.4 }).tip).toMatch(/1,4 kg pro Woche/)
  })
  it('deutlich unter Ziel', () => {
    expect(weekReview({ ...base, logs: days(7, 1900) }).tip).toMatch(/550 kcal unter/)
  })
  it('Protein zu niedrig', () => {
    expect(weekReview({ ...base, logs: days(7, 2400, 120) }).tip).toMatch(/Protein im Schnitt 120 g/)
  })
  it('ein Training fehlt → freundlicher Hinweis', () => {
    expect(weekReview({ ...base, workouts7: 3 })).toMatchObject({ tone: 'info' })
  })
  it('ohne Daten keine Abstürze', () => {
    const r = weekReview({ ...base, logs: [], kcalTarget: null, proteinTarget: null, weightPerWeek: null })
    expect(r.avgKcal).toBeNull()
  })
})
