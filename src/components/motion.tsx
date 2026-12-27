import { useEffect, useRef, useState } from 'react'

// Kurze, weiche Bewegung beim Aufbau einer Seite: Zahlen zählen hoch, Balken füllen sich.
// Wer im System „Bewegung reduzieren" gewählt hat, sieht sofort den Endstand.

const NUM = /\d{1,3}(?:\.\d{3})+(?:,\d+)?|\d+(?:,\d+)?/g
const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
// gleiche Kurve und Dauer wie Ringe und Balken (index.css: --ease-out, --build)
const ease = (t: number) => 1 - Math.pow(1 - t, 4)

type Token = { value: number; decimals: number; grouped: boolean }
function tokens(text: string): Token[] {
  return (text.match(NUM) ?? []).map(raw => ({
    value: Number(raw.replace(/\./g, '').replace(',', '.')),
    decimals: raw.includes(',') ? raw.split(',')[1].length : 0,
    grouped: raw.includes('.')
  }))
}
const format = (v: number, t: Token) =>
  v.toLocaleString('de-DE', { minimumFractionDigits: t.decimals, maximumFractionDigits: t.decimals, useGrouping: t.grouped })

// Zählt jede Zahl in einem fertig formatierten Text hoch („1.057", „88,4 kg", „1h 5min").
// Beim ersten Anzeigen von 0, bei einer Änderung vom alten zum neuen Wert.
export function Num({ children, ms = 950 }: { children: string | number; ms?: number }) {
  const text = String(children)
  const [shown, setShown] = useState(() => reduced() ? text : render(text, tokens(text).map(() => 0)))
  const current = useRef<number[]>([])

  useEffect(() => {
    const target = tokens(text)
    if (!target.length || reduced()) { current.current = target.map(t => t.value); setShown(text); return }
    const from = target.map((_, i) => current.current.length === target.length ? current.current[i] : 0)
    if (from.every((v, i) => v === target[i].value)) { setShown(text); return }
    let raf = 0
    const start = performance.now()
    const step = (now: number) => {
      const p = Math.min(1, (now - start) / ms)
      const values = target.map((t, i) => from[i] + (t.value - from[i]) * ease(p))
      current.current = values
      if (p < 1) { setShown(render(text, values)); raf = requestAnimationFrame(step) }
      else { current.current = target.map(t => t.value); setShown(text) }
    }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
  }, [text, ms])

  return <>{shown}</>
}

function render(text: string, values: number[]) {
  const target = tokens(text)
  let i = 0
  return text.replace(NUM, () => { const t = target[i]; const v = values[i] ?? 0; i++; return format(v, t) })
}
