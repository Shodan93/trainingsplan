import { Component, ReactNode, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { cls, isNetworkError } from '../lib/utils'
import { C } from '../lib/theme'
import { Icon } from './icons'
import { Num } from './motion'

export function Spinner({ label }: { label?: string }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 py-16 text-white/60">
      <div className="w-8 h-8 border-2 border-white/20 border-t-primary rounded-full animate-spin" />
      {label && <span className="text-sm">{label}</span>}
    </div>
  )
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cls('animate-pulse rounded-xl bg-white/5', className)} />
}

// Schlichter, inhaltsförmiger Ladezustand (statt Vollbild-Spinner)
export function PageSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="space-y-4 py-2" aria-busy="true">
      <Skeleton className="h-7 w-40 mt-2" />
      {Array.from({ length: rows }).map((_, i) => <Skeleton key={i} className="h-20 w-full" />)}
    </div>
  )
}

export function Chip({ children, color, className }: { children: ReactNode; color?: string; className?: string }) {
  return (
    <span
      className={cls('chip', !color && 'bg-white/10 text-white/80', className)}
      style={color ? { backgroundColor: `color-mix(in srgb, ${color} 18%, transparent)`, color } : undefined}
    >
      {children}
    </span>
  )
}

export function ProgressBar({ pct, color = C.primary, className }: { pct: number; color?: string; className?: string }) {
  return (
    <div className={cls('w-full h-2 rounded-full bg-white/10 overflow-hidden', className)}>
      <div className="h-full rounded-full transition-all duration-500 animate-fill" style={{ width: `${Math.min(100, Math.max(0, pct || 0))}%`, backgroundColor: color }} />
    </div>
  )
}

// Kennzahl-Kachel: Wert groß, Icon dezent in Akzentfarbe
export function Stat({ icon, value, label }: { icon?: string; value: ReactNode; label: string }) {
  return (
    <div className="card flex-1 min-w-0 flex flex-col gap-1 !py-3.5">
      {icon && <Icon name={icon} size={18} className="text-primary" />}
      <span className="num text-xl leading-tight">{typeof value === 'string' || typeof value === 'number' ? <Num>{value}</Num> : value}</span>
      <span className="text-xs text-white/60 leading-tight">{label}</span>
    </div>
  )
}

// Kreis-Fortschritt (z. B. Kalorien)
export function Ring({ pct, size = 64, stroke = 7, color = C.primary, children }: {
  pct: number; size?: number; stroke?: number; color?: string; children?: ReactNode
}) {
  const r = (size - stroke) / 2
  const circ = 2 * Math.PI * r
  const p = Math.min(1, Math.max(0, pct || 0))
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} style={{ transform: 'rotate(-90deg)' }} aria-hidden="true">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={C.ink(0.1)} strokeWidth={stroke} />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth={stroke}
          strokeLinecap="round" strokeDasharray={circ} strokeDashoffset={circ * (1 - p)}
          className="ring-draw" style={{ transition: 'stroke-dashoffset .5s', ['--circ' as string]: `${circ}px` }} />
      </svg>
      {children && <div className="absolute inset-0 grid place-items-center">{children}</div>}
    </div>
  )
}

// Body-Scroll-Lock mit Zähler: Modals können verschachtelt/parallel auf- und
// zugehen (Sheet → Suche → Menge …) – erst wenn das letzte zu ist, wird wieder
// freigegeben. Vorher konnte bei nicht-LIFO-Reihenfolge ein overflow:hidden am
// Body hängenbleiben und die Seite war dauerhaft nicht mehr scrollbar.
let bodyLocks = 0
function lockBodyScroll() {
  bodyLocks++
  document.body.style.overflow = 'hidden'
}
function unlockBodyScroll() {
  bodyLocks = Math.max(0, bodyLocks - 1)
  if (bodyLocks === 0) document.body.style.overflow = ''
}

