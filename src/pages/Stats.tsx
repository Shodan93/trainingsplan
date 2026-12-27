import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, LineChart, Line, CartesianGrid } from 'recharts'
import { useAuth } from '../lib/auth'
import { getSessions, setLogsForSessions, updateSetLogById, deleteSetLog, recomputeSessionVolume } from '../lib/db'
import { SetLog, WorkoutSession, MUSCLE_LABELS, MUSCLE_HEX } from '../lib/types'
import { PageSkeleton, EmptyState, Stat, Modal, TopTabs, IconButton, AsyncButton, toast } from '../components/ui'
import { Icon } from '../components/icons'
import { fmtDate, fmtDuration, fmtInt, fmtNum, isoWeekStart, MOODS, parseNum, numInput, cls } from '../lib/utils'
import { groupExercises, plausibleDuration, e1rm } from '../lib/session'
import { C, chart, niceAxis, motionOn } from '../lib/theme'

const PERIODS = [{ label: '4 Wochen', days: 28 }, { label: '3 Monate', days: 92 }, { label: 'Alles', days: null as number | null }]
const PERIOD_LABELS = PERIODS.map(p => p.label)

export default function Stats() {
  const { profile } = useAuth()
  const qc = useQueryClient()
  const [period, setPeriod] = useState(PERIOD_LABELS[1])
  const [exPick, setExPick] = useState<string>('')
  const [prEdit, setPrEdit] = useState<string | null>(null)

  const { data, isLoading } = useQuery({
    queryKey: ['stats', profile?.id],
    enabled: !!profile,
    queryFn: async () => {
      const ss = await getSessions(profile!.id, 400)
      const lg = await setLogsForSessions(ss.map(s => s.id))
      return { sessions: ss, logs: lg }
    }
  })
  const allSessions = data?.sessions ?? []
  const allLogs: SetLog[] = data?.logs ?? []

  // Zeitraum-Filter (Bestleistungen gelten immer für „Alles")
  const days = PERIODS.find(p => p.label === period)?.days ?? null
  const sessions = useMemo(() => {
    if (days == null) return allSessions
    const since = Date.now() - days * 86400000
    return allSessions.filter(s => new Date(s.completed_at ?? s.started_at).getTime() >= since)
  }, [allSessions, days])
  const logs = useMemo(() => {
    const ids = new Set(sessions.map(s => s.id))
    return allLogs.filter(l => ids.has(l.session_id))
  }, [allLogs, sessions])

  const sessionTime = useMemo(() => {
    const m = new Map(allSessions.map(s => [s.id, s.completed_at ?? s.started_at]))
    return (id: string) => m.get(id) ?? ''
  }, [allSessions])
  // Übungen über Umbenennungen und Trainingstage hinweg zusammengeführt
  const groups = useMemo(() => groupExercises(allLogs, sessionTime), [allLogs, sessionTime])

  const weekly = useMemo(() => {
    const map: Record<string, { volume: number; count: number }> = {}
    sessions.forEach(s => {
      const wk = isoWeekStart(new Date(s.completed_at ?? s.started_at))
      map[wk] ??= { volume: 0, count: 0 }
      map[wk].volume += Number(s.total_volume) || 0
      map[wk].count += 1
    })
    return Object.entries(map).sort(([a], [b]) => a.localeCompare(b)).slice(-13)
      .map(([wk, v]) => ({ week: fmtDate(wk).slice(0, 5), Volumen: Math.round(v.volume), Trainings: v.count }))
  }, [sessions])

  const prs = useMemo(() => groups.map(g => {
    const valid = g.logs.filter(l => l.weight != null && l.completed && l.reps != null && l.reps >= 1 && Number(l.weight) > 0)
    if (!valid.length) return null
    const top = valid.reduce((a, b) => Number(b.weight) > Number(a.weight) || (Number(b.weight) === Number(a.weight) && (b.reps ?? 0) > (a.reps ?? 0)) ? b : a)
    return { name: g.name, weight: Number(top.weight), reps: top.reps as number, est: e1rm(Number(top.weight), top.reps as number), when: sessionTime(top.session_id) }
  }).filter(Boolean).sort((a, b) => b!.weight - a!.weight) as { name: string; weight: number; reps: number; est: number; when: string }[], [groups, sessionTime])

  const muscle = useMemo(() => {
    const map: Record<string, number> = {}
    logs.forEach(l => { const g = l.muscle_group ?? 'other'; map[g] = (map[g] ?? 0) + 1 })
    const rows = Object.entries(map).map(([g, v]) => ({ name: MUSCLE_LABELS[g] ?? g, value: v, color: MUSCLE_HEX[g] ?? '#64748b' }))
      .sort((a, b) => b.value - a.value)
    const max = Math.max(1, ...rows.map(r => r.value))
    return rows.map(r => ({ ...r, pct: (r.value / max) * 100 }))
  }, [logs])

  const exerciseNames = useMemo(() => groups.map(g => g.name), [groups])
  useEffect(() => { if ((!exPick || !exerciseNames.includes(exPick)) && exerciseNames.length) setExPick(prs[0]?.name ?? exerciseNames[0]) }, [exerciseNames, exPick, prs])

  // Kraftverlauf der gewählten Übung: Top-Gewicht je Training
  const progression = useMemo(() => {
    const g = groups.find(x => x.name === exPick)
    if (!g) return []
    const bySession: Record<string, { t: string; weight: number }> = {}
    g.logs.filter(l => l.weight != null).forEach(l => {
      const t = sessionTime(l.session_id)
      if (!t) return
      bySession[l.session_id] ??= { t, weight: 0 }
      bySession[l.session_id].weight = Math.max(bySession[l.session_id].weight, Number(l.weight))
    })
    return Object.values(bySession).sort((a, b) => a.t.localeCompare(b.t)).slice(-30)
      .map(p => ({ date: fmtDate(p.t).slice(0, 5), 'Top-Gewicht': p.weight }))
  }, [exPick, groups, sessionTime])

  const axis = useMemo(() => niceAxis(progression.map(p => p['Top-Gewicht'])), [progression])

  if (isLoading) return <PageSkeleton rows={5} />
  if (!allSessions.length) return (
    <div className="py-2">
      <h1 className="text-2xl font-bold font-display pt-2 mb-4">Statistik</h1>
      <EmptyState icon="chart" title="Noch keine Trainingsdaten" hint="Nach deinem ersten Training erscheinen hier die Auswertungen." />
    </div>
  )

  const totalVolume = sessions.reduce((a, s) => a + (Number(s.total_volume) || 0), 0)
  // Ø Dauer nur aus plausiblen Werten – vergessene Trainings (Stunden/Tage offen) verfälschen sonst alles
  const durs = sessions.map(s => s.duration_seconds).filter(plausibleDuration) as number[]
  const avgDur = durs.length ? durs.reduce((a, b) => a + b, 0) / durs.length : 0
  const weeksSpan = Math.max(1, (days ?? Math.max(7, (Date.now() - new Date(allSessions[allSessions.length - 1].completed_at ?? Date.now()).getTime()) / 86400000)) / 7)
  const rated = sessions.filter(s => s.mood)

  return (
    <div className="space-y-4 py-2">
      <h1 className="text-2xl font-bold font-display pt-2">Statistik</h1>
      <TopTabs items={PERIOD_LABELS} value={period} onChange={setPeriod} />

      <div className="grid grid-cols-2 gap-3">
        <Stat icon="dumbbell" value={sessions.length} label="Trainings" />
        <Stat icon="calendar" value={fmtNum(sessions.length / weeksSpan)} label="pro Woche" />
        <Stat icon="timer" value={avgDur ? fmtDuration(Math.round(avgDur)) : '–'} label="Ø Dauer" />
        <Stat icon="chart" value={`${fmtNum(totalVolume / 1000)} t`} label="bewegtes Gewicht" />
      </div>

      {sessions.length === 0 && <p className="text-sm text-white/60 px-1">Keine Trainings in diesem Zeitraum.</p>}

      {weekly.length > 0 && (
        <Card title="Volumen pro Woche" sub="Kilogramm">
          <ResponsiveContainer width="100%" height={180}>
            <BarChart data={weekly}>
              <CartesianGrid strokeDasharray="3 3" stroke={chart.grid} vertical={false} />
              <XAxis dataKey="week" tick={chart.tick} tickLine={false} axisLine={false} minTickGap={12} />
              <YAxis tick={chart.tick} width={40} tickLine={false} axisLine={false} tickFormatter={(v: number) => v >= 1000 ? `${Math.round(v / 1000)}k` : String(v)} />
              <Tooltip contentStyle={chart.tooltip} cursor={chart.cursor} formatter={(v: number) => `${fmtInt(v)} kg`} />
              <Bar isAnimationActive={motionOn()} animationDuration={950} animationEasing="ease-out" dataKey="Volumen" fill={C.primary} radius={[5, 5, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </Card>
      )}

      {weekly.length > 0 && (
        <Card title="Trainings pro Woche">
          <ResponsiveContainer width="100%" height={130}>
            <BarChart data={weekly}>
              <CartesianGrid strokeDasharray="3 3" stroke={chart.grid} vertical={false} />
              <XAxis dataKey="week" tick={chart.tick} tickLine={false} axisLine={false} minTickGap={12} />
              <YAxis allowDecimals={false} tick={chart.tick} width={24} tickLine={false} axisLine={false} />
              <Tooltip contentStyle={chart.tooltip} cursor={chart.cursor} />
              <Bar isAnimationActive={motionOn()} animationDuration={950} animationEasing="ease-out" dataKey="Trainings" fill={C.ink(0.45)} radius={[5, 5, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </Card>
      )}

      {exerciseNames.length > 0 && (
        <Card title="Kraftverlauf pro Übung" sub="Top-Gewicht je Training">
          <label className="sr-only" htmlFor="ex-pick">Übung wählen</label>
          <select id="ex-pick" className="input mb-3" value={exPick} onChange={e => setExPick(e.target.value)}>
            {exerciseNames.map(n => <option key={n} value={n}>{n}</option>)}
          </select>
          {progression.length > 1 ? (
            <ResponsiveContainer width="100%" height={190}>
              <LineChart data={progression}>
                <CartesianGrid strokeDasharray="3 3" stroke={chart.grid} vertical={false} />
                <XAxis dataKey="date" tick={chart.tick} tickLine={false} axisLine={false} minTickGap={24} />
                <YAxis tick={chart.tick} width={36} tickLine={false} axisLine={false} domain={axis.domain} ticks={axis.ticks} />
                <Tooltip contentStyle={chart.tooltip} formatter={(v: number) => `${fmtNum(v, v % 1 ? 1 : 0)} kg`} />
                <Line isAnimationActive={motionOn()} animationDuration={950} animationEasing="ease-out" type="monotone" dataKey="Top-Gewicht" stroke={C.primary} strokeWidth={2.5} dot={{ r: 3, fill: C.primary, strokeWidth: 0 }} />
              </LineChart>
            </ResponsiveContainer>
          ) : (
            <p className="text-sm text-white/60 text-center py-6">Ab dem zweiten Training mit dieser Übung siehst du hier den Verlauf.</p>
          )}
        </Card>
      )}

      {muscle.length > 0 && (
        <Card title="Sätze nach Muskelgruppe">
          <div className="space-y-2">
            {muscle.map(m => (
              <div key={m.name} className="grid grid-cols-[5.5rem_1fr_2.5rem] items-center gap-2 text-sm">
                <span className="flex items-center gap-2 min-w-0"><span className="w-2 h-2 rounded-full shrink-0" style={{ background: m.color }} /><span className="truncate">{m.name}</span></span>
                <span className="h-2 rounded-full bg-white/10 overflow-hidden"><span className="block h-full rounded-full animate-fill" style={{ width: `${m.pct}%`, background: C.ink(0.55) }} /></span>
                <span className="text-right tabular-nums text-white/70">{m.value}</span>
              </div>
            ))}
          </div>
        </Card>
      )}

      {prs.length > 0 && (
        <Card title="Bestleistungen" sub="schwerster Satz je Übung · gesamter Zeitraum">
          <div className="divide-y divide-white/[0.06]">
            {prs.map(p => (
              <button key={p.name} onClick={() => setPrEdit(p.name)}
                className="w-full min-h-[48px] flex items-center justify-between gap-3 text-sm text-left active:scale-[0.99] transition">
                <span className="min-w-0">
                  <span className="block truncate font-medium">{p.name}</span>
                  <span className="block text-[11px] text-white/60">{fmtDate(p.when)} · 1RM geschätzt {Math.round(p.est)} kg</span>
                </span>
                <span className="num text-base shrink-0">{fmtNum(p.weight, p.weight % 1 ? 1 : 0)} kg × {p.reps}</span>
              </button>
            ))}
          </div>
          <p className="text-[11px] text-white/60 mt-2">Antippen, um Tippfehler in den Top-Sätzen zu korrigieren.</p>
        </Card>
      )}

      {rated.length > 0 && (
        <Card title="Bewertung der Trainings">
          <div className="flex justify-between gap-1">
            {MOODS.map(m => (
              <div key={m.v} className="flex-1 flex flex-col items-center gap-1 bg-white/[0.05] rounded-xl py-2.5">
                <span className="text-2xl leading-none">{m.e}</span>
                <span className="num text-base leading-none">{rated.filter(s => s.mood === m.v).length}</span>
              </div>
            ))}
          </div>
        </Card>
      )}

      {prEdit && (
        <PrEditor name={prEdit} logs={groups.find(g => g.name === prEdit)?.logs ?? []} sessions={allSessions}
          onClose={() => setPrEdit(null)}
          onChanged={() => { setPrEdit(null); ['stats', 'history', 'today'].forEach(k => qc.invalidateQueries({ queryKey: [k] })) }} />
      )}
    </div>
  )
}

function Card({ title, sub, children }: { title: string; sub?: string; children: React.ReactNode }) {
  return (
    <div className="card">
      <div className="flex items-baseline justify-between gap-3 mb-3">
        <p className="font-bold text-sm">{title}</p>
        {sub && <p className="text-[11px] text-white/60 text-right">{sub}</p>}
      </div>
      {children}
    </div>
  )
}

// Bestleistung korrigieren: Top-Sätze der Übung editieren/löschen –
// PR & Statistiken berechnen sich danach automatisch aus den Trainingsdaten neu
function PrEditor({ name, logs, sessions, onClose, onChanged }: {
  name: string; logs: SetLog[]; sessions: WorkoutSession[]
  onClose: () => void; onChanged: () => void
}) {
  const sessionDate = useMemo(() => {
    const m: Record<string, string> = {}
    sessions.forEach(s => { m[s.id] = s.completed_at ?? s.started_at })
    return m
  }, [sessions])

  const top = useMemo(() =>
    logs.filter(l => l.weight != null)
      .sort((a, b) => Number(b.weight) - Number(a.weight))
      .slice(0, 8),
  [logs])

  const [drafts, setDrafts] = useState<Record<string, { weight: string; reps: string }>>(() =>
    Object.fromEntries(top.map(l => [l.id, { weight: numInput(l.weight), reps: numInput(l.reps) }])))
  const [deleted, setDeleted] = useState<Set<string>>(new Set())

  async function save() {
    const touched = new Set<string>()
    for (const l of top) {
      if (deleted.has(l.id)) { await deleteSetLog(l.id); touched.add(l.session_id); continue }
      const d = drafts[l.id]
      const w = parseNum(d.weight), r = parseNum(d.reps)
      if (w !== Number(l.weight) || r !== (l.reps ?? null)) {
        await updateSetLogById(l.id, { weight: w, reps: r != null ? Math.round(r) : null })
        touched.add(l.session_id)
      }
    }
    for (const sid of touched) await recomputeSessionVolume(sid)
    if (touched.size) toast('Bestleistung korrigiert')
    onChanged()
  }

  return (
    <Modal open onClose={onClose} title={name}>
      <div className="space-y-3">
        <p className="text-xs text-white/60">Die schwersten Sätze dieser Übung. Korrigiere Tippfehler oder lösche fehlerhafte Sätze – Bestleistung und Statistik passen sich an.</p>
        <div className="grid grid-cols-[4.5rem_1fr_1fr_2.75rem] gap-2 text-[11px] text-white/60">
          <span>Datum</span><span className="text-center">Gewicht</span><span className="text-center">Wdh.</span><span />
        </div>
        <div className="space-y-1.5">
          {top.map(l => (
            <div key={l.id} className={cls('grid grid-cols-[4.5rem_1fr_1fr_2.75rem] gap-2 items-center', deleted.has(l.id) && 'opacity-40')}>
              <span className="text-[11px] text-white/60">{fmtDate(sessionDate[l.session_id] ?? '').slice(0, 6)}{String(sessionDate[l.session_id] ?? '').slice(2, 4)}</span>
              <input className="input text-center" type="text" inputMode="decimal" aria-label="Gewicht"
                value={drafts[l.id]?.weight ?? ''} disabled={deleted.has(l.id)}
                onChange={e => setDrafts(p => ({ ...p, [l.id]: { ...p[l.id], weight: e.target.value } }))} />
              <input className="input text-center" type="text" inputMode="numeric" aria-label="Wiederholungen"
                value={drafts[l.id]?.reps ?? ''} disabled={deleted.has(l.id)}
                onChange={e => setDrafts(p => ({ ...p, [l.id]: { ...p[l.id], reps: e.target.value } }))} />
              <IconButton icon={deleted.has(l.id) ? 'undo' : 'trash'} label={deleted.has(l.id) ? 'Satz behalten' : 'Satz löschen'}
                onClick={() => setDeleted(p => { const n = new Set(p); n.has(l.id) ? n.delete(l.id) : n.add(l.id); return n })} />
            </div>
          ))}
        </div>
        <AsyncButton className="btn-primary w-full" onClick={save} busyLabel="Speichern…">Speichern</AsyncButton>
      </div>
    </Modal>
  )
}
