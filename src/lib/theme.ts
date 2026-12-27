import { useEffect, useState } from 'react'

// Farbwelten: Werte stehen in src/index.css, hier nur Auswahl & Umschaltung.
export type Look = 'koralle' | 'fichte' | 'papier' | 'nacht'

export const LOOKS: { id: Look; name: string; hint: string; bg: string; surface: string; primary: string }[] = [
  { id: 'koralle', name: 'Graphit & Koralle', hint: 'Warm und kräftig', bg: '#141110', surface: '#1e1a18', primary: '#ff6a45' },
  { id: 'fichte', name: 'Fichte & Bernstein', hint: 'Ruhig und dunkel', bg: '#0d1614', surface: '#14211e', primary: '#f2b441' },
  { id: 'papier', name: 'Papier & Petrol', hint: 'Hell, für Tageslicht', bg: '#f1f3f2', surface: '#ffffff', primary: '#0b8f7a' },
  { id: 'nacht', name: 'Nachtblau', hint: 'Das bisherige Design', bg: '#0b1020', surface: '#141a2e', primary: '#0ea5e9' }
]
const DEFAULT: Look = 'koralle'
const listeners = new Set<(l: Look) => void>()

export function currentLook(): Look {
  const l = document.documentElement.getAttribute('data-look') as Look | null
  return LOOKS.some(x => x.id === l) ? (l as Look) : DEFAULT
}

export function applyLook(look: Look) {
  document.documentElement.setAttribute('data-look', look)
  try { localStorage.setItem('look', look) } catch { /* privater Modus */ }
  const meta = document.querySelector('meta[name="theme-color"]')
  meta?.setAttribute('content', LOOKS.find(l => l.id === look)?.bg ?? '#141110')
  listeners.forEach(fn => fn(look))
}

// Beim Start: Statusleisten-Farbe an die gespeicherte Farbwelt angleichen
export function initLook() {
  const look = currentLook()
  const meta = document.querySelector('meta[name="theme-color"]')
  meta?.setAttribute('content', LOOKS.find(l => l.id === look)?.bg ?? '#141110')
}

export function useLook(): [Look, (l: Look) => void] {
  const [look, setLook] = useState<Look>(() => currentLook())
  useEffect(() => {
    listeners.add(setLook)
    return () => { listeners.delete(setLook) }
  }, [])
  return [look, applyLook]
}

// Farben für Stellen, die keinen Tailwind-Klassennamen nehmen (Diagramme,
// SVG-Attribute, style-Props). Folgen automatisch der aktiven Farbwelt.
const c = (name: string, alpha = 1) => `rgb(var(--c-${name}) / ${alpha})`
export const C = {
  primary: c('primary'),
  accent: c('accent'),
  success: c('success'),
  danger: c('danger'),
  surface2: c('surface2'),
  ink: (alpha = 1) => c('ink', alpha),
  primaryA: (alpha: number) => c('primary', alpha)
}

// Einheitliches Aussehen aller Diagramme
export const chart = {
  grid: c('ink', 0.08),
  tick: { fill: c('ink', 0.6), fontSize: 11 },
  tooltip: {
    background: c('surface2'), border: `1px solid ${c('ink', 0.14)}`, borderRadius: 12,
    color: c('ink'), fontSize: 12
  } as React.CSSProperties,
  cursor: { fill: c('ink', 0.05) }
}

// Runde Achse für Diagramme: Bereich und Teilstriche in 1/2/5er-Schritten
export function niceAxis(values: number[], steps = 4): { domain: [number, number]; ticks: number[] } {
  const vals = values.filter(v => Number.isFinite(v))
  if (!vals.length) return { domain: [0, 1], ticks: [0, 1] }
  const min = Math.min(...vals), max = Math.max(...vals)
  const span = Math.max(max - min, Math.abs(max) * 0.05, 1)
  const raw = span / steps
  const mag = Math.pow(10, Math.floor(Math.log10(raw)))
  const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= raw) ?? 10 * mag
  const lo = Math.floor(min / step) * step
  const hi = Math.ceil(max / step) * step
  const ticks: number[] = []
  for (let v = lo; v <= hi + step / 1000; v += step) ticks.push(Math.round(v * 1000) / 1000)
  return { domain: [lo, hi], ticks }
}

// ---------- Animationen ----------
// Ringe, Balken, Zahlen und Diagramme bauen sich beim Öffnen einer Seite auf. Das ist eine
// eigene Einstellung der App (Standard: an) und hängt bewusst nicht an „Bewegung reduzieren"
// des Geräts – dort schaltet sich nur die große Bewegung ab (Sheets, Konfetti).
const ANIM_KEY = 'anim'
export function motionOn() {
  try { return localStorage.getItem(ANIM_KEY) !== 'aus' } catch { return true }
}
export function setMotion(on: boolean) {
  try { localStorage.setItem(ANIM_KEY, on ? 'an' : 'aus') } catch { /* privater Modus */ }
  document.documentElement.setAttribute('data-anim', on ? 'an' : 'aus')
}
export function initMotion() {
  document.documentElement.setAttribute('data-anim', motionOn() ? 'an' : 'aus')
}
