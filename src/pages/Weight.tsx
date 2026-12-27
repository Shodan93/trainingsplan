import { useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ResponsiveContainer, LineChart, Line, XAxis, YAxis, Tooltip, CartesianGrid, ReferenceLine
} from 'recharts'
import { useAuth } from '../lib/auth'
import {
  getWeightLogs, addWeightLog, updateWeightLog, deleteWeightLog, getSettings, updateSettings,
  getMeasurements, addMeasurement, deleteMeasurement
} from '../lib/db'
import { WeightLog, Settings, BodyMeasurement } from '../lib/types'
import {
  toPoints, trendSeries, currentTrend, goalPrognosis, periodStats,
  bmi, bmiCategory, normalWeightRange, recommendedGoalWeight, BMI_CATEGORIES
} from '../lib/health'
import { usePendingRows } from '../lib/sync'
import { openQuick } from '../lib/quick'
import { PageSkeleton, Modal, ProgressBar, TopTabs, EmptyState, AsyncButton, IconButton, confirmDialog, toast } from '../components/ui'
import { Icon } from '../components/icons'
import { cls, fmtDate, fmtNum, parseNum, numInput } from '../lib/utils'
import { C, chart, motionOn } from '../lib/theme'
import { Num } from '../components/motion'

const SEGMENTS = ['Übersicht', 'Verlauf', 'Statistik', 'BMI', 'Maße'] as const
type Segment = typeof SEGMENTS[number]
const PERIODS = [
  { label: 'Woche', days: 7 }, { label: 'Monat', days: 30 },
  { label: 'Jahr', days: 365 }, { label: 'Gesamt', days: null as number | null }
]

const fmtKg = (v: number | null | undefined, digits = 1) => v == null ? '–' : `${fmtNum(v, digits)} kg`
const signed = (v: number, digits = 1) => `${v > 0 ? '+' : v < 0 ? '−' : '±'}${fmtNum(Math.abs(v), digits)}`
const fmtTime = (d: string) => new Date(d).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' })

// Ob eine Veränderung „gut" ist, hängt vom Ziel ab: beim Aufbau ist ein Plus
// erwünscht, beim Abnehmen ein Minus. Beim Halten bleibt es neutral.
type Dir = 'down' | 'up' | 'none'
const goalDir = (s: Settings | null): Dir => s?.goal_type === 'lean_bulk' ? 'up' : s?.goal_type === 'cut' || s?.goal_type === 'lose' ? 'down' : 'none'
const tone = (delta: number | null | undefined, dir: Dir): 'good' | 'bad' | undefined => {
  if (delta == null || Math.abs(delta) < 0.05 || dir === 'none') return undefined
  return (delta < 0) === (dir === 'down') ? 'good' : 'bad'
}

export default function Weight() {
  const { profile } = useAuth()
  const qc = useQueryClient()
  const [seg, setSeg] = useState<Segment>('Übersicht')
  const [editLog, setEditLog] = useState<WeightLog | null>(null)

  const { data, isLoading } = useQuery({
    queryKey: ['weight', profile?.id],
    enabled: !!profile,
    queryFn: async () => {
      const [logs, settings] = await Promise.all([getWeightLogs(profile!.id), getSettings(profile!.id)])
      return { logs, settings }
    }
  })
  const pending = usePendingRows<WeightLog>('weight_logs')
  const logs = useMemo(() => [...pending, ...(data?.logs ?? [])]
    .sort((a, b) => b.measured_at.localeCompare(a.measured_at)), [pending, data])
  const settings = data?.settings ?? null
  const points = useMemo(() => toPoints(logs), [logs])
  const dir = goalDir(settings)
  const refresh = () => ['weight', 'today', 'quick', 'calories'].forEach(k => qc.invalidateQueries({ queryKey: [k] }))

  if (isLoading) return <PageSkeleton rows={5} />

  return (
    <div className="space-y-4 py-2">
      <div className="flex items-center justify-between pt-2 gap-3">
        <h1 className="text-2xl font-bold font-display">Körper</h1>
        <button className="btn-primary btn-sm" onClick={() => openQuick('Gewicht')}><Icon name="plus" size={16} /> Gewicht</button>
      </div>
      <TopTabs items={SEGMENTS} value={seg} onChange={setSeg} />

      {seg === 'Maße' ? <Measurements uid={profile!.id} />
        : !logs.length ? (
          <EmptyState icon="scale" title="Noch kein Gewicht eingetragen" hint="Ein Eintrag pro Tag reicht – daraus entstehen Trend, Prognose und dein Kalorienziel.">
            <button className="btn-primary" onClick={() => openQuick('Gewicht')}>Erstes Gewicht eintragen</button>
          </EmptyState>
        ) : (
          <>
            {seg === 'Übersicht' && <Overview points={points} settings={settings} onGoal={async (g) => { await updateSettings(profile!.id, { goal_weight: g }); refresh() }} />}
            {seg === 'Statistik' && <Statistik points={points} settings={settings} dir={dir} />}
            {seg === 'BMI' && <BmiView points={points} settings={settings} />}
            {seg === 'Verlauf' && <Verlauf logs={logs} dir={dir} onEdit={setEditLog} />}
          </>
        )}

      {editLog && (
        <EntryModal log={editLog} onClose={() => setEditLog(null)}
          onDelete={async () => {
            const old = editLog
            await deleteWeightLog(old.id)
            setEditLog(null); refresh()
            toast(`${fmtKg(Number(old.weight))} gelöscht`, { undo: async () => { await addWeightLog(old.user_id, Number(old.weight), old.measured_at, old.id); refresh() } })
          }}
          onSave={async (w, at) => { await updateWeightLog(editLog.id, { weight: w, measured_at: at }); setEditLog(null); refresh(); toast('Eintrag geändert') }} />
      )}
    </div>
  )
}

