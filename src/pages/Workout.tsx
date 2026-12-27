import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '../lib/auth'
import {
  getActivePlan, getDays, getDayExercises, startSession, getOpenSession, deleteSession, getSessions, getWeeklyTarget
} from '../lib/db'
import { PlanDay, PlanExercise, WorkoutSession, MUSCLE_LABELS } from '../lib/types'
import { PageSkeleton, EmptyState, Modal, Switch, AsyncButton, toastError } from '../components/ui'
import { Icon } from '../components/icons'
import { Num } from '../components/motion'
import { plausibleDuration } from '../lib/session'
import { cls, fmtDateTime, fmtDate, fmtDuration, fmtInt, isoWeekStart, localDateISO, todayISO } from '../lib/utils'

const WD = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa']
const WEEK = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So']

// „vor 3 Tagen" statt Datum – das Datum erst, wenn es länger her ist
function ago(iso: string) {
  const days = Math.round((new Date(todayISO() + 'T12:00:00').getTime() - new Date(localDateISO(new Date(iso)) + 'T12:00:00').getTime()) / 86400000)
  return days <= 0 ? 'heute' : days === 1 ? 'gestern' : days < 14 ? `vor ${days} Tagen` : `am ${fmtDate(iso)}`
}
const reps = (e: PlanExercise) => `${e.sets}×${e.rep_min === e.rep_max ? e.rep_min : `${e.rep_min}–${e.rep_max}`}`