// Zurück-Geste / Zurück-Taste schließt das oberste Sheet, statt die Seite zu verlassen.
// Ein offenes Sheet legt dafür einen Verlaufseintrag an (gleiche Adresse, Zähler `sheet`).
// Wird es über die Oberfläche geschlossen, bleibt der Eintrag stehen und wird vom nächsten
// Sheet wiederverwendet – die App ruft dabei nie selbst history.back() auf, denn das läuft
// zeitversetzt und würde mit einer direkt folgenden Navigation kollidieren. Trifft „Zurück"
// auf so einen verwaisten Eintrag, wird er übersprungen, damit kein Schritt ins Leere geht.
type Layer = { close: () => void; popped: boolean }
const layers: Layer[] = []
const sheetDepth = () => Number((history.state as { sheet?: number } | null)?.sheet ?? 0)
let curDepth = 0      // Zähler des Eintrags, auf dem wir gerade stehen
let skipping = false  // wir laufen gerade über verwaiste Einträge zurück
if (typeof window !== 'undefined') {
  curDepth = sheetDepth()
  // Navigationen der App mitbekommen (pushState/replaceState lösen kein Ereignis aus)
  for (const fn of ['pushState', 'replaceState'] as const) {
    const orig = history[fn].bind(history)
    history[fn] = (...args: Parameters<History['pushState']>) => { orig(...args); curDepth = sheetDepth() }
  }
  window.addEventListener('popstate', () => {
    const prev = curDepth
    const depth = sheetDepth()
    curDepth = depth
    if (skipping) {
      if (depth > layers.length) history.back(); else skipping = false
      return
    }
    // Zurück bei offenem Sheet: genau dieses schließen
    if (layers.length > depth) {
      while (layers.length > depth) { const l = layers.pop()!; l.popped = true; l.close() }
      return
    }
    // Auf einem verwaisten Eintrag gelandet (z. B. von der Folgeseite zurück): überspringen
    if (depth > layers.length) { skipping = true; history.back(); return }
    // Einen verwaisten Eintrag nach unten verlassen, ohne dass ein Sheet offen war:
    // der Schritt hätte sichtbar nichts getan – also den eigentlichen Schritt zurück nachholen
    if (prev > depth) { skipping = true; history.back() }
  })
}
export function useBackClose(open: boolean, onClose: () => void) {
  const latest = useRef(onClose)
  latest.current = onClose
  useEffect(() => {
    if (!open) return
    const layer: Layer = { close: () => latest.current(), popped: false }
    layers.push(layer)
    // verwaisten Eintrag obenauf wiederverwenden, sonst einen neuen anlegen
    if (sheetDepth() < layers.length) history.pushState({ ...(history.state ?? {}), sheet: layers.length }, '')
    return () => {
      const i = layers.indexOf(layer)
      if (i >= 0) layers.splice(i, 1)
    }
  }, [open])
}

// Mit `footer` bleibt der untere Bereich fest stehen (Daumenzone) und nur der Inhalt scrollt.
export function Modal({ open, onClose, title, children, footer }: {
  open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode
}) {
  useBackClose(open, onClose)
  useEffect(() => {
    if (open) {
      lockBodyScroll()
      return () => unlockBodyScroll()
    }
  }, [open])
  if (!open) return null
  if (footer) {
    return (
      <div className="fixed inset-0 !m-0 z-50 flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-sm" onClick={onClose}>
        <div role="dialog" aria-modal="true" aria-label={title}
          className="bg-surface w-full sm:max-w-md sm:rounded-2xl rounded-t-3xl border-t sm:border border-white/10 max-h-[92vh] flex flex-col animate-slideup"
          onClick={(e) => e.stopPropagation()}>
          <div className="flex items-center justify-between gap-3 px-5 pt-5 pb-3 shrink-0">
            <h3 className="text-lg font-bold font-display min-w-0">{title}</h3>
            <IconButton icon="x" label="Schließen" onClick={onClose} className="-mr-2 -mt-1" />
          </div>
          <div className="px-5 pb-4 overflow-y-auto overscroll-contain min-h-0 flex-1">{children}</div>
          <div className="px-5 pt-3 border-t border-white/10 shrink-0 bg-surface sm:rounded-b-2xl"
            style={{ paddingBottom: 'calc(0.875rem + env(safe-area-inset-bottom))' }} data-testid="sheet-fuss">
            {footer}
          </div>
        </div>
      </div>
    )
  }
  return (
    <div className="fixed inset-0 !m-0 z-50 flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-sm" onClick={onClose}>
      <div
        role="dialog" aria-modal="true" aria-label={title}
        className="bg-surface w-full sm:max-w-md sm:rounded-2xl rounded-t-3xl border-t sm:border border-white/10 p-5 max-h-[90vh] overflow-y-auto animate-slideup"
        style={{ paddingBottom: 'calc(1.25rem + env(safe-area-inset-bottom))' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 mb-4">
          <h3 className="text-lg font-bold font-display min-w-0">{title}</h3>
          <IconButton icon="x" label="Schließen" onClick={onClose} className="-mr-2 -mt-1" />
        </div>
        {children}
      </div>
    </div>
  )
}

// Quadratischer Icon-Knopf mit ausreichend großer Tippfläche (44 px) und Namen
// für Vorlese-Hilfen
export function IconButton({ icon, label, onClick, className, size = 20, disabled, tone }: {
  icon: string; label: string; onClick?: (e: React.MouseEvent) => void; className?: string; size?: number
  disabled?: boolean; tone?: 'danger' | 'primary'
}) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick} disabled={disabled}
      className={cls('w-11 h-11 shrink-0 grid place-items-center rounded-xl transition active:scale-90 disabled:opacity-30',
        tone === 'danger' ? 'text-danger' : tone === 'primary' ? 'text-primary' : 'text-white/70 hover:bg-white/5', className)}>
      <Icon name={icon} size={size} />
    </button>
  )
}

