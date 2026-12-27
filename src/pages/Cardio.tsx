import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ResponsiveContainer, LineChart, Line, BarChart, Bar, XAxis, YAxis, Tooltip, CartesianGrid
} from 'recharts'
import { useAuth } from '../lib/auth'
import { getCardioSessions } from '../lib/db'
import { CardioSession, CardioMetricKey, CARDIO_METRICS } from '../lib/types'
import { primaryMetric, machineTrend, weeklyCardio } from '../lib/cardio'
import { loadLive, elapsedSec, LiveSession } from '../lib/liveSession'
import { PageSkeleton, EmptyState, Modal } from '../components/ui'
import { Icon, machineIcon } from '../components/icons'
import CardioForm, { CardioEntryRow } from '../components/CardioForm'
import { fmtDate, fmtDuration, fmtInt, cls } from '../lib/utils'
import { C, chart, motionOn } from '../lib/theme'
import { Num } from '../components/motion'

// Ausdauer: Training starten/fortsetzen, Wochenbilanz, Progression pro Gerät
// und die letzten Einheiten – Erfassung live, von Hand oder per Display-Foto.
export default function Cardio() {
  const { profile } = useAuth()
  const qc = useQueryClient()
  const nav = useNavigate()
  const [form, setForm] = useState<{ open: boolean; edit: CardioSession | null }>({ open: false, edit: null })
  const [machinePick, setMachinePick] = useState<string | null>(null)

  // Läuft gerade ein Live-Training? (übersteht Reload – liegt im localStorage)
  const [live, setLive] = useState<LiveSession | null>(() => loadLive())
  useEffect(() => {
    const check = () => setLive(loadLive())
    window.addEventListener('focus', check)
    document.addEventListener('visibilitychange', check)
    return () => {
      window.removeEventListener('focus', check)
      document.removeEventListener('visibilitychange', check)
    }
  }, [])

  const { data: sessions, isLoading } = useQuery({
    queryKey: ['cardio', profile?.id],
    enabled: !!profile,
    queryFn: () => getCardioSessions(profile!.id)
  })
  const all = useMemo(() => sessions ?? [], [sessions])

  const byMachine = useMemo(() => {
    const m: Record<string, CardioSession[]> = {}
    all.forEach(s => { (m[s.machine] ??= []).push(s) })
    Object.values(m).forEach(list => list.sort((a, b) => b.performed_at.localeCompare(a.performed_at)))
    return m
  }, [all])

  const weeks = useMemo(() => weeklyCardio(all, 8), [all])
  const thisWeek = weeks[weeks.length - 1]
  const lastWeek = weeks[weeks.length - 2]

  const refresh = () => {
    ;['cardio', 'history', 'today'].forEach(k => qc.invalidateQueries({ queryKey: [k] }))
    setForm({ open: false, edit: null })
  }

  if (isLoading) return <PageSkeleton rows={4} />

  return (
    <div className="space-y-4 py-2">
      <div className="flex items-center justify-between pt-2 gap-3">
        <h1 className="text-2xl font-bold font-display">Ausdauer</h1>
        <button className="btn-ghost btn-sm" onClick={() => setForm({ open: true, edit: null })}><Icon name="plus" size={16} /> Nachtragen</button>
      </div>

      {/* Starten / Fortsetzen */}
      <button onClick={() => nav('/ausdauer/live')}
        className={cls('w-full min-h-[60px] rounded-2xl px-4 flex items-center gap-3 text-left active:scale-[0.99] transition',
          live ? 'bg-accent text-on-accent' : 'bg-primary text-on-primary')}>
        <Icon name={live ? machineIcon(live.machine) : 'play'} size={22} />
        <span className="flex-1 min-w-0">
          <span className="block font-bold leading-tight">{live ? 'Laufendes Training fortsetzen' : 'Training starten'}</span>
          <span className="block text-xs opacity-80 truncate">
            {live ? `${live.machine || 'Training'} · ${fmtDuration(elapsedSec(live))}${live.phase === 'paused' ? ' · pausiert' : ''}` : 'Mit Stoppuhr, optional mit Puls-Sensor'}
          </span>
        </span>
        <Icon name="right" size={18} />
      </button>

      {!all.length ? (
        !live && <EmptyState icon="run" title="Noch keine Ausdauer-Einheiten"
          hint="Starte dein erstes Training oder trage eine vergangene Einheit oben über „Nachtragen“ ein." />
      ) : (
        <>
          {/* Wochenbilanz mit Vergleich zur Vorwoche */}
          <div className="card">
            <div className="flex items-baseline justify-between mb-3">
              <p className="font-bold text-sm">Diese Woche</p>
              {lastWeek && <p className="text-[11px] text-white/60">Vorwoche {lastWeek.minutes} min · {lastWeek.count}×</p>}
            </div>
            <div className="grid grid-cols-3 gap-2 text-center">
              <WeekStat value={`${thisWeek?.minutes ?? 0}`} unit="Minuten" delta={delta(thisWeek?.minutes, lastWeek?.minutes)} />
              <WeekStat value={`${thisWeek?.count ?? 0}`} unit="Einheiten" delta={delta(thisWeek?.count, lastWeek?.count)} />
              <WeekStat value={fmtInt(thisWeek?.kcal ?? 0)} unit="kcal" delta={delta(thisWeek?.kcal, lastWeek?.kcal)} />
            </div>
          </div>

          {weeks.some(w => w.minutes > 0) && (
            <div className="card">
              <p className="font-bold mb-3 text-sm">Minuten pro Woche</p>
              <ResponsiveContainer width="100%" height={140}>
                <BarChart data={weeks.map(w => ({ ...w, label: fmtDate(w.week).slice(0, 5) }))}>
                  <CartesianGrid strokeDasharray="3 3" stroke={chart.grid} vertical={false} />
                  <XAxis dataKey="label" tick={chart.tick} tickLine={false} axisLine={false} />
                  <YAxis allowDecimals={false} tick={chart.tick} width={30} tickLine={false} axisLine={false} />
                  <Tooltip contentStyle={chart.tooltip} cursor={chart.cursor} />
                  <Bar isAnimationActive={motionOn()} animationDuration={950} animationEasing="ease-out" dataKey="minutes" name="Minuten" fill={C.primary} radius={[5, 5, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}

          {/* Geräte mit Progression */}
          <p className="eyebrow px-1 pt-1">Deine Geräte</p>
          <div className="space-y-2">
            {Object.entries(byMachine).map(([machine, list]) => {
              const pm = primaryMetric(machine, list)
              const last = list[0]
              const trend = machineTrend(machine, list)
              return (
                <button key={machine} onClick={() => setMachinePick(machine)}
                  className="card w-full text-left flex items-center gap-3 active:scale-[0.99] transition">
                  <span className="w-10 h-10 rounded-xl bg-white/[0.06] grid place-items-center text-primary shrink-0"><Icon name={machineIcon(machine)} /></span>
                  <div className="flex-1 min-w-0">
                    <p className="font-bold truncate">{machine}</p>
                    <p className="text-xs text-white/60 mt-0.5 truncate">
                      {list.length}× · zuletzt {fmtDate(last.performed_at).slice(0, 6)} · {fmtDuration(last.duration_seconds)}
                      {pm && last[pm] != null && <> · {Number(last[pm]).toLocaleString('de-DE')} {CARDIO_METRICS[pm].unit || CARDIO_METRICS[pm].label}</>}
                    </p>
                  </div>
                  {trend && (
                    <span className={cls('text-xs font-bold shrink-0 flex items-center gap-1', trend.up ? 'text-success' : 'text-danger')}>
                      <Icon name={trend.up ? 'trendUp' : 'trendDown'} size={14} /> {trend.pct.toFixed(0)} %
                    </span>
                  )}
                  <Icon name="right" size={18} className="text-white/60" />
                </button>
              )
            })}
          </div>

          <p className="eyebrow px-1 pt-1">Letzte Einheiten</p>
          <div className="space-y-2">
            {all.slice(0, 10).map(s => (
              <CardioEntryRow key={s.id} s={s} onClick={() => setForm({ open: true, edit: s })} />
            ))}
          </div>
        </>
      )}

      {form.open && profile && (
        <CardioForm uid={profile.id} existing={form.edit}
          knownMachines={Object.keys(byMachine)}
          onClose={() => setForm({ open: false, edit: null })} onSaved={refresh} />
      )}

      {machinePick && byMachine[machinePick] && (
        <MachineDetail machine={machinePick} sessions={byMachine[machinePick]}
          onClose={() => setMachinePick(null)}
          onEdit={s => { setMachinePick(null); setForm({ open: true, edit: s }) }}
          onLive={() => nav(`/ausdauer/live?machine=${encodeURIComponent(machinePick)}`)} />
      )}
    </div>
  )
}

function delta(cur?: number, prev?: number): number | null {
  if (cur == null || prev == null || prev === 0) return null
  return Math.round(((cur - prev) / prev) * 100)
}

function WeekStat({ value, unit, delta }: { value: string; unit: string; delta: number | null }) {
  return (
    <div className="bg-white/[0.05] rounded-xl py-3 px-1">
      <p className="num text-xl leading-none"><Num>{value}</Num></p>
      <p className="text-[11px] text-white/60 mt-1">{unit}</p>
      {delta != null && (
        <p className={cls('text-[11px] font-bold mt-0.5', delta >= 0 ? 'text-success' : 'text-danger')}>
          {delta >= 0 ? '+' : '−'}{Math.abs(delta)} %
        </p>
      )}
    </div>
  )
}

// Progression eines Geräts: Metrik wählbar, Verlauf als Linie + alle Einheiten
function MachineDetail({ machine, sessions, onClose, onEdit, onLive }: {
  machine: string
  sessions: CardioSession[]
  onClose: () => void
  onEdit: (s: CardioSession) => void
  onLive: () => void
}) {
  const metricOptions: { key: CardioMetricKey | 'duration'; label: string }[] = [
    { key: 'duration', label: 'Dauer (min)' },
    ...(Object.keys(CARDIO_METRICS) as CardioMetricKey[])
      .filter(k => sessions.some(s => s[k] != null))
      .map(k => ({ key: k as CardioMetricKey | 'duration', label: `${CARDIO_METRICS[k].label}${CARDIO_METRICS[k].unit ? ` (${CARDIO_METRICS[k].unit})` : ''}` }))
  ]
  const pm = primaryMetric(machine, sessions)
  const [metric, setMetric] = useState<CardioMetricKey | 'duration'>(pm ?? 'duration')

  const data = [...sessions]
    .sort((a, b) => a.performed_at.localeCompare(b.performed_at))
    .map(s => ({
      date: fmtDate(s.performed_at).slice(0, 5),
      value: metric === 'duration' ? Math.round(s.duration_seconds / 60 * 10) / 10 : s[metric] != null ? Number(s[metric]) : null
    }))
    .filter(p => p.value != null)

  return (
    <Modal open onClose={onClose} title={machine}>
      <div className="space-y-4">
        <button className="btn-primary w-full" onClick={onLive}><Icon name="play" size={18} /> Training an diesem Gerät starten</button>
        <div>
          <label className="label" htmlFor="metric">Messwert</label>
          <select id="metric" className="input" value={metric} onChange={e => setMetric(e.target.value as CardioMetricKey | 'duration')}>
            {metricOptions.map(o => <option key={o.key} value={o.key}>{o.label}</option>)}
          </select>
        </div>
        {data.length > 1 ? (
          <ResponsiveContainer width="100%" height={190}>
            <LineChart data={data}>
              <CartesianGrid strokeDasharray="3 3" stroke={chart.grid} vertical={false} />
              <XAxis dataKey="date" tick={chart.tick} tickLine={false} axisLine={false} minTickGap={20} />
              <YAxis tick={chart.tick} width={40} domain={['auto', 'auto']} tickLine={false} axisLine={false} />
              <Tooltip contentStyle={chart.tooltip} />
              <Line isAnimationActive={motionOn()} animationDuration={950} animationEasing="ease-out" type="monotone" dataKey="value" stroke={C.primary} strokeWidth={2.5} dot={{ r: 3, fill: C.primary, strokeWidth: 0 }} name={metricOptions.find(o => o.key === metric)?.label} />
            </LineChart>
          </ResponsiveContainer>
        ) : (
          <p className="text-sm text-white/60 text-center py-4">Ab der zweiten Einheit siehst du hier deinen Verlauf.</p>
        )}
        <div className="space-y-1.5">
          {sessions.map(s => (
            <button key={s.id} onClick={() => onEdit(s)}
              className="w-full min-h-[44px] flex items-center justify-between gap-3 text-sm text-left bg-white/[0.05] rounded-xl px-3 active:scale-[0.99]">
              <span className="text-white/80">{fmtDate(s.performed_at)}</span>
              <span className="text-white/60 text-xs flex items-center gap-2">
                {fmtDuration(s.duration_seconds)}
                {metric !== 'duration' && s[metric] != null && <> · {Number(s[metric]).toLocaleString('de-DE')} {CARDIO_METRICS[metric].unit}</>}
                <Icon name="pencil" size={14} />
              </span>
            </button>
          ))}
        </div>
      </div>
    </Modal>
  )
}