// ---------- Übersicht ----------
function Overview({ points, settings, onGoal }:
  { points: { t: number; w: number }[]; settings: Settings | null; onGoal: (g: number) => Promise<void> }) {
  const current = points[points.length - 1]?.w ?? null
  const trend = currentTrend(points)
  const goal = settings?.goal_weight != null ? Number(settings.goal_weight) : null
  const prognosis = goal != null ? goalPrognosis(points, goal) : null
  const start = points[0]?.w ?? null
  const pct = goal != null && start != null && current != null && Math.abs(start - goal) > 0.1
    ? Math.min(100, Math.max(0, ((start - current) / (start - goal)) * 100)) : 0
  const [editGoal, setEditGoal] = useState(false)

  const data = useMemo(() => {
    const since = Date.now() - 90 * 86400000
    const tr = trendSeries(points)
    return points.map((p, i) => ({ p, t: tr[i] })).filter(x => x.p.t >= since).map(({ p, t }) => ({
      d: new Date(p.t).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' }),
      Gewicht: p.w, Trend: t?.w
    }))
  }, [points])

  return (
    <div className="space-y-4">
      <div className="card">
        <p className="eyebrow">Aktuelles Gewicht</p>
        <p className="num text-4xl mt-1"><Num>{fmtKg(current)}</Num></p>
        <p className="text-sm text-white/70 mt-1">Trend {fmtKg(trend)}</p>
        <div className="flex items-center justify-between mt-4 mb-1.5">
          <button className="text-sm underline underline-offset-4 min-h-[40px]" onClick={() => setEditGoal(true)}>
            Ziel {goal != null ? fmtKg(goal) : 'festlegen'}
          </button>
          {goal != null && <span className="text-sm font-bold text-primary tabular-nums">{Math.round(pct)} %</span>}
        </div>
        {goal != null && <ProgressBar pct={pct} />}
        {goal != null && (
          <p className="text-xs text-white/60 mt-3">
            {prognosis ? `Bei diesem Tempo erreicht um den ${fmtDate(prognosis.toISOString())}` : 'Der Trend zeigt gerade nicht in Richtung Ziel.'}
          </p>
        )}
      </div>

      <div className="card">
        <div className="flex items-baseline justify-between mb-3">
          <p className="font-bold text-sm">Letzte 90 Tage</p>
          <p className="text-[11px] text-white/60 flex items-center gap-3">
            <span className="flex items-center gap-1"><span className="w-3 h-0.5 rounded" style={{ background: C.primary }} /> Trend</span>
            <span className="flex items-center gap-1"><span className="w-3 h-0.5 rounded" style={{ background: C.ink(0.35) }} /> Messung</span>
          </p>
        </div>
        <ResponsiveContainer width="100%" height={210}>
          <LineChart data={data}>
            <CartesianGrid strokeDasharray="3 3" stroke={chart.grid} vertical={false} />
            <XAxis dataKey="d" tick={chart.tick} minTickGap={30} tickLine={false} axisLine={false} />
            <YAxis tick={chart.tick} width={34} tickLine={false} axisLine={false} allowDecimals={false}
              domain={[(min: number) => Math.floor(min - 0.5), (max: number) => Math.ceil(max + 0.5)]} />
            <Tooltip contentStyle={chart.tooltip} formatter={(v: number) => `${fmtNum(v)} kg`} />
            {goal != null && <ReferenceLine y={goal} stroke={C.success} strokeDasharray="4 4" />}
            <Line isAnimationActive={motionOn()} animationDuration={950} animationEasing="ease-out" type="monotone" dataKey="Gewicht" stroke={C.ink(0.35)} strokeWidth={1.5} dot={false} />
            <Line isAnimationActive={motionOn()} animationDuration={950} animationEasing="ease-out" type="monotone" dataKey="Trend" stroke={C.primary} strokeWidth={2.5} dot={false} />
          </LineChart>
        </ResponsiveContainer>
      </div>

      {editGoal && <GoalModal current={goal} settings={settings} onClose={() => setEditGoal(false)} onSave={async (g) => { await onGoal(g); setEditGoal(false) }} />}
    </div>
  )
}

