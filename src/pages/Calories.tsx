import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '../lib/auth'
import { supabase } from '../lib/supabase'
import {
  getSettings, updateSettings, getCalorieLogs, addCalorieLog, deleteCalorieLog, updateCalorieLog,
  trainingLoad, getWeightLogs, getMeals, addMeal, deleteMeal, getMealById, TrainingLoad
} from '../lib/db'
import { CalorieLog, Meal, MealItem, Settings } from '../lib/types'
import {
  calorieTarget, GOAL_LABEL, GoalType, lookupBarcode, searchProducts,
  OffProduct, AiEstimate, recommendedGoalWeight, MacroTargets
} from '../lib/health'
import { computeTargets } from '../lib/targets'
import { rescaleEntry, rescaleByAmount, entryName, plannedIds, dayStatus } from '../lib/nutrition'
import { usePendingRows } from '../lib/sync'
import { fileToBase64Jpeg } from '../lib/image'
import {
  PageSkeleton, Modal, ProgressBar, Spinner, TopTabs, Switch, IconButton, AsyncButton, confirmDialog, toast, toastError
} from '../components/ui'
import { Icon } from '../components/icons'
import { cls, fmtDate, fmtInt, fmtNum, parseNum, numInput, todayISO, localDateISO } from '../lib/utils'
import { C } from '../lib/theme'
import { Num } from '../components/motion'

const BarcodeScanner = lazy(() => import('../components/BarcodeScanner'))

const SEGMENTS = ['Heute', 'Kalender', 'Ziel'] as const
type Segment = typeof SEGMENTS[number]

const sum = (xs: (number | null | undefined)[]) => xs.reduce((a: number, b) => a + (Number(b) || 0), 0)
const r1 = (v: number) => Math.round(v * 10) / 10
const SOURCE_ICON: Record<string, string> = { ai: 'spark', meal: 'food', barcode: 'scan', search: 'search', manual: 'flame' }
const SOURCE_LABEL: Record<string, string> = { ai: 'AI-Schätzung', meal: 'Mahlzeit', barcode: 'gescannt', search: 'Suche' }