export function EmptyState({ icon, title, hint, children }: { icon: string; title: string; hint?: string; children?: ReactNode }) {
  return (
    <div className="text-center py-12 text-white/60 flex flex-col items-center">
      <div className="w-14 h-14 rounded-2xl bg-white/5 grid place-items-center mb-3 text-primary"><Icon name={icon} size={26} /></div>
      <p className="font-semibold text-white/85">{title}</p>
      {hint && <p className="text-sm mt-1 max-w-xs">{hint}</p>}
      {children && <div className="mt-4">{children}</div>}
    </div>
  )
}

// Reiter oben auf der Seite (ersetzen die frühere zweite Leiste am unteren Rand)
export function TopTabs<T extends string>({ items, value, onChange, className }: {
  items: readonly T[]; value: T; onChange: (v: T) => void; className?: string
}) {
  return (
    <div role="tablist" className={cls('flex gap-1 bg-white/[0.06] rounded-2xl p-1 overflow-x-auto', className)}>
      {items.map(it => (
        <button key={it} role="tab" aria-selected={value === it} onClick={() => onChange(it)}
          className={cls('flex-1 min-h-[40px] rounded-xl font-semibold whitespace-nowrap transition',
            items.length >= 5 ? 'px-1.5 text-[13px]' : 'px-3 text-sm',
            value === it ? 'bg-surface2 text-white shadow-sm' : 'text-white/60')}>
          {it}
        </button>
      ))}
    </div>
  )
}

// Schalter (an/aus)
export function Switch({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  // Tippfläche 48×44, die sichtbare Schiene ist kleiner
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)}
      className="w-12 h-11 shrink-0 grid place-items-center">
      <span className={cls('w-12 h-7 rounded-full transition relative block', on ? 'bg-primary' : 'bg-white/20')}>
        <span className={cls('absolute top-1 w-5 h-5 rounded-full bg-surface shadow transition-all', on ? 'left-6' : 'left-1')} />
      </span>
    </button>
  )
}

// ---------- Fehlertexte ----------
export function errorText(e: unknown): string {
  if (isNetworkError(e)) return 'Keine Verbindung – nicht gespeichert. Bitte erneut versuchen.'
  const msg = String((e as { message?: string })?.message ?? '')
  return msg && msg.length < 120 ? `Das hat nicht geklappt: ${msg}` : 'Das hat nicht geklappt. Bitte erneut versuchen.'
}

// ---------- Kurze Einblendungen (mit „Rückgängig") ----------
type ToastItem = { id: number; text: string; kind: 'ok' | 'error' | 'info'; undo?: () => void | Promise<void>; actionLabel?: string }
let toasts: ToastItem[] = []
let toastId = 0
const toastSubs = new Set<() => void>()
const emitToasts = () => toastSubs.forEach(fn => fn())

export function toast(text: string, opts: { kind?: ToastItem['kind']; undo?: ToastItem['undo']; actionLabel?: string; ms?: number } = {}) {
  const id = ++toastId
  toasts = [...toasts.slice(-2), { id, text, kind: opts.kind ?? 'ok', undo: opts.undo, actionLabel: opts.actionLabel }]
  emitToasts()
  window.setTimeout(() => dismissToast(id), opts.ms ?? (opts.undo ? 6000 : opts.kind === 'error' ? 5000 : 2600))
  return id
}
export const toastError = (e: unknown) => toast(errorText(e), { kind: 'error' })
function dismissToast(id: number) {
  if (!toasts.some(t => t.id === id)) return
  toasts = toasts.filter(t => t.id !== id)
  emitToasts()
}

export function Toaster() {
  const list = useSyncExternalStore(
    (fn) => { toastSubs.add(fn); return () => { toastSubs.delete(fn) } },
    () => toasts
  )
  if (!list.length) return null
  return (
    <div className="fixed inset-x-0 z-[80] px-3 flex flex-col items-center gap-2 pointer-events-none"
      style={{ bottom: 'calc(var(--nav-h) + env(safe-area-inset-bottom) + 0.75rem)' }} role="status" aria-live="polite">
      {list.map(t => (
        <div key={t.id}
          className={cls('pointer-events-auto w-full max-w-md rounded-2xl px-4 py-3 text-sm font-semibold shadow-xl flex items-center gap-3 animate-slideup',
            t.kind === 'error' ? 'bg-danger text-on-danger' : 'bg-white text-bg')}>
          <Icon name={t.kind === 'error' ? 'warn' : t.kind === 'info' ? 'info' : 'check'} size={18} />
          <span className="flex-1 min-w-0">{t.text}</span>
          {t.undo && (
            <button className="underline underline-offset-4 shrink-0 min-h-[32px]"
              onClick={async () => { const u = t.undo!; dismissToast(t.id); try { await u() } catch (e) { toastError(e) } }}>
              {t.actionLabel ?? 'Rückgängig'}
            </button>
          )}
        </div>
      ))}
    </div>
  )
}