function GoalModal({ current, settings, onClose, onSave }:
  { current: number | null; settings: Settings | null; onClose: () => void; onSave: (g: number) => Promise<void> }) {
  const [val, setVal] = useState(numInput(current))
  const rec = settings?.height_cm ? recommendedGoalWeight(Number(settings.height_cm), settings.sex ?? 'm') : null
  const g = parseNum(val)
  const valid = g != null && g >= 30 && g <= 300
  return (
    <Modal open onClose={onClose} title="Zielgewicht">
      <div className="space-y-3">
        <label className="sr-only" htmlFor="goal-w">Zielgewicht in kg</label>
        <input id="goal-w" className="input text-center num text-2xl" type="text" inputMode="decimal" value={val}
          onChange={e => setVal(e.target.value)} placeholder="z. B. 84" autoFocus />
        {rec != null && (
          <button className="btn-ghost w-full text-sm flex-col !gap-0.5 !py-2" onClick={() => setVal(String(rec))}>
            Empfehlung übernehmen: {rec} kg
            <span className="block text-[11px] text-white/60 font-normal">aus Größe und Geschlecht, mit Kraftsport-Muskelmasse</span>
          </button>
        )}
        <AsyncButton className="btn-primary w-full" disabled={!valid} onClick={() => onSave(g!)} busyLabel="Speichern…">Speichern</AsyncButton>
      </div>
    </Modal>
  )
}

