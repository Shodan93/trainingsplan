import { describe, it, expect } from 'vitest'
import { favorites, copyEntry, rescaleEntry, rescaleByAmount } from '../nutrition'
import { CalorieLog } from '../types'
import { parseNum, fmtNum, numInput } from '../utils'
import { suggestExercises } from '../exercises'

const log = (p: Partial<CalorieLog>): CalorieLog => ({
  id: Math.random().toString(36), user_id: 'u', logged_at: `${p.day ?? '2026-12-01'}T12:00:00Z`, day: '2026-12-01', kcal: 100,
  label: null, source: 'manual', barcode: null, product_name: null, amount_g: null, protein_g: null, carbs_g: null, fat_g: null, image_url: null, ...p
})

describe('Zuletzt & häufig', () => {
  const today = '2026-12-27'
  it('fasst gleiche Einträge zusammen und ordnet nach Häufigkeit/Aktualität', () => {
    const logs = [
      ...['2026-12-20', '2026-12-22', '2026-12-24', '2026-12-26'].map(day => log({ day, label: 'Proteinshake', kcal: 250 })),
      log({ day: '2026-12-26', label: 'Pizza', kcal: 900 }),
      log({ day: '2026-11-01', label: 'Alter Eintrag', kcal: 300 })
    ]
    const f = favorites(logs, today)
    expect(f[0]).toMatchObject({ name: 'Proteinshake', kcal: 250, count: 4 })
    expect(f.map(x => x.name)).toEqual(['Proteinshake', 'Pizza', 'Alter Eintrag'])
  })
  it('lässt namenlose und geplante (künftige) Einträge weg', () => {
    const f = favorites([log({ day: '2026-12-26', kcal: 500 }), log({ day: '2026-12-30', label: 'Geplant', kcal: 400 })], today)
    expect(f).toHaveLength(0)
  })
  it('gleicher Name mit wechselnden Kalorien ist EIN Favorit mit dem zuletzt eingetragenen Wert', () => {
    const f = favorites([log({ day: '2026-12-25', label: 'Mittagessen', kcal: 900 }), log({ day: '2026-12-26', label: 'mittagessen', kcal: 760 })], today)
    expect(f).toHaveLength(1)
    expect(f[0]).toMatchObject({ kcal: 760, count: 2, name: 'mittagessen' })
  })
  it('Produktname hat Vorrang vor der Bezeichnung', () => {
    expect(favorites([log({ day: '2026-12-26', label: 'x', product_name: 'Skyr Vanille (Arla)' })], today)[0].name).toBe('Skyr Vanille (Arla)')
  })
  it('copyEntry übernimmt Werte für den neuen Tag ohne ID/Zeitstempel', () => {
    const c = copyEntry(log({ label: 'Shake', kcal: 250, protein_g: 40, amount_g: 300 }), today) as Record<string, unknown>
    expect(c).toMatchObject({ day: today, kcal: 250, protein_g: 40, amount_g: 300, label: 'Shake' })
    expect(c.id).toBeUndefined(); expect(c.logged_at).toBeUndefined()
  })
})

describe('Eintrag korrigieren', () => {
  const e = log({ kcal: 400, protein_g: 30, carbs_g: 40.5, fat_g: 10, amount_g: 200 })
  it('neue Kalorien ziehen Makros und Menge im selben Verhältnis mit', () => {
    expect(rescaleEntry(e, 200)).toEqual({ kcal: 200, protein_g: 15, carbs_g: 20.3, fat_g: 5, amount_g: 100 })
  })
  it('ohne Makros ändert sich nur die Kalorienzahl', () => {
    expect(rescaleEntry(log({ kcal: 400 }), 300)).toEqual({ kcal: 300 })
  })
  it('alter Wert 0: kein Teilen durch null', () => {
    expect(rescaleEntry(log({ kcal: 0, protein_g: 5 }), 100)).toEqual({ kcal: 100 })
  })
  it('neue Menge rechnet Kalorien und Makros um', () => {
    expect(rescaleByAmount(e, 300)).toEqual({ amount_g: 300, kcal: 600, protein_g: 45, carbs_g: 60.8, fat_g: 15 })
  })
})

describe('Zahlen', () => {
  it('parseNum: Komma und Punkt, Tausenderpunkt nur zusammen mit Komma', () => {
    expect(parseNum('1,5')).toBe(1.5)
    expect(parseNum('88.4')).toBe(88.4)
    expect(parseNum('1.200,5')).toBe(1200.5)
    expect(parseNum('12,')).toBe(12)
    expect(parseNum('')).toBeNull()
    expect(parseNum('12abc')).toBeNull()
    expect(parseNum(',')).toBeNull()
  })
  it('deutsche Darstellung', () => {
    expect(fmtNum(88.4)).toBe('88,4')
    expect(fmtNum(null)).toBe('–')
    expect(numInput(82.5)).toBe('82,5')
    expect(numInput(null)).toBe('')
  })
})

describe('Übungsvorschläge', () => {
  it('eigene Übungen zuerst, Wortanfang vor Wortmitte', () => {
    const s = suggestExercises('bank', [{ name: 'Bankdrücken eng', muscle_group: 'push' }])
    expect(s[0].name).toBe('Bankdrücken eng')
    expect(s.some(x => x.name === 'Bankdrücken')).toBe(true)
  })
  it('keine Vorschläge unter 2 Zeichen oder bei exaktem Treffer', () => {
    expect(suggestExercises('b', [])).toHaveLength(0)
    expect(suggestExercises('Plank', []).some(x => x.name === 'Plank')).toBe(false)
  })
})
