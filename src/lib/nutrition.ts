// Reine Logik rund um Kalorien-Einträge – getestet in __tests__/nutrition.test.ts
import { CalorieLog } from './types'

export const entryName = (l: Pick<CalorieLog, 'product_name' | 'label'>) => (l.product_name ?? l.label ?? '').trim()

export type Favorite = {
  key: string; name: string; kcal: number; count: number; lastDay: string
  sample: CalorieLog
}

// „Zuletzt & häufig": Einträge mit gleichem Namen zusammenfassen (es gilt der
// zuletzt eingetragene Stand) und nach Häufigkeit und Aktualität ordnen.
// Namenlose Einträge und geplante (Zukunft) bleiben außen vor.
export function favorites(logs: CalorieLog[], today: string, max = 6): Favorite[] {
  const map = new Map<string, Favorite>()
  logs.forEach(l => {
    const name = entryName(l)
    if (!name || l.day > today) return
    const key = name.toLowerCase()
    const f = map.get(key)
    if (!f) map.set(key, { key, name, kcal: Math.round(Number(l.kcal)), count: 1, lastDay: l.day, sample: l })
    else {
      f.count++
      if (l.day > f.lastDay || (l.day === f.lastDay && l.logged_at > f.sample.logged_at)) {
        f.lastDay = l.day; f.sample = l; f.name = name; f.kcal = Math.round(Number(l.kcal))
      }
    }
  })
  const daysAgo = (day: string) => Math.max(0, Math.round((Date.parse(today) - Date.parse(day)) / 86400000))
  // Häufigkeit zählt, verblasst aber: ein Eintrag von vor 3 Wochen ist halb so viel wert
  const score = (f: Favorite) => f.count * Math.pow(0.5, daysAgo(f.lastDay) / 21) + (daysAgo(f.lastDay) <= 1 ? 0.5 : 0)
  return [...map.values()].sort((a, b) => score(b) - score(a) || b.lastDay.localeCompare(a.lastDay)).slice(0, max)
}

// Kopie eines früheren Eintrags für einen (neuen) Tag
export function copyEntry(l: CalorieLog, day: string): Partial<CalorieLog> {
  return {
    user_id: l.user_id, day, kcal: l.kcal, label: l.label, source: l.source, barcode: l.barcode,
    product_name: l.product_name, amount_g: l.amount_g, protein_g: l.protein_g, carbs_g: l.carbs_g,
    fat_g: l.fat_g, image_url: l.image_url
  }
}

const r1 = (v: number) => Math.round(v * 10) / 10

// Kalorien eines Eintrags korrigieren: Makros und Menge im selben Verhältnis
// mitziehen, damit Protein/KH/Fett-Summen stimmig bleiben.
export function rescaleEntry(l: CalorieLog, newKcal: number): Partial<CalorieLog> {
  const old = Number(l.kcal)
  const patch: Partial<CalorieLog> = { kcal: Math.round(newKcal) }
  if (!(old > 0) || !(newKcal >= 0)) return patch
  const f = newKcal / old
  if (l.protein_g != null) patch.protein_g = r1(Number(l.protein_g) * f)
  if (l.carbs_g != null) patch.carbs_g = r1(Number(l.carbs_g) * f)
  if (l.fat_g != null) patch.fat_g = r1(Number(l.fat_g) * f)
  if (l.amount_g != null) patch.amount_g = Math.round(Number(l.amount_g) * f)
  return patch
}
// … oder die Menge ändern: kcal und Makros folgen
export function rescaleByAmount(l: CalorieLog, newAmount: number): Partial<CalorieLog> {
  const old = Number(l.amount_g)
  if (!(old > 0) || !(newAmount > 0)) return {}
  const f = newAmount / old
  return {
    amount_g: Math.round(newAmount), kcal: Math.round(Number(l.kcal) * f),
    protein_g: l.protein_g != null ? r1(Number(l.protein_g) * f) : null,
    carbs_g: l.carbs_g != null ? r1(Number(l.carbs_g) * f) : null,
    fat_g: l.fat_g != null ? r1(Number(l.fat_g) * f) : null
  }
}