// ---------- Statistik ----------
function Statistik({ points, settings, dir }: { points: { t: number; w: number }[]; settings: Settings | null; dir: Dir }) {
  const [period, setPeriod] = useState(PERIODS[1].label)
  const st = periodStats(points, PERIODS.find(p => p.label === period)?.days ?? null)
  const all = periodStats(points, null)
  const perWeekLabel = st.perWeek == null ? undefined
    : Math.abs(st.perWeek) < 0.1 ? 'stabil' : st.perWeek > 0 ? 'Zunahme' : 'Abnahme'
  const height = settings?.height_cm ? Number(settings.height_cm) : null
  const cur = points[points.length - 1]?.w ?? null
  const curBmi = height && cur ? bmi(cur, height) : null
  const avg = points.length ? points.reduce((a, p) => a + p.w, 0) / points.length : null
  const rangePos = all.min != null && all.max != null && cur != null && all.max > all.min
    ? ((cur - all.min) / (all.max - all.min)) * 100 : 50

  return (
    <div className="space-y-4">
      <TopTabs items={PERIODS.map(p => p.label)} value={period} onChange={setPeriod} />
      <div className="grid grid-cols-2 gap-3">
        <Tile value={st.change != null ? `${signed(st.change)} kg` : '–'} label="Änderung" tone={tone(st.change, dir)} />
        <Tile value={st.perWeek != null ? `${signed(st.perWeek)} kg` : '–'} label="pro Woche" chip={perWeekLabel} />
        <Tile value={st.min != null ? `${fmtNum(st.min)}–${fmtNum(st.max)}` : '–'} label="Tiefst – Höchst (kg)" />
        <Tile value={st.stdev != null ? `±${fmtNum(st.stdev)} kg` : '–'} label="Schwankung" />
      </div>

      <div className="card">
        <p className="font-bold text-sm">Gewichtsbereich</p>
        <p className="text-xs text-white/60 mb-5">seit {points.length ? fmtDate(new Date(points[0].t).toISOString()) : '–'} · {all.count} Einträge</p>
        <div className="relative h-2 rounded-full bg-white/10 mb-3">
          {avg != null && all.min != null && all.max != null && all.max > all.min && (
            <div className="absolute top-[-4px] w-0.5 h-4 bg-white/50" style={{ left: `${((avg - all.min) / (all.max - all.min)) * 100}%` }} />
          )}
          <div className="absolute top-[-4px] w-4 h-4 rounded-full bg-primary -translate-x-1/2 ring-2 ring-surface" style={{ left: `${rangePos}%` }} />
        </div>
        <div className="flex justify-between text-sm">
          <div><p className="font-semibold tabular-nums">{fmtKg(all.min)}</p><p className="text-[11px] text-white/60">Tiefstwert</p></div>
          <div className="text-center"><p className="font-semibold tabular-nums">{fmtKg(avg)}</p><p className="text-[11px] text-white/60">Durchschnitt</p></div>
          <div className="text-right"><p className="font-semibold tabular-nums">{fmtKg(all.max)}</p><p className="text-[11px] text-white/60">Höchstwert</p></div>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <Tile value={all.change != null ? `${signed(all.change)} kg` : '–'} label="seit Beginn" tone={tone(all.change, dir)} />
        <Tile value={curBmi != null ? fmtNum(curBmi) : '–'} label="aktueller BMI" />
      </div>
    </div>
  )
}

function Tile({ value, label, chip, tone }: { value: string; label: string; chip?: string; tone?: 'good' | 'bad' }) {
  return (
    <div className="card !py-3.5">
      <p className={cls('num text-xl', tone === 'good' && 'text-success', tone === 'bad' && 'text-danger')}><Num>{value}</Num></p>
      <p className="text-xs text-white/60 mt-0.5">{label}</p>
      {chip && <span className="chip bg-white/10 text-white/70 mt-1.5 inline-block">{chip}</span>}
    </div>
  )
}