export default function Calories() {
  const { profile } = useAuth()
  const qc = useQueryClient()
  const [seg, setSeg] = useState<Segment>('Heute')

  // Eintrags-Wege: Sheet mit fünf Wegen, Ziel-Tag (heute oder Kalendertag)
  const [forDay, setForDay] = useState(todayISO())
  const [sheetOpen, setSheetOpen] = useState(false)
  const [quickOpen, setQuickOpen] = useState(false)
  const [scanOpen, setScanOpen] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [aiOpen, setAiOpen] = useState(false)
  const [mealsOpen, setMealsOpen] = useState(false)
  const [product, setProduct] = useState<{ p: OffProduct; source: 'barcode' | 'search' } | null>(null)
  const [editEntry, setEditEntry] = useState<CalorieLog | null>(null)
  const [dayDetail, setDayDetail] = useState<string | null>(null)
  const [lookupBusy, setLookupBusy] = useState(false)
  const [lookupErr, setLookupErr] = useState<string | null>(null)
  // Portion wählen (¼/⅓/½/…): eigene Mahlzeit oder per Link geteilte vom Partner
  const [portionMeal, setPortionMeal] = useState<{ meal: Meal; fromShare: boolean } | null>(null)

  // Einsprung von außen: /kalorien?meal=<id> (geteilte/gespeicherte Mahlzeit)
  // bzw. ?add=scan|search|ai|meals (Schnellzugriff, Kurzbefehle)
  const [searchParams, setSearchParams] = useSearchParams()
  useEffect(() => {
    const mid = searchParams.get('meal')
    const add = searchParams.get('add')
    if ((!mid && !add) || !profile) return
    setSearchParams({}, { replace: true })
    if (add) {
      setForDay(todayISO()); setSeg('Heute')
      if (add === 'scan') setScanOpen(true)
      else if (add === 'search') setSearchOpen(true)
      else if (add === 'ai') setAiOpen(true)
      else if (add === 'meals') setMealsOpen(true)
      else setQuickOpen(true)
    }
    if (mid) {
      getMealById(mid).then(m => {
        if (m) setPortionMeal({ meal: m, fromShare: m.user_id !== profile.id })
        else setLookupErr('Diese Mahlzeit gibt es nicht mehr.')
      })
    }
  }, [searchParams, profile, setSearchParams])

  const { data, isLoading } = useQuery({
    queryKey: ['calories', profile?.id],
    enabled: !!profile,
    queryFn: async () => {
      const since = localDateISO(new Date(Date.now() - 400 * 86400000))
      const [settings, logs, load, weights, meals] = await Promise.all([
        getSettings(profile!.id), getCalorieLogs(profile!.id, since),
        trainingLoad(profile!.id), getWeightLogs(profile!.id, 1), getMeals(profile!.id)
      ])
      return { settings, logs, load, meals, currentWeight: weights[0] ? Number(weights[0].weight) : null }
    }
  })
  const refresh = () => ['calories', 'today', 'quick'].forEach(k => qc.invalidateQueries({ queryKey: [k] }))

  const pending = usePendingRows<CalorieLog>('calorie_logs')
  const settings = data?.settings ?? null
  const logs = useMemo(() => [...pending, ...(data?.logs ?? [])], [pending, data])
  const plannedAll = useMemo(() => plannedIds(logs), [logs])
  const meals = data?.meals ?? []
  const { breakdown, target, macros } = useMemo(
    () => computeTargets(settings, data?.load ?? null, data?.currentWeight ?? null), [settings, data])
  const uid = profile?.id ?? ''

  function openSheet(day?: string) {
    setForDay(day ?? todayISO())
    setSheetOpen(true)
  }
  // Eintrag speichern + Rückmeldung mit „Rückgängig"
  async function log(entry: Partial<CalorieLog>) {
    const { row, queued } = await addCalorieLog({ user_id: uid, day: forDay, ...entry })
    refresh()
    toast(`${Math.round(Number(row.kcal))} kcal ${queued ? 'ohne Netz gespeichert – wird nachgesendet' : 'eingetragen'}`,
      { undo: async () => { await deleteCalorieLog(row.id); refresh() } })
  }

  async function onDetect(code: string) {
    setScanOpen(false); setLookupBusy(true); setLookupErr(null)
    try {
      const p = await lookupBarcode(code)
      if (!p || p.kcal100 == null) setLookupErr(`Produkt ${code} nicht gefunden – bitte suchen oder von Hand eintragen.`)
      else setProduct({ p, source: 'barcode' })
    } catch { setLookupErr('Produktsuche fehlgeschlagen – bist du online?') }
    setLookupBusy(false)
  }

  if (isLoading) return <PageSkeleton rows={4} />

  return (
    <div className="space-y-4 py-2">
      <div className="flex items-center justify-between pt-2 gap-3">
        <h1 className="text-2xl font-bold font-display">Essen</h1>
        <button className="btn-primary btn-sm" onClick={() => openSheet()}><Icon name="plus" size={16} /> Eintrag</button>
      </div>
      <TopTabs items={SEGMENTS} value={seg} onChange={setSeg} />

      {lookupBusy && <Spinner label="Produkt wird gesucht…" />}
      {lookupErr && (
        <div className="text-sm text-danger bg-danger/10 border border-danger/25 rounded-xl p-3 flex items-start gap-2" role="alert">
          <Icon name="warn" size={18} className="mt-0.5" /><span className="flex-1">{lookupErr}</span>
          <button className="underline underline-offset-4 shrink-0" onClick={() => setLookupErr(null)}>OK</button>
        </div>
      )}

      {seg === 'Heute' && <Today logs={logs} target={target} macros={macros} onEdit={setEditEntry} onAdd={() => openSheet()} />}
      {seg === 'Kalender' && <CalendarView logs={logs} target={target} onDay={setDayDetail} />}
      {seg === 'Ziel' && settings && data && (
        <GoalSettings uid={uid} settings={settings} breakdown={breakdown} currentWeight={data.currentWeight}
          autoWpw={data.load.plannedPerWeek} load={data.load} onChange={() => { refresh(); qc.invalidateQueries({ queryKey: ['weight'] }) }} />
      )}

      {/* Eintrag: fünf Wege */}
      {sheetOpen && (
        <Modal open onClose={() => setSheetOpen(false)} title={forDay === todayISO() ? 'Eintrag für heute' : `Eintrag für ${fmtDate(forDay)}`}>
          <div className="space-y-2">
            {[
              { icon: 'flame', label: 'Kalorien eintragen', hint: 'Zahl direkt eingeben', fn: () => setQuickOpen(true) },
              { icon: 'scan', label: 'Barcode scannen', hint: 'Produkt mit der Kamera erfassen', fn: () => setScanOpen(true) },
              { icon: 'search', label: 'Lebensmittel suchen', hint: 'Datenbank Open Food Facts', fn: () => setSearchOpen(true) },
              { icon: 'spark', label: 'AI fragen', hint: 'Gericht beschreiben oder fotografieren', fn: () => setAiOpen(true) },
              { icon: 'food', label: 'Meine Mahlzeiten', hint: 'Gespeicherte Mahlzeiten eintragen', fn: () => setMealsOpen(true) }
            ].map(o => (
              <button key={o.label} onClick={() => { setSheetOpen(false); o.fn() }}
                className="w-full min-h-[60px] rounded-2xl bg-surface2 border border-white/[0.07] px-3.5 flex items-center gap-3 text-left active:scale-[0.99] transition">
                <Icon name={o.icon} className="text-primary" />
                <span className="min-w-0">
                  <span className="block font-semibold text-sm">{o.label}</span>
                  <span className="block text-xs text-white/60 truncate">{o.hint}</span>
                </span>
              </button>
            ))}
          </div>
        </Modal>
      )}

      {quickOpen && (
        <QuickAdd onClose={() => setQuickOpen(false)} onSave={async (kcal, label) => {
          await log({ kcal, label: label || null, source: 'manual' })
          setQuickOpen(false)
        }} />
      )}
      {scanOpen && (
        <Suspense fallback={<div className="fixed inset-0 !m-0 z-[60] bg-black grid place-items-center"><Spinner label="Scanner lädt…" /></div>}>
          <BarcodeScanner onDetect={onDetect} onClose={() => setScanOpen(false)} />
        </Suspense>
      )}
      {searchOpen && (
        <SearchModal onClose={() => setSearchOpen(false)}
          onPick={p => { setSearchOpen(false); setProduct({ p, source: 'search' }) }} />
      )}
      {aiOpen && (
        <AiModal onClose={() => setAiOpen(false)} onSave={async (est) => {
          await log({
            source: 'ai',
            label: est.items.map(i => i.name).join(', ').slice(0, 120),
            kcal: Math.round(sum(est.items.map(i => i.kcal))),
            protein_g: r1(sum(est.items.map(i => i.protein_g))),
            carbs_g: r1(sum(est.items.map(i => i.carbs_g))),
            fat_g: r1(sum(est.items.map(i => i.fat_g)))
          })
          setAiOpen(false)
        }} />
      )}
      {mealsOpen && (
        <MealsModal meals={meals} uid={uid}
          onClose={() => setMealsOpen(false)}
          onChanged={refresh}
          onLog={(m) => { setMealsOpen(false); setPortionMeal({ meal: m, fromShare: false }) }} />
      )}
      {portionMeal && (
        <MealPortionModal meal={portionMeal.meal} fromShare={portionMeal.fromShare}
          onClose={() => setPortionMeal(null)}
          onLog={async (fraction, saveCopy) => {
            const m = portionMeal.meal
            const pct = Math.round(fraction * 100)
            await log({
              source: 'meal',
              label: pct < 100 ? `${m.name} (${pct} %)` : m.name,
              kcal: Math.round(Number(m.kcal) * fraction),
              protein_g: m.protein_g != null ? r1(Number(m.protein_g) * fraction) : null,
              carbs_g: m.carbs_g != null ? r1(Number(m.carbs_g) * fraction) : null,
              fat_g: m.fat_g != null ? r1(Number(m.fat_g) * fraction) : null,
              image_url: m.image_url
            })
            if (saveCopy) {
              await addMeal({
                user_id: uid, name: m.name, kcal: m.kcal,
                protein_g: m.protein_g, carbs_g: m.carbs_g, fat_g: m.fat_g,
                items: m.items, image_url: m.image_url
              })
            }
            setPortionMeal(null)
          }} />
      )}
      {product && (
        <ProductAmount p={product.p} onClose={() => setProduct(null)} onSave={async (amount) => {
          const f = amount / 100
          await log({
            source: product.source, barcode: product.p.code || null,
            product_name: product.p.brand ? `${product.p.name} (${product.p.brand})` : product.p.name,
            amount_g: amount,
            kcal: Math.round((product.p.kcal100 ?? 0) * f),
            protein_g: product.p.protein100 != null ? r1(product.p.protein100 * f) : null,
            carbs_g: product.p.carbs100 != null ? r1(product.p.carbs100 * f) : null,
            fat_g: product.p.fat100 != null ? r1(product.p.fat100 * f) : null,
            image_url: product.p.image
          })
          setProduct(null)
        }} />
      )}
      {editEntry && (
        <EditEntry entry={editEntry} onClose={() => setEditEntry(null)} onChanged={() => { setEditEntry(null); refresh() }} />
      )}
      {dayDetail && (
        <DayDetail day={dayDetail} logs={logs.filter(l => l.day === dayDetail)} planned={plannedAll} target={target} macros={macros}
          onClose={() => setDayDetail(null)}
          onAdd={() => { setDayDetail(null); openSheet(dayDetail) }}
          onEdit={l => { setDayDetail(null); setEditEntry(l) }} />
      )}
    </div>
  )
}

// ---------- Bausteine ----------
function EntryRow({ l, onClick, planned }: { l: CalorieLog; onClick?: () => void; planned?: boolean }) {
  return (
    <button onClick={onClick} className="w-full min-h-[56px] flex items-center justify-between py-2 text-left gap-3">
      <div className="flex items-center gap-3 min-w-0">
        {l.image_url
          ? <img src={l.image_url} alt="" className="w-10 h-10 rounded-xl object-cover bg-white/5 shrink-0" />
          : <span className="w-10 h-10 rounded-xl bg-white/[0.06] grid place-items-center text-white/60 shrink-0"><Icon name={SOURCE_ICON[l.source] ?? 'flame'} size={18} /></span>}
        <div className="min-w-0">
          <p className="text-sm font-semibold truncate flex items-center gap-1.5">
            <span className="truncate">{entryName(l) || 'Eintrag'}</span>
            {planned && <span className="chip border border-dashed border-white/40 text-white/60 shrink-0">geplant</span>}
          </p>
          <p className="text-xs text-white/60 truncate">
            {new Date(l.logged_at).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}
            {l.amount_g ? ` · ${l.amount_g} g` : ''}
            {SOURCE_LABEL[l.source] ? ` · ${SOURCE_LABEL[l.source]}` : ''}
          </p>
        </div>
      </div>
      <span className="font-bold tabular-nums shrink-0">{fmtInt(Number(l.kcal))} <span className="text-xs font-medium text-white/60">kcal</span></span>
    </button>
  )
}

