// Wochenrückblick: die letzten 7 vollen Tage in drei Zahlen und EINER
// Empfehlung. Reine Logik – getestet in __tests__/review.test.ts
import { CalorieLog } from './types'

export type ReviewInput = {
  today: string                                   // YYYY-MM-DD (lokal)
  logs: Pick<CalorieLog, 'day' | 'kcal' | 'protein_g'>[]
  kcalTarget: number | null
  proteinTarget: number | null
  goal: string | null                             // cut | lose | maintain | lean_bulk
  workouts7: number                               // Trainings (Kraft + Ausdauer) in den letzten 7 Tagen
  workoutTarget: number
  weightPerWeek: number | null                    // Trend in kg/Woche
}
export type Review = {
  daysLogged: number
  avgKcal: number | null
  avgProtein: number | null
  workouts: number
  workoutTarget: number
  weightPerWeek: number | null
  tone: 'good' | 'warn' | 'info'
  tip: string
}

const addDays = (day: string, n: number) => {
  const d = new Date(day + 'T12:00:00')
  d.setDate(d.getDate() + n)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function weekReview(inp: ReviewInput): Review {
  const from = addDays(inp.today, -7), to = addDays(inp.today, -1)
  const byDay = new Map<string, { kcal: number; protein: number }>()
  inp.logs.forEach(l => {
    if (l.day < from || l.day > to) return
    const d = byDay.get(l.day) ?? { kcal: 0, protein: 0 }
    d.kcal += Number(l.kcal) || 0
    d.protein += Number(l.protein_g) || 0
    byDay.set(l.day, d)
  })
  const days = [...byDay.values()]
  const daysLogged = days.length
  const avgKcal = daysLogged ? Math.round(days.reduce((a, d) => a + d.kcal, 0) / daysLogged) : null
  const avgProtein = daysLogged ? Math.round(days.reduce((a, d) => a + d.protein, 0) / daysLogged) : null
  const base = { daysLogged, avgKcal, avgProtein, workouts: inp.workouts7, workoutTarget: inp.workoutTarget, weightPerWeek: inp.weightPerWeek }
  const de = (n: number, digits = 1) => n.toLocaleString('de-DE', { minimumFractionDigits: digits, maximumFractionDigits: digits })

  // Genau eine Empfehlung – die wichtigste zuerst
  const missing = inp.workoutTarget - inp.workouts7
  if (missing >= 2) {
    return { ...base, tone: 'warn', tip: `Nur ${inp.workouts7} von ${inp.workoutTarget} Trainings in den letzten 7 Tagen. Plane das nächste fest ein – Regelmäßigkeit schlägt Perfektion.` }
  }
  if (daysLogged < 5) {
    return { ...base, tone: 'info', tip: `Kalorien nur an ${daysLogged} von 7 Tagen eingetragen. Ab 5 Tagen sind Schnitt und Empfehlung belastbar.` }
  }
  const diff = inp.kcalTarget != null && avgKcal != null ? avgKcal - inp.kcalTarget : null
  const losing = inp.goal === 'cut' || inp.goal === 'lose'
  if (losing && diff != null && diff > 150 && (inp.weightPerWeek == null || inp.weightPerWeek > -0.1)) {
    return { ...base, tone: 'warn', tip: `Im Schnitt ${diff} kcal über dem Ziel, das Gewicht bewegt sich kaum. Eine Mahlzeit pro Tag kleiner planen reicht meist.` }
  }
  if (losing && inp.weightPerWeek != null && inp.weightPerWeek < -1) {
    return { ...base, tone: 'warn', tip: `Du verlierst ${de(Math.abs(inp.weightPerWeek))} kg pro Woche – das ist schneller als muskelschonend. Etwas mehr essen schützt die Kraft.` }
  }
  if (diff != null && diff < -400) {
    return { ...base, tone: 'warn', tip: `Im Schnitt ${Math.abs(diff)} kcal unter dem Ziel. So wenig kostet Leistung im Training – iss näher ans Ziel heran.` }
  }
  if (inp.goal === 'lean_bulk' && inp.weightPerWeek != null && inp.weightPerWeek < 0.05 && diff != null && diff < 0) {
    return { ...base, tone: 'warn', tip: 'Für den Aufbau fehlt der Überschuss: Gewicht stagniert und du liegst unter dem Ziel. Täglich einen Snack ergänzen.' }
  }
  if (inp.proteinTarget != null && avgProtein != null && avgProtein < inp.proteinTarget * 0.8) {
    return { ...base, tone: 'warn', tip: `Protein im Schnitt ${avgProtein} g, Ziel ${inp.proteinTarget} g. Eine proteinreiche Mahlzeit mehr pro Tag schließt die Lücke.` }
  }
  if (missing === 1) {
    return { ...base, tone: 'info', tip: `Ernährung passt. Noch ein Training bis zum Wochenziel von ${inp.workoutTarget}.` }
  }
  return { ...base, tone: 'good', tip: 'Starke Woche: Training, Kalorien und Protein liegen im Ziel. Genau so weitermachen.' }
}