// ---------- BMI ----------
function BmiView({ points, settings }: { points: { t: number; w: number }[]; settings: Settings | null }) {
  const height = settings?.height_cm ? Number(settings.height_cm) : null
  const cur = points[points.length - 1]?.w ?? null
  if (!height || cur == null) return <div className="card text-white/70 text-sm">Für den BMI fehlt deine Größe – trag sie im Profil unter „Einstellungen“ ein.</div>
  const v = bmi(cur, height)
  const cat = bmiCategory(v)
  const [lo, hi] = normalWeightRange(height)
  const dev = cur - (v > 24.9 ? hi : v < 18.5 ? lo : cur)

  return (
    <div className="space-y-4">
      <div className="card">
        <BmiGauge value={v} />
        <div className="divide-y divide-white/[0.06] text-sm mt-2">
          <Row k="Größe" v={`${fmtNum(height, 0)} cm`} />
          <Row k="Gewicht" v={fmtKg(cur)} />
          <Row k="Normalbereich" v={`${fmtNum(lo)} – ${fmtNum(hi)} kg`} />
          <Row k="Abstand zum Normalbereich" v={Math.abs(dev) < 0.05 ? 'im Bereich' : `${signed(dev)} kg`} />
        </div>
        <p className="text-[11px] text-white/60 mt-3 leading-relaxed">Der BMI unterscheidet nicht zwischen Muskeln und Fett. Bei viel Muskelmasse liegt er oft über 25, ohne dass das ungesund wäre.</p>
      </div>
      <div className="card">
        <p className="font-bold text-sm mb-2">Kategorien</p>
        <div className="space-y-1">
          {BMI_CATEGORIES.map((c, i) => (
            <div key={c.label} className={cls('flex items-center justify-between rounded-lg px-2.5 py-2 text-sm', c.label === cat.label && 'bg-white/10 font-semibold')}>
              <span className="flex items-center gap-2"><span className="w-1 h-4 rounded" style={{ background: c.color }} />{c.label}</span>
              <span className="text-white/70 tabular-nums">
                {c.max === Infinity ? '≥ 40,0' : i === 0 ? `≤ ${fmtNum(c.max)}` : `${fmtNum(BMI_CATEGORIES[i - 1].max + 0.1)} – ${fmtNum(c.max)}`}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex items-center justify-between py-2.5">
      <span className="text-white/70">{k}</span>
      <span className="font-semibold tabular-nums">{v}</span>
    </div>
  )
}

// Halbkreis-Anzeige 13,5–39,9
function BmiGauge({ value }: { value: number }) {
  const min = 13.5, max = 39.9
  const clamp = Math.min(max, Math.max(min, value))
  const angle = ((clamp - min) / (max - min)) * 180
  const arc = (from: number, to: number, color: string) => {
    const a0 = Math.PI * (1 - (from - min) / (max - min))
    const a1 = Math.PI * (1 - (to - min) / (max - min))
    const r = 80, cx = 100, cy = 95
    const x0 = cx + r * Math.cos(a0), y0 = cy - r * Math.sin(a0)
    const x1 = cx + r * Math.cos(a1), y1 = cy - r * Math.sin(a1)
    return <path d={`M ${x0} ${y0} A ${r} ${r} 0 0 1 ${x1} ${y1}`} stroke={color} strokeWidth="10" fill="none" strokeLinecap="round" />
  }
  const na = Math.PI * (1 - angle / 180)
  const nx = 100 + 80 * Math.cos(na), ny = 95 - 80 * Math.sin(na)
  const cat = bmiCategory(value)
  return (
    <svg viewBox="0 0 200 110" className="w-full max-w-xs mx-auto" role="img" aria-label={`BMI ${fmtNum(value)}, ${cat.label}`}>
      {arc(13.5, 18.4, C.ink(0.35))}
      {arc(18.5, 24.9, C.success)}
      {arc(25.0, 39.9, C.accent)}
      <circle cx={nx} cy={ny} r="7" fill={C.ink()} stroke={`rgb(var(--c-surface))`} strokeWidth="3" />
      <text x="100" y="72" textAnchor="middle" fill={C.ink(0.6)} fontSize="10">BMI</text>
      <text x="100" y="98" textAnchor="middle" fill={C.ink()} fontSize="26" fontWeight="700">{fmtNum(value)}</text>
      <text x="100" y="109" textAnchor="middle" fill={C.ink(0.6)} fontSize="8">{cat.label}</text>
    </svg>
  )
}

// ---------- Verlauf ----------
function Verlauf({ logs, dir, onEdit }: { logs: WeightLog[]; dir: Dir; onEdit: (l: WeightLog) => void }) {
  const [mode, setMode] = useState<'Tage' | 'Monate' | 'Jahre'>('Tage')
  const [limit, setLimit] = useState(60)
  // logs kommen absteigend; Delta = Vergleich zum jeweils älteren Eintrag
  const withDelta = useMemo(() => logs.map((l, i) => ({
    ...l, delta: i < logs.length - 1 ? Number(l.weight) - Number(logs[i + 1].weight) : null
  })), [logs])

  const groups = useMemo(() => {
    if (mode === 'Tage') return null
    const key = (d: string) => mode === 'Monate'
      ? new Date(d).toLocaleDateString('de-DE', { month: 'long', year: 'numeric' })
      : String(new Date(d).getFullYear())
    const out: { label: string; items: typeof withDelta; delta: number | null }[] = []
    withDelta.forEach((l, i) => {
      const k = key(l.measured_at)
      if (!out.length || out[out.length - 1].label !== k) out.push({ label: k, items: [], delta: null })
      const g = out[out.length - 1]
      g.items.push(l)
      // Gruppen-Delta: neuester Eintrag der Gruppe minus letzter Eintrag der Vorperiode
      const older = withDelta[i + 1]
      g.delta = older ? Number(g.items[0].weight) - Number(older.weight) : null
    })
    return out
  }, [withDelta, mode])

  const Entry = ({ l }: { l: typeof withDelta[number] }) => (
    <button onClick={() => onEdit(l)} className="w-full min-h-[48px] flex items-center justify-between gap-3 text-left">
      <span className="text-sm text-white/70">{fmtTime(l.measured_at)}</span>
      <span className="flex items-center gap-3">
        <span className="font-bold tabular-nums">{fmtKg(Number(l.weight))}</span>
        <DeltaChip d={l.delta} dir={dir} />
      </span>
    </button>
  )

  return (
    <div className="space-y-3">
      <TopTabs items={['Tage', 'Monate', 'Jahre'] as const} value={mode} onChange={setMode} />
      {mode === 'Tage' ? (
        <>
          <div className="card !py-1 divide-y divide-white/[0.06]">
            {withDelta.slice(0, limit).map(l => <Entry key={l.id} l={l} />)}
          </div>
          {withDelta.length > limit && <button className="btn-ghost w-full text-sm" onClick={() => setLimit(n => n + 120)}>Ältere Einträge anzeigen</button>}
        </>
      ) : (
        groups!.map(g => {
          const avg = g.items.reduce((a, l) => a + Number(l.weight), 0) / g.items.length
          return (
            <div key={g.label} className="card !py-3 flex items-center justify-between gap-3">
              <div>
                <p className="font-bold">{g.label}</p>
                <p className="text-xs text-white/60">{g.items.length} Einträge · Ø {fmtKg(avg)}</p>
              </div>
              <DeltaChip d={g.delta} dir={dir} />
            </div>
          )
        })
      )}
    </div>
  )
}

function DeltaChip({ d, dir }: { d: number | null; dir: Dir }) {
  if (d == null) return <span className="chip bg-white/10 text-white/60">–</span>
  const t = tone(d, dir)
  return (
    <span className={cls('chip tabular-nums', t === 'good' ? 'bg-success/15 text-success' : t === 'bad' ? 'bg-danger/15 text-danger' : 'bg-white/10 text-white/70')}>
      {signed(d)} kg
    </span>
  )
}

// ---------- Eintrag bearbeiten ----------
function EntryModal({ log, onClose, onSave, onDelete }: {
  log: WeightLog; onClose: () => void; onSave: (w: number, at: string) => Promise<void>; onDelete: () => Promise<void>
}) {
  const [val, setVal] = useState(numInput(Number(log.weight)))
  const toLocal = (iso: string) => {
    const d = new Date(iso)
    d.setMinutes(d.getMinutes() - d.getTimezoneOffset())
    return d.toISOString().slice(0, 16)
  }
  const [at, setAt] = useState(toLocal(log.measured_at))
  const w = parseNum(val)
  const valid = w != null && w >= 20 && w <= 400 && !!at
  return (
    <Modal open onClose={onClose} title="Eintrag bearbeiten">
      <div className="space-y-3">
        <div>
          <label className="label" htmlFor="w-val">Gewicht (kg)</label>
          <input id="w-val" className="input text-center num text-2xl" type="text" inputMode="decimal" value={val} onChange={e => setVal(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="w-at">Zeitpunkt</label>
          <input id="w-at" className="input" type="datetime-local" value={at} onChange={e => setAt(e.target.value)} />
        </div>
        <div className="flex gap-2">
          <AsyncButton className="btn-ghost !text-danger" aria-label="Eintrag löschen" onClick={onDelete}><Icon name="trash" size={18} /></AsyncButton>
          <AsyncButton className="btn-primary flex-1" disabled={!valid} onClick={() => onSave(w!, new Date(at).toISOString())} busyLabel="Speichern…">Speichern</AsyncButton>
        </div>
      </div>
    </Modal>
  )
}

// ---------- Körpermaße ----------
const METRICS = [
  { name: 'Taille', unit: 'cm' }, { name: 'Brust', unit: 'cm' }, { name: 'Hüfte', unit: 'cm' },
  { name: 'Oberarm', unit: 'cm' }, { name: 'Oberschenkel', unit: 'cm' }, { name: 'Körperfett', unit: '%' }
]
function Measurements({ uid }: { uid: string }) {
  const qc = useQueryClient()
  const { data: rows, isLoading } = useQuery({ queryKey: ['measurements', uid], queryFn: () => getMeasurements(uid) })
  const [metric, setMetric] = useState(METRICS[0].name)
  const [value, setValue] = useState('')
  const [history, setHistory] = useState<string | null>(null)
  const refresh = () => qc.invalidateQueries({ queryKey: ['measurements'] })
  const all = rows ?? []
  const byMetric = useMemo(() => {
    const m = new Map<string, BodyMeasurement[]>()
    all.forEach(r => { if (!m.has(r.metric)) m.set(r.metric, []); m.get(r.metric)!.push(r) })
    return [...m.entries()]
  }, [all])
  const v = parseNum(value)
  const unit = METRICS.find(x => x.name === metric)?.unit ?? 'cm'

  async function add() {
    if (v == null || v <= 0) return
    await addMeasurement({ user_id: uid, metric, value: v, unit, measured_at: new Date().toISOString() })
    setValue(''); refresh()
    toast(`${metric} ${fmtNum(v)} ${unit} eingetragen`)
  }

  return (
    <div className="space-y-4">
      <div className="card space-y-3">
        <p className="font-bold text-sm">Maß eintragen</p>
        <p className="text-sm text-white/75 flex gap-2 rounded-xl bg-accent/[0.12] border border-accent/30 p-2.5" data-testid="mass-hinweis">
          <Icon name="info" size={18} className="text-accent shrink-0 mt-0.5" />
          <span><b>Immer maximal angespannt messen</b> – an derselben Stelle und möglichst zur selben Tageszeit. Nur so sind die Werte vergleichbar.</span>
        </p>
        <div className="flex flex-wrap gap-1.5">
          {METRICS.map(m => (
            <button key={m.name} onClick={() => setMetric(m.name)} aria-pressed={metric === m.name}
              className={cls('min-h-[40px] px-3 rounded-full text-sm font-medium transition', metric === m.name ? 'bg-primary/20 text-primary ring-1 ring-primary' : 'bg-white/10 text-white/80')}>
              {m.name}
            </button>
          ))}
        </div>
        <div className="flex gap-2">
          <label className="sr-only" htmlFor="m-val">{metric} in {unit}</label>
          <input id="m-val" className="input text-center num text-xl" type="text" inputMode="decimal" placeholder={unit} value={value} onChange={e => setValue(e.target.value)} />
          <AsyncButton className="btn-primary shrink-0" disabled={v == null || v <= 0} onClick={add} busyLabel="…">Eintragen</AsyncButton>
        </div>
      </div>

      {isLoading ? <PageSkeleton rows={2} /> : !byMetric.length ? (
        <EmptyState icon="ruler" title="Noch keine Maße" hint="Taille und Körperfett zeigen Fortschritt, den die Waage nicht zeigt – einmal im Monat reicht." />
      ) : (
        <div className="card !py-1 divide-y divide-white/[0.06]">
          {byMetric.map(([name, list]) => {
            const d = list.length > 1 ? Number(list[0].value) - Number(list[1].value) : null
            return (
              <button key={name} onClick={() => setHistory(name)} className="w-full min-h-[52px] flex items-center justify-between gap-3 text-left">
                <span>
                  <span className="block font-semibold text-sm">{name}</span>
                  <span className="block text-[11px] text-white/60">{fmtDate(list[0].measured_at)} · {list.length} Einträge</span>
                </span>
                <span className="flex items-center gap-2">
                  <span className="num">{fmtNum(Number(list[0].value))} {list[0].unit}</span>
                  {d != null && <span className="chip bg-white/10 text-white/70 tabular-nums">{signed(d)}</span>}
                </span>
              </button>
            )
          })}
        </div>
      )}

      {history && (
        <Modal open onClose={() => setHistory(null)} title={history}>
          <div className="divide-y divide-white/[0.06]">
            {(byMetric.find(([n]) => n === history)?.[1] ?? []).map(r => (
              <div key={r.id} className="flex items-center justify-between gap-3 min-h-[48px]">
                <span className="text-sm text-white/70">{fmtDate(r.measured_at)}</span>
                <span className="flex items-center gap-1">
                  <span className="font-bold tabular-nums">{fmtNum(Number(r.value))} {r.unit}</span>
                  <IconButton icon="trash" label="Eintrag löschen" onClick={async () => {
                    if (!await confirmDialog({ title: 'Maß löschen?', confirm: 'Löschen', danger: true })) return
                    await deleteMeasurement(r.id); refresh()
                    if ((byMetric.find(([n]) => n === history)?.[1].length ?? 0) <= 1) setHistory(null)
                  }} />
                </span>
              </div>
            ))}
          </div>
        </Modal>
      )}
    </div>
  )
}