// ---------- Rückfrage-Dialog (ersetzt confirm()) ----------
type ConfirmOpts = { title: string; body?: ReactNode; confirm?: string; cancel?: string; danger?: boolean }
let confirmState: (ConfirmOpts & { resolve: (ok: boolean) => void }) | null = null
const confirmSubs = new Set<() => void>()
const emitConfirm = () => confirmSubs.forEach(fn => fn())

export function confirmDialog(opts: ConfirmOpts): Promise<boolean> {
  return new Promise(resolve => {
    confirmState?.resolve(false)
    confirmState = { ...opts, resolve }
    emitConfirm()
  })
}

export function ConfirmHost() {
  const st = useSyncExternalStore(
    (fn) => { confirmSubs.add(fn); return () => { confirmSubs.delete(fn) } },
    () => confirmState
  )
  useBackClose(!!st, () => { if (confirmState) { confirmState.resolve(false); confirmState = null; emitConfirm() } })
  if (!st) return null
  const done = (ok: boolean) => { st.resolve(ok); confirmState = null; emitConfirm() }
  return (
    <div className="fixed inset-0 !m-0 z-[90] flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-sm" onClick={() => done(false)}>
      <div role="alertdialog" aria-modal="true" aria-label={st.title}
        className="bg-surface w-full sm:max-w-sm sm:rounded-2xl rounded-t-3xl border-t sm:border border-white/10 p-5 animate-slideup"
        style={{ paddingBottom: 'calc(1.25rem + env(safe-area-inset-bottom))' }}
        onClick={e => e.stopPropagation()}>
        <h3 className="text-lg font-bold font-display">{st.title}</h3>
        {st.body && <div className="text-sm text-white/75 mt-2 leading-relaxed">{st.body}</div>}
        <div className="flex gap-2 mt-5">
          <button className="btn-ghost flex-1" onClick={() => done(false)}>{st.cancel ?? 'Abbrechen'}</button>
          <button className={cls('flex-1', st.danger ? 'btn-danger' : 'btn-primary')} onClick={() => done(true)} autoFocus>
            {st.confirm ?? 'OK'}
          </button>
        </div>
      </div>
    </div>
  )
}

// ---------- Knopf für asynchrone Aktionen ----------
// Sperrt sich während der Aktion (kein Doppeltipp → keine doppelten Einträge)
// und meldet Fehler sichtbar, statt sie zu verschlucken.
export function AsyncButton({ onClick, children, className, disabled, busyLabel, type = 'button', ...rest }: {
  onClick: () => unknown | Promise<unknown>; children: ReactNode; className?: string; disabled?: boolean; busyLabel?: string
  type?: 'button' | 'submit'; 'aria-label'?: string; title?: string
}) {
  const [busy, setBusy] = useState(false)
  const alive = useRef(true)
  useEffect(() => () => { alive.current = false }, [])
  return (
    <button type={type} {...rest} className={className} disabled={disabled || busy}
      onClick={async () => {
        if (busy) return
        setBusy(true)
        try { await onClick() } catch (e) { console.error(e); toastError(e) }
        if (alive.current) setBusy(false)
      }}>
      {busy && busyLabel ? busyLabel : children}
    </button>
  )
}

// ---------- Fehlerseite statt leerem Bildschirm ----------
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null }
  static getDerivedStateFromError(error: Error) { return { error } }
  componentDidCatch(error: Error) { console.error('Darstellungsfehler:', error) }
  render() {
    if (!this.state.error) return this.props.children
    return (
      <div className="min-h-screen grid place-items-center p-6 text-center">
        <div className="max-w-sm">
          <div className="w-14 h-14 rounded-2xl bg-danger/15 text-danger grid place-items-center mx-auto mb-4"><Icon name="warn" size={26} /></div>
          <h1 className="text-xl font-bold font-display">Hier ist etwas schiefgelaufen</h1>
          <p className="text-sm text-white/70 mt-2">Deine Daten sind gespeichert. Lade die App neu – wenn es wieder passiert, hilft die Startseite.</p>
          <div className="flex gap-2 mt-5">
            <button className="btn-ghost flex-1" onClick={() => { location.href = '/' }}>Zur Startseite</button>
            <button className="btn-primary flex-1" onClick={() => location.reload()}>Neu laden</button>
          </div>
        </div>
      </div>
    )
  }
}
