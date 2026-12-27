// Kalorien- und Makro-Ziel aus Einstellungen, Trainingslast und aktuellem
// Gewicht – eine Quelle für „Heute", Kalorien-Seite und Rückblick.
import { Settings } from './types'
import { TrainingLoad } from './db'
import { calorieTarget, macroTargets, GoalType, CalorieBreakdown, MacroTargets } from './health'

export type Targets = {
  breakdown: CalorieBreakdown | null
  target: number | null          // effektives Tagesziel (Override oder berechnet)
  macros: MacroTargets | null
  plannedWpw: number
}

export function computeTargets(settings: Settings | null, load: TrainingLoad | null, currentWeight: number | null): Targets {
  const plannedWpw = settings?.planned_workouts ?? load?.plannedPerWeek ?? Math.round(load?.observedPerWeek ?? 0)
  const breakdown = settings?.birth_year && settings.height_cm && currentWeight && load
    ? calorieTarget({
        weightKg: currentWeight, heightCm: Number(settings.height_cm), birthYear: settings.birth_year,
        sex: settings.sex ?? 'm', goal: (settings.goal_type ?? 'maintain') as GoalType,
        trainingLink: settings.calorie_training_link, workoutsPerWeek: plannedWpw,
        avgSessionMin: load.avgSessionMin, avgTonnageKg: load.avgTonnageKg
      })
    : null
  const target = settings?.calorie_override ?? breakdown?.target ?? null
  const macros = target != null && currentWeight
    ? macroTargets(target, currentWeight, (breakdown?.adjust ?? 0) < 0)
    : null
  return { breakdown, target, macros, plannedWpw }
}