export default function WorkoutPicker() {
  const { profile } = useAuth()
  const nav = useNavigate()
  const qc = useQueryClient()
  const [deload, setDeload] = useState(false)
  const [busy, setBusy] = useState(false)
  // Es läuft schon ein anderes Training → nachfragen statt still löschen
  const [conflict, setConflict] = useState<{ current: WorkoutSession; wanted: PlanDay } | null>(null)

  const { data, isLoading } = useQuery({
    queryKey: ['workout-picker', profile?.id],
    enabled: !!profile,
    queryFn: async () => {
      const [plan, open, sessions, week] = await Promise.all([
        getActivePlan(profile!.id), getOpenSession(profile!.id), getSessions(profile!.id, 40), getWeeklyTarget(profile!.id, isoWeekStart())
      ])
      let days: PlanDay[] = []
      let exercises: PlanExercise[] = []
      if (plan) {
        days = await getDays(plan.id)
        exercises = await getDayExercises(days.map(x => x.id))
      }
      return { plan, days, exercises, open, sessions, weekTarget: week?.target_workouts ?? null }
    }
  })
  const plan = data?.plan ?? null
  const days = useMemo(() => data?.days ?? [], [data])
  const open = data?.open ?? null

  // Pro Trainingstag: Übungen, Umfang, letzter Stand und ob er diese Woche schon erledigt ist
  const weekStart = isoWeekStart()
  const info = useMemo(() => {
    const sessions = data?.sessions ?? []
    return new Map(days.map(day => {
      const ex = (data?.exercises ?? []).filter(e => e.plan_day_id === day.id)
      const mine = sessions.filter(s => s.plan_day_id === day.id && s.completed_at)
      const last = mine[0] ?? null
      const lastDur = mine.find(s => plausibleDuration(s.duration_seconds))?.duration_seconds ?? null
      const sets = ex.reduce((a, e) => a + (e.sets || 0), 0)
      const groups = [...new Set(ex.map(e => MUSCLE_LABELS[e.muscle_group] ?? e.muscle_group).filter(Boolean))]
      return [day.id, {
        ex, sets, groups, last,
        minutes: lastDur ? Math.round(lastDur / 60) : Math.round(sets * 2.5 + 5),
        fromHistory: !!lastDur,
        doneThisWeek: mine.some(s => localDateISO(new Date(s.completed_at!)) >= weekStart)
      }] as const
    }))
  }, [data, days, weekStart])

  // Wochenleiste: geplante Tage, erledigte Tage, heute
  const strip = useMemo(() => {
    const doneDays = new Set((data?.sessions ?? []).filter(s => s.completed_at).map(s => localDateISO(new Date(s.completed_at!))))
    const mon = new Date(weekStart + 'T12:00:00')
    return WEEK.map((wd, i) => {
      const d = new Date(mon); d.setDate(mon.getDate() + i)
      const iso = localDateISO(d)
      return { wd, done: doneDays.has(iso), planned: days.some(x => x.weekday === wd), today: iso === todayISO() }
    })
  }, [data, days, weekStart])
  const doneCount = (data?.sessions ?? []).filter(s => s.completed_at && localDateISO(new Date(s.completed_at)) >= weekStart).length
  const weekTarget = data?.weekTarget ?? (days.length || 4)
  const refresh = () => ['workout-picker', 'open-session', 'today'].forEach(k => qc.invalidateQueries({ queryKey: [k] }))

  async function begin(day: PlanDay) {
    if (!profile || !plan) return
    const session = await startSession({
      user_id: profile.id, plan_id: plan.id, plan_day_id: day.id,
      day_title: `${day.weekday} · ${day.title}`, is_deload: deload
    })
    refresh()
    nav(`/workout/run/${session.id}`)
  }

  async function start(day: PlanDay) {
    if (!profile || !plan || busy) return
    setBusy(true)
    try {
      // Stand frisch prüfen (es gibt nur ein offenes Training pro Person)
      const current = await getOpenSession(profile.id)
      if (current && current.plan_day_id === day.id) { nav(`/workout/run/${current.id}`); return }
      if (current) { setConflict({ current, wanted: day }); return }
      await begin(day)
    } catch (e) {
      console.error(e); toastError(e)
    } finally { setBusy(false) }
  }

  if (isLoading) return <PageSkeleton rows={4} />
  const todayWd = WD[new Date().getDay()]
  // Vorschlag: der heutige Tag, sonst der nächste noch offene Tag dieser Woche
  const todayIdx = WEEK.indexOf(todayWd)
  const order = (d: PlanDay) => { const i = WEEK.indexOf(d.weekday); return i < 0 ? 99 : (i - todayIdx + 7) % 7 }
  const openDays = days.filter(d => !info.get(d.id)?.doneThisWeek)
  const featured = (openDays.length ? openDays : days).slice().sort((a, b) => order(a) - order(b))[0] ?? null
  const others = days.filter(d => d.id !== featured?.id)
  const f = featured ? info.get(featured.id)! : null

  return (
    <div className="space-y-4 py-2">
      <div className="pt-2 flex items-end justify-between gap-3">
        <h1 className="text-2xl font-bold font-display">Training</h1>
        {plan && <p className="text-sm text-white/60 pb-0.5"><b className={cls('num', doneCount >= weekTarget ? 'text-success' : 'text-white')}>{doneCount}/{weekTarget}</b> diese Woche</p>}
      </div>

      {!plan ? (
        <EmptyState icon="note" title="Noch kein Trainingsplan" hint="Lege zuerst einen Plan mit deinen Trainingstagen an.">
          <button className="btn-primary" onClick={() => nav('/plan')}>Plan anlegen</button>
        </EmptyState>
      ) : (
        <>
          {/* Wochenleiste */}
          <div className="grid grid-cols-7 gap-1.5" data-testid="wochenleiste" aria-label={`Diese Woche ${doneCount} von ${weekTarget} Trainings`}>
            {strip.map(d => (
              <div key={d.wd} className={cls('rounded-xl py-2 flex flex-col items-center gap-1.5', d.today ? 'bg-surface border border-primary/50' : 'bg-white/[0.04]')}>
                <span className={cls('text-[11px] font-semibold', d.today ? 'text-primary' : 'text-white/55')}>{d.wd}</span>
                <span className={cls('w-6 h-6 rounded-full grid place-items-center',
                  d.done ? 'bg-success text-bg' : d.planned ? 'border-2 border-primary/70' : 'bg-white/[0.07]')}>
                  {d.done ? <Icon name="check" size={14} strokeWidth={3.2} /> : d.planned ? <span className="w-1.5 h-1.5 rounded-full bg-primary" /> : null}
                </span>
              </div>
            ))}
          </div>

          {open && (
            <button onClick={() => nav(`/workout/run/${open.id}`)}
              className="w-full min-h-[60px] rounded-2xl bg-accent text-on-accent px-4 text-left flex items-center gap-3 active:scale-[0.99] transition">
              <Icon name="play" size={20} />
              <span className="flex-1 min-w-0">
                <span className="block font-bold leading-tight">Laufendes Training fortsetzen</span>
                <span className="block text-xs opacity-80 truncate">{open.day_title}</span>
              </span>
              <Icon name="right" size={18} />
            </button>
          )}

          {/* Das nächste Training groß: was kommt, wie lange, was war zuletzt */}
          {featured && f && (
            <div className="rounded-3xl border border-primary/40 bg-surface overflow-hidden" data-testid="training-vorschlag">
              <div className="p-5 pb-4 bg-gradient-to-br from-primary/[0.16] via-primary/[0.04] to-transparent">
                <p className="eyebrow !text-primary flex items-center gap-1.5">
                  <Icon name="bolt" size={14} />
                  {featured.weekday === todayWd ? 'Heute dran' : f.doneThisWeek ? 'Noch einmal' : 'Als Nächstes'} · {featured.weekday}
                </p>
                <h2 className="text-[26px] leading-tight font-bold font-display mt-1.5">{featured.title}</h2>
                <div className="flex flex-wrap gap-1.5 mt-2.5">
                  {featured.effort && <span className="chip bg-primary/20 text-primary">{featured.effort}</span>}
                  {f.groups.slice(0, 4).map(g => <span key={g} className="chip bg-white/10 text-white/75">{g}</span>)}
                </div>
                <div className="grid grid-cols-3 gap-2 mt-4">
                  {[
                    { v: String(f.ex.length), l: 'Übungen' },
                    { v: String(f.sets), l: 'Sätze' },
                    { v: `${f.fromHistory ? '' : '~'}${f.minutes}`, l: 'Minuten' }
                  ].map(x => (
                    <div key={x.l} className="rounded-2xl bg-bg/50 border border-white/[0.06] py-2.5 text-center">
                      <p className="num text-2xl leading-none"><Num>{x.v}</Num></p>
                      <p className="text-[11px] text-white/60 mt-1">{x.l}</p>
                    </div>
                  ))}
                </div>
              </div>
              <div className="px-5 pb-5">
                <ol className="divide-y divide-white/[0.06]">
                  {f.ex.slice(0, 4).map((e, i) => (
                    <li key={e.id} className="flex items-center gap-3 py-2.5">
                      <span className="w-6 h-6 rounded-full bg-white/[0.08] grid place-items-center text-[11px] font-bold text-white/70 shrink-0">{i + 1}</span>
                      <span className="flex-1 min-w-0 text-sm font-medium truncate">{e.name}</span>
                      <span className="text-xs text-white/60 tabular-nums shrink-0">{reps(e)}</span>
                    </li>
                  ))}
                </ol>
                {f.ex.length > 4 && <p className="text-xs text-white/60 pt-1.5">+ {f.ex.length - 4} weitere {f.ex.length - 4 === 1 ? 'Übung' : 'Übungen'}</p>}
                {!f.ex.length && <p className="text-sm text-white/60 py-2">Dieser Tag hat noch keine Übungen – ergänze sie im Reiter „Plan".</p>}
                {f.last && (
                  <p className="text-xs text-white/60 mt-3 flex items-center gap-1.5">
                    <Icon name="clock" size={14} className="shrink-0" />
                    <span className="truncate">Zuletzt {ago(f.last.completed_at!)}
                      {plausibleDuration(f.last.duration_seconds) ? ` · ${fmtDuration(f.last.duration_seconds)}` : ''}
                      {Number(f.last.total_volume) > 0 ? ` · ${fmtInt(Number(f.last.total_volume))} kg` : ''}</span>
                  </p>
                )}
                <button className="btn-primary w-full mt-4 !min-h-[54px] text-base" disabled={busy} onClick={() => start(featured)}>
                  <Icon name="play" size={18} /> {deload ? 'Deload-Training starten' : 'Training starten'}
                </button>
              </div>
            </div>
          )}

          {others.length > 0 && (
            <div>
              <p className="eyebrow mb-2 px-1">Anderen Tag trainieren</p>
              <div className="card !p-0 divide-y divide-white/[0.06] overflow-hidden">
                {others.map(day => {
                  const x = info.get(day.id)!
                  return (
                    <button key={day.id} disabled={busy} onClick={() => start(day)} aria-label={`${day.weekday} · ${day.title} starten`}
                      className="w-full text-left flex items-center gap-3 px-4 py-3 min-h-[68px] active:bg-white/[0.04] transition disabled:opacity-60">
                      <span className={cls('w-11 h-11 rounded-xl grid place-items-center font-bold text-sm shrink-0',
                        x.doneThisWeek ? 'bg-success/15 text-success' : 'bg-white/[0.07] text-white/80')}>
                        {x.doneThisWeek ? <Icon name="check" size={20} strokeWidth={2.6} /> : day.weekday}
                      </span>
                      <span className="flex-1 min-w-0">
                        <span className="block font-bold truncate">{day.title}</span>
                        <span className="block text-xs text-white/60 truncate">
                          {[x.doneThisWeek ? `${day.weekday} · diese Woche erledigt` : null, `${x.ex.length} Übungen`, `${x.fromHistory ? '' : '~'}${x.minutes} min`,
                            !x.doneThisWeek && x.last ? `zuletzt ${ago(x.last.completed_at!)}` : null].filter(Boolean).join(' · ')}
                        </span>
                      </span>
                      <span className="w-10 h-10 rounded-full bg-primary/15 text-primary grid place-items-center shrink-0"><Icon name="play" size={16} /></span>
                    </button>
                  )
                })}
              </div>
            </div>
          )}
          {!days.length && <p className="text-sm text-white/60 px-1">Dein Plan hat noch keine Trainingstage – ergänze sie im Reiter „Plan".</p>}

          <div className="card flex items-center justify-between gap-3 !py-3">
            <div className="flex items-center gap-3 min-w-0">
              <span className="w-10 h-10 rounded-xl bg-white/[0.07] grid place-items-center text-white/70 shrink-0"><Icon name="moon" size={18} /></span>
              <div className="min-w-0">
                <p className="font-semibold text-sm">Deload</p>
                <p className="text-xs text-white/60">Halbes Gewicht – bei Stagnation oder alle 6–10 Wochen</p>
              </div>
            </div>
            <Switch on={deload} onChange={setDeload} label="Deload-Training" />
          </div>
        </>
      )}

      {conflict && (
        <Modal open onClose={() => setConflict(null)} title="Es läuft noch ein Training">
          <div className="space-y-4">
            <p className="text-sm text-white/80">
              <b>{conflict.current.day_title}</b>, gestartet {fmtDateTime(conflict.current.started_at)}. Was soll damit passieren,
              bevor <b>{conflict.wanted.weekday} · {conflict.wanted.title}</b> beginnt?
            </p>
            <div className="space-y-2">
              <button className="btn-primary w-full" onClick={() => nav(`/workout/run/${conflict.current.id}`)}>Laufendes Training fortsetzen</button>
              <button className="btn-ghost w-full" onClick={() => nav(`/workout/run/${conflict.current.id}?abschluss=1`)}>Erst abschließen und speichern</button>
              <AsyncButton className="w-full min-h-[44px] text-sm font-semibold text-danger" busyLabel="Wird verworfen…" onClick={async () => {
                await deleteSession(conflict.current.id)
                const wanted = conflict.wanted
                setConflict(null)
                await begin(wanted)
              }}>Verwerfen und neues Training starten</AsyncButton>
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}