// Makros: gegessen vs. Soll (Soll aus Kalorienziel + Körpergewicht)
function MacroBars({ logs, targets }: { logs: CalorieLog[]; targets: MacroTargets | null }) {
  const p = sum(logs.map(l => l.protein_g)), c = sum(logs.map(l => l.carbs_g)), f = sum(logs.map(l => l.fat_g))
  if (!targets && p + c + f === 0) return null
  const rows: { label: string; eaten: number; goal: number | null; color: string }[] = [
    { label: 'Protein', eaten: p, goal: targets?.protein ?? null, color: C.success },
    { label: 'Kohlenhydrate', eaten: c, goal: targets?.carbs ?? null, color: C.ink(0.55) },
    { label: 'Fett', eaten: f, goal: targets?.fat ?? null, color: C.ink(0.55) }
  ]
  return (
    <div className="space-y-2.5 mt-4">
      {rows.map(m => (
        <div key={m.label}>
          <div className="flex items-baseline justify-between mb-1">
            <span className="text-xs text-white/70">{m.label}</span>
            <span className="text-xs font-semibold tabular-nums">
              {Math.round(m.eaten)}{m.goal != null ? <span className="text-white/60 font-normal"> / {m.goal} g</span> : ' g'}
            </span>
          </div>
          <ProgressBar className="!h-1.5" pct={m.goal ? (m.eaten / m.goal) * 100 : 0} color={m.color} />
        </div>
      ))}
    </div>
  )
}

// ---------- Heute ----------
function Today({ logs, target, macros, onEdit, onAdd }: {
  logs: CalorieLog[]; target: number | null; macros: MacroTargets | null; onEdit: (l: CalorieLog) => void; onAdd: () => void
}) {
  const nav = useNavigate()
  const today = todayISO()
  const todayLogs = useMemo(() => logs.filter(l => l.day === today).sort((a, b) => a.logged_at.localeCompare(b.logged_at)), [logs, today])
  const eaten = sum(todayLogs.map(l => l.kcal))
  const remaining = target != null ? target - eaten : null
  const over = remaining != null && remaining < 0

  return (
    <div className="space-y-4">
      <div className="card">
        <div className="flex items-baseline justify-between">
          <p className="eyebrow">{over ? 'Über dem Ziel' : 'Übrig heute'}</p>
          <p className="text-xs text-white/60">{target != null ? `Ziel ${fmtInt(target)} kcal` : ''}</p>
        </div>
        {target != null ? (
          <>
            <p className={cls('num text-4xl mt-1', over && 'text-danger')}>
              <Num>{fmtInt(Math.abs(remaining!))}</Num> <span className="text-lg font-semibold text-white/60">kcal</span>
            </p>
            <ProgressBar className="mt-3" pct={(eaten / target) * 100} color={over ? C.danger : C.primary} />
            <p className="text-xs text-white/60 mt-2">{fmtInt(eaten)} kcal gegessen</p>
          </>
        ) : (
          <>
            <p className="num text-4xl mt-1"><Num>{fmtInt(eaten)}</Num> <span className="text-lg font-semibold text-white/60">kcal</span></p>
            <p className="text-sm text-white/70 mt-2">Für ein Tagesziel fehlen Größe, Geburtsjahr oder ein Gewichtseintrag.</p>
            <button className="text-sm text-primary underline underline-offset-4 min-h-[40px]" onClick={() => nav('/profile')}>Im Profil ergänzen</button>
          </>
        )}
        <MacroBars logs={todayLogs} targets={macros} />
      </div>

      {todayLogs.length ? (
        <div className="card !py-1 divide-y divide-white/[0.06]">
          {todayLogs.map(l => <EntryRow key={l.id} l={l} onClick={() => onEdit(l)} />)}
        </div>
      ) : (
        <button className="card w-full text-left flex items-center gap-3 active:scale-[0.99] transition" onClick={onAdd}>
          <span className="w-10 h-10 rounded-xl bg-primary/15 text-primary grid place-items-center shrink-0"><Icon name="plus" /></span>
          <span><span className="block font-semibold text-sm">Heute noch nichts eingetragen</span><span className="block text-xs text-white/60">Tippe hier oder auf das Plus unten</span></span>
        </button>
      )}
    </div>
  )
}

// ---------- Kalender ----------
function CalendarView({ logs, target, onDay }:
  { logs: CalorieLog[]; target: number | null; onDay: (day: string) => void }) {
  const [month, setMonth] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1) })
  const today = todayISO()

  const planned = useMemo(() => plannedIds(logs), [logs])
  const byDay = useMemo(() => {
    const m = new Map<string, CalorieLog[]>()
    logs.forEach(l => { const list = m.get(l.day); if (list) list.push(l); else m.set(l.day, [l]) })
    return m
  }, [logs])

  const cells = useMemo(() => {
    const y = month.getFullYear(), mo = month.getMonth()
    const offset = (new Date(y, mo, 1).getDay() + 6) % 7 // Mo=0
    const dim = new Date(y, mo + 1, 0).getDate()
    const out: (string | null)[] = Array(offset).fill(null)
    for (let d = 1; d <= dim; d++) out.push(localDateISO(new Date(y, mo, d)))
    return out
  }, [month])

  const monthStats = useMemo(() => {
    let past = 0, tracked = 0, plannedDays = 0
    for (const day of cells) {
      if (!day) continue
      const st = dayStatus(day, byDay.get(day) ?? [], planned, today, target)
      if (day <= today) { past++; if (st === 'ziel' || st === 'drueber') tracked++ }
      else if (st === 'geplant') plannedDays++
    }
    return { past, tracked, planned: plannedDays }
  }, [cells, byDay, planned, today, target])

  const monthLabel = month.toLocaleDateString('de-DE', { month: 'long', year: 'numeric' })
  const shift = (n: number) => setMonth(m => new Date(m.getFullYear(), m.getMonth() + n, 1))

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <IconButton icon="left" label="Vorheriger Monat" className="bg-white/[0.07]" onClick={() => shift(-1)} />
        <p className="font-bold font-display">{monthLabel}</p>
        <IconButton icon="right" label="Nächster Monat" className="bg-white/[0.07]" onClick={() => shift(1)} />
      </div>
      <div className="card !p-2.5">
        <div className="grid grid-cols-7 gap-1 text-center text-[11px] text-white/60 mb-1">
          {['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'].map(d => <span key={d}>{d}</span>)}
        </div>
        <div className="grid grid-cols-7 gap-1">
          {cells.map((day, i) => {
            if (!day) return <span key={`x${i}`} />
            const dayLogs = byDay.get(day) ?? []
            const kcal = Math.round(dayLogs.reduce((a, l) => a + Number(l.kcal), 0))
            const st = dayStatus(day, dayLogs, planned, today, target)
            const tone = st === 'ziel' ? 'bg-success/15 text-success'
              : st === 'drueber' ? 'bg-danger/15 text-danger'
              : st === 'geplant' ? 'border border-dashed border-white/35 text-white/70'
              : st === 'offen' ? 'bg-white/[0.05] text-white/40'
              : 'text-white/35'
            const say = st === 'ziel' ? `${kcal} kcal, im Ziel` : st === 'drueber' ? `${kcal} kcal, über dem Ziel`
              : st === 'geplant' ? `${kcal} kcal geplant` : st === 'offen' ? 'nicht getrackt' : 'kein Eintrag'
            return (
              <button key={day} onClick={() => onDay(day)} data-status={st}
                aria-label={`${fmtDate(day)}, ${say}`}
                className={cls('rounded-xl min-h-[46px] flex flex-col items-center justify-center gap-0.5 active:scale-95 transition', tone,
                  day === today && 'ring-2 ring-primary')}>
                <span className="text-sm font-bold">{Number(day.slice(8))}</span>
                <span className="text-[10px] leading-none tabular-nums">
                  {st === 'ziel' || st === 'drueber' || st === 'geplant' ? kcal : st === 'offen' ? '–' : '·'}
                </span>
              </button>
            )
          })}
        </div>
        <p className="text-[11px] text-white/60 mt-2.5 px-1 flex flex-wrap gap-x-3 gap-y-1">
          <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded bg-success/40" /> im Ziel</span>
          <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded bg-danger/40" /> darüber</span>
          <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded bg-white/15" /> nicht getrackt</span>
          <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded border border-dashed border-white/50" /> geplant</span>
        </p>
      </div>
      <p className="text-xs text-white/60 px-1" data-testid="kalender-bilanz">
        {monthStats.past > 0 ? `Getrackt an ${monthStats.tracked} von ${monthStats.past} Tagen` : 'Dieser Monat liegt noch vor dir'}
        {monthStats.planned > 0 && ` · ${monthStats.planned} Tage vorgeplant`}
        . Vorab eingetragene Mahlzeiten zählen erst, wenn am selben Tag etwas dazukommt.
      </p>
    </div>
  )
}

