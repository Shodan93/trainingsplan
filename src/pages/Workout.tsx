import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '../lib/auth'
import { getActivePlan, getDays, getDayExercises, startSession, getOpenSession, deleteSession } from '../lib/db'
import { PlanDay, PlanExercise, WorkoutSession } from '../lib/types'
import { PageSkeleton, EmptyState, Modal, Switch, AsyncButton, toastError } from '../components/ui'
import { Icon } from '../components/icons'
import { cls, fmtDateTime } from '../lib/utils'

const WD = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa']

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
      const [plan, open] = await Promise.all([getActivePlan(profile!.id), getOpenSession(profile!.id)])
      let days: PlanDay[] = []
      const counts: Record<string, number> = {}
      const mains: Record<string, string> = {}
      if (plan) {
        days = await getDays(plan.id)
        const ex = await getDayExercises(days.map(x => x.id))
        ex.forEach((e: PlanExercise) => {
          counts[e.plan_day_id] = (counts[e.plan_day_id] ?? 0) + 1
          if (!mains[e.plan_day_id]) mains[e.plan_day_id] = e.name
        })
      }
      return { plan, days, counts, mains, open }
    }
  })
  const plan = data?.plan ?? null
  const days = data?.days ?? []
  const counts = data?.counts ?? {}
  const mains = data?.mains ?? {}
  const open = data?.open ?? null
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

  return (
    <div className="space-y-4 py-2">
      <h1 className="text-2xl font-bold font-display pt-2">Training starten</h1>

      {!plan ? (
        <EmptyState icon="note" title="Noch kein Trainingsplan" hint="Lege zuerst einen Plan mit deinen Trainingstagen an.">
          <button className="btn-primary" onClick={() => nav('/plan')}>Plan anlegen</button>
        </EmptyState>
      ) : (
        <>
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

          <div className="space-y-2">
            {days.map(day => {
              const today = day.weekday === todayWd
              return (
                <button key={day.id} disabled={busy} onClick={() => start(day)}
                  className={cls('card w-full text-left flex items-center gap-3 active:scale-[0.99] transition disabled:opacity-60',
                    today && 'border-primary/50')}>
                  <div className="flex-1 min-w-0">
                    <p className="font-bold flex items-center gap-2 flex-wrap">
                      {day.weekday} · {day.title}
                      {today && <span className="chip bg-primary/20 text-primary">heute</span>}
                    </p>
                    <p className="text-xs text-white/60 mt-0.5">{[day.effort, `${counts[day.id] ?? 0} Übungen`].filter(Boolean).join(' · ')}</p>
                    {mains[day.id] && <p className="text-xs text-white/70 mt-0.5 truncate">Beginnt mit {mains[day.id]}</p>}
                  </div>
                  <Icon name="right" size={18} className="text-white/60" />
                </button>
              )
            })}
            {!days.length && <p className="text-sm text-white/60 px-1">Dein Plan hat noch keine Trainingstage – ergänze sie im Reiter „Plan".</p>}
          </div>

          <div className="card flex items-center justify-between gap-3">
            <div>
              <p className="font-semibold flex items-center gap-2"><Icon name="moon" size={18} className="text-white/60" /> Deload</p>
              <p className="text-xs text-white/60 mt-0.5">Nächstes Training mit etwa halbem Gewicht – bei Stagnation oder alle 6–10 Wochen</p>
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