function DayDetail({ day, logs, planned, target, macros, onClose, onAdd, onEdit }: {
  day: string; logs: CalorieLog[]; planned: Set<string>; target: number | null; macros: MacroTargets | null
  onClose: () => void; onAdd: () => void; onEdit: (l: CalorieLog) => void
}) {
  const total = sum(logs.map(l => l.kcal))
  const future = day > todayISO()
  const untracked = !future && !logs.some(l => !planned.has(l.id))
  return (
    <Modal open onClose={onClose} title={new Date(day + 'T12:00:00').toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' })}>
      <div className="space-y-3">
        <div className="flex items-baseline justify-between">
          <p className="num text-2xl"><Num>{fmtInt(total)}</Num> <span className="text-sm font-semibold text-white/60">kcal{future ? ' geplant' : ''}</span></p>
          {target != null && <p className={cls('text-sm font-semibold', total > target ? 'text-danger' : 'text-success')}>Ziel {fmtInt(target)}</p>}
        </div>
        {untracked && logs.length > 0 && (
          <p className="text-sm text-white/70 rounded-xl bg-white/[0.06] p-2.5 flex gap-2">
            <Icon name="info" size={18} className="text-white/50 shrink-0 mt-0.5" />
            <span><b>Nicht getrackt</b> – an diesem Tag stehen nur vorab geplante Einträge.</span>
          </p>
        )}
        <MacroBars logs={logs} targets={macros} />
        <div className="divide-y divide-white/[0.06]">
          {!logs.length && <p className="text-sm text-white/60 py-2">Keine Einträge{future ? ' – plane hier Mahlzeiten voraus' : ''}.</p>}
          {logs.map(l => <EntryRow key={l.id} l={l} planned={planned.has(l.id)} onClick={() => onEdit(l)} />)}
        </div>
        <button className="btn-primary w-full" onClick={onAdd}><Icon name="plus" size={18} /> Eintrag für diesen Tag</button>
      </div>
    </Modal>
  )
}

// ---------- Eintrag bearbeiten ----------
// Kalorien oder Menge ändern zieht die Makros im selben Verhältnis mit.
function EditEntry({ entry, onClose, onChanged }:
  { entry: CalorieLog; onClose: () => void; onChanged: () => void }) {
  const [kcal, setKcal] = useState(numInput(Math.round(Number(entry.kcal))))
  const [amount, setAmount] = useState(numInput(entry.amount_g))
  const [label, setLabel] = useState(entryName(entry))
  const [day, setDay] = useState(entry.day)
  const hasAmount = entry.amount_g != null && Number(entry.amount_g) > 0
  const hasMacros = entry.protein_g != null || entry.carbs_g != null || entry.fat_g != null

  // Menge geändert → kcal folgen (und umgekehrt bleibt die Menge proportional)
  function onAmount(v: string) {
    setAmount(v)
    const a = parseNum(v)
    if (a != null && a > 0 && hasAmount) setKcal(String(Math.round(Number(entry.kcal) * a / Number(entry.amount_g))))
  }

  async function save() {
    const v = parseNum(kcal)
    if (v == null || v < 0) return
    const a = parseNum(amount)
    const patch: Partial<CalorieLog> = hasAmount && a != null && a > 0 && Math.round(a) !== Math.round(Number(entry.amount_g))
      ? rescaleByAmount(entry, a)
      : Math.round(v) !== Math.round(Number(entry.kcal)) ? rescaleEntry(entry, v) : {}
    patch.kcal = Math.round(v)
    if (entry.product_name != null) patch.product_name = label.trim() || null
    else patch.label = label.trim() || null
    if (day && day !== entry.day) patch.day = day
    await updateCalorieLog(entry.id, patch)
    toast('Eintrag geändert')
    onChanged()
  }
  async function remove() {
    await deleteCalorieLog(entry.id)
    onChanged()
    toast(`„${entryName(entry) || 'Eintrag'}" gelöscht`, {
      undo: async () => { await addCalorieLog(entry); onChanged() }
    })
  }

  return (
    <Modal open onClose={onClose} title="Eintrag bearbeiten">
      <div className="space-y-3">
        <div className={cls('grid gap-3', hasAmount ? 'grid-cols-2' : 'grid-cols-1')}>
          <div>
            <label className="label" htmlFor="e-kcal">Kalorien</label>
            <input id="e-kcal" className="input text-center num text-2xl" type="text" inputMode="numeric" value={kcal} onChange={e => setKcal(e.target.value)} />
          </div>
          {hasAmount && (
            <div>
              <label className="label" htmlFor="e-amount">Menge (g/ml)</label>
              <input id="e-amount" className="input text-center num text-2xl" type="text" inputMode="numeric" value={amount} onChange={e => onAmount(e.target.value)} />
            </div>
          )}
        </div>
        {hasMacros && <p className="text-xs text-white/60">Protein, Kohlenhydrate und Fett werden im selben Verhältnis angepasst.</p>}
        <div>
          <label className="label" htmlFor="e-label">Bezeichnung</label>
          <input id="e-label" className="input" value={label} onChange={e => setLabel(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="e-day">Tag</label>
          <input id="e-day" className="input" type="date" value={day} onChange={e => setDay(e.target.value)} />
        </div>
        <div className="flex gap-2">
          <AsyncButton className="btn-ghost !text-danger" aria-label="Eintrag löschen" onClick={remove}><Icon name="trash" size={18} /></AsyncButton>
          <AsyncButton className="btn-primary flex-1" onClick={save} busyLabel="Speichern…">Speichern</AsyncButton>
        </div>
      </div>
    </Modal>
  )
}

// ---------- Zahl direkt ----------
function QuickAdd({ onClose, onSave }: { onClose: () => void; onSave: (kcal: number, label: string) => Promise<void> }) {
  const [kcal, setKcal] = useState('')
  const [label, setLabel] = useState('')
  const v = parseNum(kcal)
  return (
    <Modal open onClose={onClose} title="Kalorien eintragen">
      <div className="space-y-3">
        <label className="sr-only" htmlFor="qa-kcal">Kalorien</label>
        <input id="qa-kcal" className="input text-center num text-2xl" type="text" inputMode="numeric"
          value={kcal} onChange={e => setKcal(e.target.value)} placeholder="kcal" autoFocus />
        <label className="sr-only" htmlFor="qa-label">Bezeichnung</label>
        <input id="qa-label" className="input" value={label} onChange={e => setLabel(e.target.value)} placeholder="Bezeichnung (optional), z. B. Mittagessen" />
        <AsyncButton className="btn-primary w-full" disabled={v == null || v <= 0} onClick={() => onSave(Math.round(v!), label.trim())} busyLabel="Speichern…">Eintragen</AsyncButton>
      </div>
    </Modal>
  )
}

// ---------- Lebensmittel-Suche ----------
function SearchModal({ onClose, onPick }: { onClose: () => void; onPick: (p: OffProduct) => void }) {
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState(false)
  const [results, setResults] = useState<OffProduct[] | null>(null)
  async function run() {
    if (!q.trim() || busy) return
    setBusy(true)
    try { setResults(await searchProducts(q.trim())) } catch { setResults([]) }
    setBusy(false)
  }
  return (
    <Modal open onClose={onClose} title="Lebensmittel suchen">
      <div className="space-y-3">
        <form className="flex gap-2" onSubmit={e => { e.preventDefault(); run() }}>
          <label className="sr-only" htmlFor="s-q">Suchbegriff</label>
          <input id="s-q" className="input" value={q} onChange={e => setQ(e.target.value)} placeholder="z. B. Skyr Vanille" autoFocus enterKeyHint="search" />
          <button type="submit" className="btn-primary shrink-0" disabled={busy || !q.trim()}>{busy ? '…' : 'Suchen'}</button>
        </form>
        {busy && <Spinner label="Suche läuft…" />}
        {results != null && !busy && !results.length && <p className="text-sm text-white/60">Nichts gefunden – anders formulieren oder den Barcode scannen.</p>}
        {!!results?.length && !busy && (
          <div className="divide-y divide-white/[0.06] max-h-[50vh] overflow-y-auto -mx-1 px-1">
            {results.map(p => (
              <button key={p.code} onClick={() => onPick(p)} className="w-full min-h-[56px] flex items-center gap-3 py-2 text-left">
                {p.image
                  ? <img src={p.image} alt="" className="w-10 h-10 rounded-xl object-cover bg-white/5 shrink-0" />
                  : <span className="w-10 h-10 rounded-xl bg-white/[0.06] grid place-items-center text-white/60 shrink-0"><Icon name="food" size={18} /></span>}
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold truncate">{p.name}</p>
                  <p className="text-xs text-white/60 truncate">{p.brand ?? 'ohne Marke'}</p>
                </div>
                <span className="text-sm font-bold tabular-nums shrink-0">{p.kcal100} <span className="text-[10px] text-white/60 font-normal">kcal/100 g</span></span>
              </button>
            ))}
          </div>
        )}
      </div>
    </Modal>
  )
}

// ---------- Menge nach Scan/Suche ----------
function ProductAmount({ p, onClose, onSave }:
  { p: OffProduct; onClose: () => void; onSave: (amountG: number) => void | Promise<void> }) {
  const [amount, setAmount] = useState('100')
  const g = parseNum(amount) ?? 0
  return (
    <Modal open onClose={onClose} title="Menge angeben">
      <div className="space-y-3">
        <div className="rounded-2xl bg-surface2 p-3 flex items-center gap-3">
          {p.image && <img src={p.image} alt="" className="w-12 h-12 rounded-xl object-cover bg-white/5 shrink-0" />}
          <div className="min-w-0">
            <p className="font-semibold text-sm">{p.name}{p.brand ? ` · ${p.brand}` : ''}</p>
            <p className="text-xs text-white/60 mt-0.5">{p.kcal100} kcal pro 100 g</p>
          </div>
        </div>
        <div>
          <label className="label" htmlFor="pa-amount">Gegessene Menge (g/ml)</label>
          <input id="pa-amount" className="input text-center num text-2xl" type="text" inputMode="numeric"
            value={amount} onChange={e => setAmount(e.target.value)} onFocus={e => e.currentTarget.select()} autoFocus />
        </div>
        <div className="flex gap-1.5">
          {[50, 100, 150, 200, 250].map(v => (
            <button key={v} className={cls('flex-1 min-h-[40px] rounded-xl text-sm font-semibold', g === v ? 'bg-primary/20 text-primary' : 'bg-white/[0.07]')} onClick={() => setAmount(String(v))}>{v}</button>
          ))}
        </div>
        <p className="text-center text-sm text-white/70">= <b className="text-white">{Math.round((p.kcal100 ?? 0) * g / 100)} kcal</b>
          {p.protein100 != null && <> · {Math.round(p.protein100 * g / 100)} g Protein</>}</p>
        <AsyncButton className="btn-primary w-full" disabled={!(g > 0)} onClick={() => onSave(g)} busyLabel="Speichern…">Eintragen</AsyncButton>
      </div>
    </Modal>
  )
}

// ---------- AI fragen ----------
// Text oder Foto: Claude stellt bei unklaren Mengen bis zu 2 kurze Rückfragen,
// dann kommt die strukturierte Schätzung. Die Foto-Funktion hängt von der
// Server-Version ab und wird nur angeboten, wenn der Server sie meldet.
let photoSupport: boolean | null = null
async function checkPhotoSupport(): Promise<boolean> {
  if (photoSupport != null) return photoSupport
  try {
    const { data, error } = await supabase.functions.invoke('ai-calories', { body: { ping: true } })
    photoSupport = !error && data?.photo === true
  } catch { photoSupport = false }
  return photoSupport
}

function AiModal({ onClose, onSave, saveLabel }: {
  onClose: () => void; onSave: (est: AiEstimate) => void | Promise<void>; saveLabel?: string
}) {
  const [messages, setMessages] = useState<{ role: 'user' | 'assistant'; content: string }[]>([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [est, setEst] = useState<AiEstimate | null>(null)
  const [photo, setPhoto] = useState<{ b64: string; url: string } | null>(null)
  const [canPhoto, setCanPhoto] = useState(photoSupport === true)
  const fileRef = useRef<HTMLInputElement>(null)
  useEffect(() => { checkPhotoSupport().then(setCanPhoto) }, [])

  async function pickPhoto(file: File) {
    try {
      const b64 = await fileToBase64Jpeg(file, 1280)
      setPhoto({ b64, url: `data:image/jpeg;base64,${b64}` })
    } catch (e) { toastError(e) }
    if (fileRef.current) fileRef.current.value = ''
  }

  async function send() {
    const text = input.trim() || (photo && messages.length === 0 ? 'Schätze die Kalorien dieser Mahlzeit.' : '')
    if (!text || busy) return
    const next = [...messages, { role: 'user' as const, content: text }]
    setMessages(next); setInput(''); setBusy(true); setErr(null); setEst(null)
    try {
      const { data, error } = await supabase.functions.invoke('ai-calories', {
        body: { messages: next, ...(photo ? { image: photo.b64, media_type: 'image/jpeg' } : {}) }
      })
      if (error || data?.error) {
        setErr(data?.error ?? 'Anfrage fehlgeschlagen – bitte erneut versuchen.')
        setMessages(messages); setInput(text) // Eingabe nicht verlieren
      } else if (data?.type === 'question' && data.question) {
        setMessages([...next, { role: 'assistant', content: String(data.question) }])
      } else if (data?.type === 'estimate' && data.items?.length) {
        setEst({ items: data.items, note: data.note ?? '' })
      } else {
        setErr('Unerwartete Antwort – bitte erneut versuchen.')
      }
    } catch {
      setErr('Keine Verbindung – bitte erneut versuchen.')
      setMessages(messages); setInput(text)
    }
    setBusy(false)
  }
  const total = est ? Math.round(sum(est.items.map(i => i.kcal))) : 0
  const awaitingAnswer = !est && messages.length > 0 && messages[messages.length - 1].role === 'assistant'

  return (
    <Modal open onClose={onClose} title="AI fragen">
      <div className="space-y-3">
        {photo && (
          <div className="relative w-fit">
            <img src={photo.url} alt="Foto der Mahlzeit" className="h-28 rounded-xl object-cover" />
            {messages.length === 0 && (
              <button className="absolute -top-2 -right-2 w-8 h-8 rounded-full bg-surface2 border border-white/15 grid place-items-center" aria-label="Foto entfernen" onClick={() => setPhoto(null)}>
                <Icon name="x" size={16} />
              </button>
            )}
          </div>
        )}
        {messages.map((m, i) => (
          <p key={i} className={cls('text-sm rounded-2xl px-3.5 py-2.5 max-w-[90%] w-fit',
            m.role === 'user' ? 'bg-primary/15 ml-auto' : 'bg-white/[0.06]')}>
            {m.content}
          </p>
        ))}
        {busy && <Spinner label="Wird geschätzt…" />}
        {err && <p className="text-sm text-danger bg-danger/10 rounded-xl p-3" role="alert">{err}</p>}

        {!est && !busy && (
          <>
            <input ref={fileRef} type="file" accept="image/*" capture="environment" className="hidden"
              onChange={e => { const f = e.target.files?.[0]; if (f) pickPhoto(f) }} />
            {messages.length === 0 ? (
              <>
                <label className="sr-only" htmlFor="ai-text">Beschreibung</label>
                <textarea id="ai-text" className="input min-h-[80px]" value={input} onChange={e => setInput(e.target.value)} autoFocus={!canPhoto}
                  placeholder={photo ? 'Optional: Was ist auf dem Foto, wie groß war die Portion?' : 'Was hast du gegessen? Zum Beispiel: „Schweinebraten mit zwei Knödeln, Soße und einem Bier“'} />
                {canPhoto && !photo && (
                  <button className="btn-ghost w-full" onClick={() => fileRef.current?.click()}><Icon name="camera" size={18} /> Foto vom Essen aufnehmen</button>
                )}
              </>
            ) : (
              <>
                <label className="sr-only" htmlFor="ai-answer">Antwort</label>
                <input id="ai-answer" className="input" value={input} onChange={e => setInput(e.target.value)} autoFocus
                  placeholder={awaitingAnswer ? 'Deine Antwort …' : 'Ergänzung …'}
                  onKeyDown={e => e.key === 'Enter' && send()} />
              </>
            )}
            <button className="btn-primary w-full" disabled={!input.trim() && !(photo && messages.length === 0)} onClick={send}>
              {messages.length === 0 ? 'Kalorien schätzen' : 'Antworten'}
            </button>
          </>
        )}

        {est && (
          <div className="space-y-2">
            <div className="rounded-2xl bg-surface2 px-3 py-1 divide-y divide-white/[0.06]">
              {est.items.map((i, idx) => (
                <div key={idx} className="flex items-center justify-between py-2 gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold truncate">{i.name}</p>
                    <p className="text-[11px] text-white/60">Protein {Math.round(i.protein_g)} · Kohlenhydrate {Math.round(i.carbs_g)} · Fett {Math.round(i.fat_g)} g</p>
                  </div>
                  <span className="font-bold tabular-nums shrink-0">{Math.round(i.kcal)} kcal</span>
                </div>
              ))}
              <div className="flex items-center justify-between py-2.5">
                <span className="text-sm font-bold">Gesamt</span>
                <span className="num text-lg text-primary">{total} kcal</span>
              </div>
            </div>
            {est.note && <p className="text-xs text-white/60">{est.note}</p>}
            <div className="flex gap-2">
              <button className="btn-ghost" onClick={() => { setEst(null); setMessages([]); setInput(''); setPhoto(null) }}>Neu</button>
              <AsyncButton className="btn-primary flex-1" onClick={() => onSave(est)} busyLabel="Speichern…">{saveLabel ?? `Eintragen (${total} kcal)`}</AsyncButton>
            </div>
          </div>
        )}
      </div>
    </Modal>
  )
}

// ---------- Mahlzeiten ----------
// Link zum Teilen mit dem Partner (öffnet dort den Portions-Dialog)
async function shareMeal(m: Meal) {
  const url = `${location.origin}/kalorien?meal=${m.id}`
  if (navigator.share) {
    try { await navigator.share({ title: `${m.name} · ${Math.round(Number(m.kcal))} kcal`, url }) } catch { /* abgebrochen */ }
  } else {
    try { await navigator.clipboard.writeText(url); toast('Link kopiert – schick ihn deinem Partner') }
    catch { toast('Link konnte nicht kopiert werden', { kind: 'error' }) }
  }
}

function MealsModal({ meals, uid, onClose, onChanged, onLog }: {
  meals: Meal[]; uid: string; onClose: () => void; onChanged: () => void; onLog: (m: Meal) => void
}) {
  const [builder, setBuilder] = useState(false)
  if (builder) return <MealBuilder uid={uid} onClose={() => setBuilder(false)} onSaved={() => { setBuilder(false); onChanged() }} />
  return (
    <Modal open onClose={onClose} title="Meine Mahlzeiten">
      <div className="space-y-3">
        {!meals.length && <p className="text-sm text-white/70">Noch keine Mahlzeiten gespeichert. Lege an, was du oft isst – danach ist es ein Tipp.</p>}
        <div className="divide-y divide-white/[0.06]">
          {meals.map(m => (
            <div key={m.id} className="flex items-center gap-1 py-1.5">
              <button className="flex-1 min-w-0 min-h-[52px] flex items-center gap-3 text-left" onClick={() => onLog(m)}>
                {m.image_url
                  ? <img src={m.image_url} alt="" className="w-10 h-10 rounded-xl object-cover bg-white/5 shrink-0" />
                  : <span className="w-10 h-10 rounded-xl bg-white/[0.06] grid place-items-center text-white/60 shrink-0"><Icon name="food" size={18} /></span>}
                <span className="min-w-0">
                  <span className="block text-sm font-semibold truncate">{m.name}</span>
                  <span className="block text-xs text-white/60">{fmtInt(Number(m.kcal))} kcal · {m.items.length} Zutaten</span>
                </span>
              </button>
              <IconButton icon="share" label={`${m.name} teilen`} onClick={() => shareMeal(m)} />
              <IconButton icon="trash" label={`${m.name} löschen`} onClick={async () => {
                if (!await confirmDialog({ title: `„${m.name}" löschen?`, body: 'Bereits eingetragene Kalorien bleiben erhalten.', confirm: 'Löschen', danger: true })) return
                try { await deleteMeal(m.id); onChanged(); toast('Mahlzeit gelöscht') } catch (e) { toastError(e) }
              }} />
            </div>
          ))}
        </div>
        <button className="btn-ghost w-full" onClick={() => setBuilder(true)}><Icon name="plus" size={18} /> Neue Mahlzeit anlegen</button>
      </div>
    </Modal>
  )
}

// Portion wählen: ganze Mahlzeit, Bruchteil oder eigener Prozentwert
function MealPortionModal({ meal, fromShare, onClose, onLog }: {
  meal: Meal; fromShare: boolean
  onClose: () => void; onLog: (fraction: number, saveCopy: boolean) => Promise<void>
}) {
  const [fraction, setFraction] = useState(1)
  const [custom, setCustom] = useState('')
  const [saveCopy, setSaveCopy] = useState(fromShare)
  const OPTIONS = [
    { label: '¼', v: 0.25 }, { label: '⅓', v: 1 / 3 }, { label: '½', v: 0.5 },
    { label: '¾', v: 0.75 }, { label: 'Ganz', v: 1 }
  ]
  const kcal = Math.round(Number(meal.kcal) * fraction)
  return (
    <Modal open onClose={onClose} title={fromShare ? 'Geteilte Mahlzeit' : 'Portion wählen'}>
      <div className="space-y-3">
        <div className="rounded-2xl bg-surface2 p-3 flex items-center gap-3">
          {meal.image_url
            ? <img src={meal.image_url} alt="" className="w-12 h-12 rounded-xl object-cover bg-white/5 shrink-0" />
            : <span className="w-12 h-12 rounded-xl bg-white/[0.06] grid place-items-center text-white/60 shrink-0"><Icon name="food" /></span>}
          <div className="min-w-0">
            <p className="font-semibold text-sm">{meal.name}</p>
            <p className="text-xs text-white/60 mt-0.5">{fmtInt(Number(meal.kcal))} kcal gesamt · {meal.items.length} Zutaten</p>
          </div>
        </div>
        {fromShare && <p className="text-xs text-accent">Mit dir geteilt – wird in deine Kalorienliste eingetragen.</p>}
        <div>
          <span className="label">Wie viel davon hast du gegessen?</span>
          <div className="flex gap-1.5">
            {OPTIONS.map(o => (
              <button key={o.label} onClick={() => { setFraction(o.v); setCustom('') }} aria-pressed={Math.abs(fraction - o.v) < 0.001 && !custom}
                className={cls('flex-1 min-h-[44px] rounded-xl text-sm font-semibold', Math.abs(fraction - o.v) < 0.001 && !custom ? 'bg-primary text-on-primary' : 'bg-white/[0.07]')}>
                {o.label}
              </button>
            ))}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <label className="sr-only" htmlFor="mp-custom">Eigener Anteil in Prozent</label>
          <input id="mp-custom" className="input" type="text" inputMode="numeric" value={custom} placeholder="Eigener Anteil"
            onChange={e => {
              setCustom(e.target.value)
              const v = parseNum(e.target.value)
              if (v != null && v > 0 && v <= 100) setFraction(v / 100)
            }} />
          <span className="text-sm text-white/60 shrink-0">%</span>
        </div>
        <p className="text-center text-sm text-white/70">
          = <b className="text-white">{kcal} kcal</b>
          {meal.protein_g != null && <> · {Math.round(Number(meal.protein_g) * fraction)} g Protein</>}
        </p>
        {fromShare && (
          <label className="flex items-center gap-2.5 text-sm cursor-pointer min-h-[40px]">
            <input type="checkbox" className="accent-primary w-5 h-5" checked={saveCopy} onChange={e => setSaveCopy(e.target.checked)} />
            Auch in meine Mahlzeiten übernehmen
          </label>
        )}
        <AsyncButton className="btn-primary w-full" onClick={() => onLog(fraction, saveCopy)} busyLabel="Speichern…">
          Eintragen ({kcal} kcal)
        </AsyncButton>
      </div>
    </Modal>
  )
}

function MealBuilder({ uid, onClose, onSaved }: { uid: string; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState('')
  const [items, setItems] = useState<MealItem[]>([])
  const [image, setImage] = useState<string | null>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [scanOpen, setScanOpen] = useState(false)
  const [aiOpen, setAiOpen] = useState(false)
  const [scanErr, setScanErr] = useState<string | null>(null)
  const [scanBusy, setScanBusy] = useState(false)
  const [product, setProduct] = useState<OffProduct | null>(null)
  // Zutat von Hand
  const [mName, setMName] = useState(''); const [mG, setMG] = useState(''); const [mKcal, setMKcal] = useState('')

  async function onDetect(code: string) {
    setScanOpen(false); setScanBusy(true); setScanErr(null)
    try {
      const p = await lookupBarcode(code)
      if (!p || p.kcal100 == null) setScanErr(`Produkt ${code} nicht gefunden – bitte suchen oder von Hand eintragen.`)
      else setProduct(p)
    } catch { setScanErr('Produktsuche fehlgeschlagen – bist du online?') }
    setScanBusy(false)
  }

  const totals = {
    kcal: Math.round(sum(items.map(i => i.kcal))),
    p: r1(sum(items.map(i => i.protein_g))), c: r1(sum(items.map(i => i.carbs_g))), f: r1(sum(items.map(i => i.fat_g)))
  }

  function addManual() {
    const kcal = parseNum(mKcal)
    if (!mName.trim() || kcal == null || kcal <= 0) return
    setItems(prev => [...prev, { name: mName.trim(), amount_g: parseNum(mG), kcal, protein_g: null, carbs_g: null, fat_g: null }])
    setMName(''); setMG(''); setMKcal('')
  }

  return (
    <Modal open onClose={onClose} title="Neue Mahlzeit">
      <div className="space-y-3">
        <label className="sr-only" htmlFor="mb-name">Name der Mahlzeit</label>
        <input id="mb-name" className="input" value={name} onChange={e => setName(e.target.value)} placeholder="Name, z. B. Porridge mit Beeren" autoFocus />

        {!!items.length && (
          <div className="rounded-2xl bg-surface2 px-3 py-1 divide-y divide-white/[0.06]">
            {items.map((i, idx) => (
              <div key={idx} className="flex items-center justify-between gap-2 min-h-[44px]">
                <p className="text-sm truncate">{i.name}{i.amount_g ? ` (${i.amount_g} g)` : ''}</p>
                <span className="flex items-center shrink-0">
                  <span className="text-sm font-semibold tabular-nums">{Math.round(i.kcal)} kcal</span>
                  <IconButton icon="x" label={`${i.name} entfernen`} size={16} onClick={() => setItems(prev => prev.filter((_, j) => j !== idx))} />
                </span>
              </div>
            ))}
            <div className="flex items-center justify-between py-2.5 text-sm">
              <span className="text-white/70">Protein {fmtNum(totals.p)} · KH {fmtNum(totals.c)} · Fett {fmtNum(totals.f)} g</span>
              <span className="num text-primary">{totals.kcal} kcal</span>
            </div>
          </div>
        )}

        {/* Zutaten aus allen Quellen hinzufügen */}
        <div className="grid grid-cols-3 gap-1.5">
          {[
            { icon: 'search', label: 'Suche', fn: () => setSearchOpen(true) },
            { icon: 'scan', label: 'Barcode', fn: () => setScanOpen(true) },
            { icon: 'spark', label: 'AI', fn: () => setAiOpen(true) }
          ].map(a => (
            <button key={a.label} className="min-h-[52px] rounded-xl border border-white/10 text-sm font-semibold flex flex-col items-center justify-center gap-0.5" onClick={a.fn}>
              <Icon name={a.icon} size={18} className="text-primary" />{a.label}
            </button>
          ))}
        </div>
        {scanBusy && <Spinner label="Produkt wird gesucht…" />}
        {scanErr && <p className="text-sm text-danger bg-danger/10 rounded-xl p-3" role="alert">{scanErr}</p>}

        <div className="rounded-2xl bg-surface2 p-3 space-y-2">
          <p className="text-xs text-white/60">Zutat von Hand</p>
          <input className="input" value={mName} onChange={e => setMName(e.target.value)} placeholder="Zutat, z. B. Butter" aria-label="Zutat" />
          <div className="flex gap-2">
            <input className="input" type="text" inputMode="numeric" value={mG} onChange={e => setMG(e.target.value)} placeholder="Gramm" aria-label="Menge in Gramm" />
            <input className="input" type="text" inputMode="numeric" value={mKcal} onChange={e => setMKcal(e.target.value)} placeholder="kcal" aria-label="Kalorien" />
            <IconButton icon="plus" label="Zutat hinzufügen" className="bg-white/[0.07]" onClick={addManual} />
          </div>
        </div>

        <AsyncButton className="btn-primary w-full" disabled={!name.trim() || !items.length} busyLabel="Speichern…" onClick={async () => {
          await addMeal({
            user_id: uid, name: name.trim(), kcal: totals.kcal,
            protein_g: totals.p || null, carbs_g: totals.c || null, fat_g: totals.f || null,
            items, image_url: image
          })
          toast('Mahlzeit gespeichert')
          onSaved()
        }}>Mahlzeit speichern ({totals.kcal} kcal)</AsyncButton>
      </div>

      {searchOpen && (
        <SearchModal onClose={() => setSearchOpen(false)} onPick={p => { setSearchOpen(false); setProduct(p) }} />
      )}
      {scanOpen && (
        <Suspense fallback={<div className="fixed inset-0 !m-0 z-[60] bg-black grid place-items-center"><Spinner label="Scanner lädt…" /></div>}>
          <BarcodeScanner onDetect={onDetect} onClose={() => setScanOpen(false)} />
        </Suspense>
      )}
      {aiOpen && (
        <AiModal saveLabel="Als Zutaten übernehmen" onClose={() => setAiOpen(false)} onSave={(est) => {
          setItems(prev => [...prev, ...est.items.map(i => ({
            name: i.name, amount_g: null,
            kcal: Math.round(i.kcal), protein_g: r1(i.protein_g), carbs_g: r1(i.carbs_g), fat_g: r1(i.fat_g)
          }))])
          setAiOpen(false)
        }} />
      )}
      {product && (
        <ProductAmount p={product} onClose={() => setProduct(null)} onSave={(g) => {
          const f = g / 100
          setItems(prev => [...prev, {
            name: product.brand ? `${product.name} (${product.brand})` : product.name,
            amount_g: g,
            kcal: Math.round((product.kcal100 ?? 0) * f),
            protein_g: product.protein100 != null ? r1(product.protein100 * f) : null,
            carbs_g: product.carbs100 != null ? r1(product.carbs100 * f) : null,
            fat_g: product.fat100 != null ? r1(product.fat100 * f) : null
          }])
          if (!image && product.image) setImage(product.image)
          setProduct(null)
        }} />
      )}
    </Modal>
  )
}

// ---------- Ziel ----------
function GoalSettings({ uid, settings, breakdown, currentWeight, autoWpw, load, onChange }: {
  uid: string; settings: Settings; breakdown: ReturnType<typeof calorieTarget> | null
  currentWeight: number | null; autoWpw: number | null; load: TrainingLoad
  onChange: () => void
}) {
  const nav = useNavigate()
  const save = async (patch: Partial<Settings>) => {
    try { await updateSettings(uid, patch); onChange() } catch (e) { toastError(e) }
  }
  const [showWhy, setShowWhy] = useState(false)
  const goalRec = settings.height_cm ? recommendedGoalWeight(Number(settings.height_cm), settings.sex ?? 'm') : null

  return (
    <div className="space-y-4">
      {breakdown ? (
        <div className="card">
          <p className="eyebrow">Dein Kalorienziel</p>
          <p className="num text-4xl mt-1"><Num>{fmtInt(settings.calorie_override ?? breakdown.target)}</Num> <span className="text-base font-semibold text-white/60">kcal pro Tag</span></p>
          {settings.calorie_override != null && <p className="text-xs text-accent mt-1">Von Hand festgelegt (berechnet wären {fmtInt(breakdown.target)} kcal)</p>}
          <button className="text-sm text-white/70 underline underline-offset-4 mt-2 min-h-[40px]" onClick={() => setShowWhy(s => !s)} aria-expanded={showWhy}>
            {showWhy ? 'Berechnung ausblenden' : 'So wird das Ziel berechnet'}
          </button>
          {showWhy && (
            <div className="mt-2 space-y-2.5">
              {breakdown.parts.map(p => (
                <div key={p.label} className="flex items-start justify-between gap-3 text-sm">
                  <div className="min-w-0">
                    <p className="font-semibold">{p.label}</p>
                    <p className="text-xs text-white/60 leading-snug">{p.note}</p>
                  </div>
                  <span className="font-semibold tabular-nums shrink-0">{p.value}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="card">
          <p className="font-semibold">Noch kein Kalorienziel</p>
          <p className="text-sm text-white/70 mt-1">Dafür braucht die App Größe, Geburtsjahr, Geschlecht und mindestens einen Gewichtseintrag{currentWeight == null ? ' – das Gewicht fehlt noch' : ''}.</p>
          <button className="btn-ghost mt-3" onClick={() => nav('/profile')}>Im Profil ergänzen</button>
        </div>
      )}

      <div className="card space-y-3">
        <p className="font-bold text-sm">Ziel</p>
        <div className="grid grid-cols-2 gap-1.5">
          {(Object.keys(GOAL_LABEL) as GoalType[]).map(g => (
            <button key={g} onClick={() => save({ goal_type: g })} aria-pressed={settings.goal_type === g}
              className={cls('min-h-[44px] rounded-xl text-sm font-semibold px-2', settings.goal_type === g ? 'bg-primary text-on-primary' : 'bg-white/[0.07]')}>{GOAL_LABEL[g]}</button>
          ))}
        </div>
        <p className="text-xs text-white/60 leading-relaxed">
          Cut nimmt etwa 0,5 % des Körpergewichts pro Woche ab und schont die Muskeln. Abnehmen geht schneller, mit etwas höherem Risiko für Muskelverlust.
        </p>
        <div className="flex items-center justify-between gap-3 pt-1">
          <div>
            <p className="text-sm font-semibold">Training einrechnen</p>
            <p className="text-xs text-white/60">
              Ø {load.avgSessionMin ?? '–'} min und {load.avgTonnageKg != null ? fmtInt(load.avgTonnageKg) : '–'} kg pro Training (letzte 4 Wochen)
            </p>
          </div>
          <Switch on={settings.calorie_training_link} label="Training ins Kalorienziel einrechnen" onChange={v => save({ calorie_training_link: v })} />
        </div>
        <Field label={`Trainings pro Woche (automatisch: ${autoWpw ?? Math.round(load.observedPerWeek)})`}
          value={settings.planned_workouts} placeholder="automatisch" min={0} max={14}
          onSave={v => save({ planned_workouts: Math.round(v) })} onClear={() => save({ planned_workouts: null })} />
        <div className="grid grid-cols-2 gap-3">
          <Field label="Zielgewicht (kg)" value={settings.goal_weight != null ? Number(settings.goal_weight) : null} min={30} max={300}
            onSave={v => save({ goal_weight: v })} onClear={() => save({ goal_weight: null })} />
          <Field label="Festes Ziel (kcal)" value={settings.calorie_override} placeholder="automatisch" min={800} max={8000}
            onSave={v => save({ calorie_override: Math.round(v) })} onClear={() => save({ calorie_override: null })} />
        </div>
        {goalRec != null && <p className="text-xs text-white/60">Empfohlenes Zielgewicht für dich: etwa {goalRec} kg{currentWeight ? ` (aktuell ${fmtNum(currentWeight)} kg)` : ''}</p>}
      </div>

      <button className="card w-full text-left flex items-center gap-3 active:scale-[0.99] transition" onClick={() => nav('/profile')}>
        <Icon name="user" className="text-white/60" />
        <span className="flex-1 min-w-0">
          <span className="block text-sm font-semibold">Größe, Geburtsjahr, Geschlecht</span>
          <span className="block text-xs text-white/60">{[settings.height_cm ? `${fmtNum(Number(settings.height_cm), 0)} cm` : null, settings.birth_year, settings.sex === 'f' ? 'weiblich' : settings.sex === 'm' ? 'männlich' : null].filter(Boolean).join(' · ') || 'noch nicht angegeben'} – im Profil ändern</span>
        </span>
        <Icon name="right" size={18} className="text-white/60" />
      </button>
    </div>
  )
}

// Zahlenfeld, das beim Verlassen speichert – aber nur geänderte, plausible Werte
function Field({ label, value, onSave, onClear, placeholder, min, max }: {
  label: string; value: number | null; onSave: (v: number) => void; onClear?: () => void; placeholder?: string; min: number; max: number
}) {
  const [draft, setDraft] = useState(numInput(value))
  const [bad, setBad] = useState(false)
  useEffect(() => { setDraft(numInput(value)) }, [value])
  return (
    <div>
      <label className="label">{label}
        <input className={cls('input mt-1', bad && '!border-danger')} type="text" inputMode="decimal" value={draft} placeholder={placeholder ?? '–'}
          onChange={e => { setDraft(e.target.value); setBad(false) }}
          onBlur={() => {
            const v = parseNum(draft)
            if (draft.trim() === '') { if (value != null && onClear) onClear(); return }
            if (v == null || v < min || v > max) { setBad(true); return }
            if (v !== value) onSave(v)
          }} />
      </label>
      {bad && <p className="text-xs text-danger mt-1" role="alert">Bitte einen Wert zwischen {min} und {max} eingeben.</p>}
    </div>
  )
}
