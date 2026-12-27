import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '../lib/auth'
import {
  getStats, getActivePlan, getDays, tipOfTheDay, getWeeklyTarget, ensureWeeklyTarget, getPartners,
  deleteSession, getDeloadInfo, startSession, getSettings, trainingLoad,
  getWeightLogs, getCalorieLogs, getSessions, getCardioSessions, getBadges, getUserBadges
} from '../lib/db'
import { UserStats, Profile, CalorieLog, WeightLog, Badge } from '../lib/types'
import { loadStreakSource, weekStreakFrom, weighStreakFrom } from '../lib/streakData'
import { StreakCard, Celebration, buildWins } from '../components/Streaks'
import { toPoints, currentTrend, slopePerDay } from '../lib/health'
import { computeTargets } from '../lib/targets'
import { weekReview } from '../lib/review'
import { isStale } from '../lib/session'
import { entryName, trackedDays } from '../lib/nutrition'
import { openQuick } from '../lib/quick'
import { usePendingRows } from '../lib/sync'
import { useOpenSession } from '../components/Layout'
import { greeting, isoWeekStart, cls, fmtDateTime, fmtNum, fmtInt, localDateISO, todayISO } from '../lib/utils'
import { PageSkeleton, ProgressBar, Chip, Ring, AsyncButton, confirmDialog, toast } from '../components/ui'
import { Icon } from '../components/icons'
import { C } from '../lib/theme'
import { useEffect } from 'react'
import { Num } from '../components/motion'

const WD = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa']
const CAT_LABEL: Record<string, string> = {
  motivation: 'Motivation', technik: 'Technik', progression: 'Progression',
  ernaehrung: 'Ernährung', regeneration: 'Regeneration', mindset: 'Mindset'
}

// Startseite: der ganze Tag auf einen Blick – Training, Kalorien, Gewicht –
// und die häufigsten Einträge mit einem Tipp erreichbar.
export default function Today() {
  const { profile } = useAuth()
  const nav = useNavigate()
  const qc = useQueryClient()
  const { data: openSession } = useOpenSession()
  const today = todayISO()

  const { data, isLoading } = useQuery({
    queryKey: ['today', profile?.id],
    enabled: !!profile,
    queryFn: async () => {
      const uid = profile!.id
      const ws = isoWeekStart()
      const since = localDateISO(new Date(Date.now() - 8 * 86400000))
      const [stats, plan, tip, partners, deload, settings, load, weights, logs, sessions, cardio, streakSrc, badges, earned] = await Promise.all([
        getStats(uid), getActivePlan(uid), tipOfTheDay(), getPartners(uid), getDeloadInfo(uid), getSettings(uid),
        trainingLoad(uid), getWeightLogs(uid, 800), getCalorieLogs(uid, since), getSessions(uid, 15), getCardioSessions(uid, 15),
        loadStreakSource(uid), getBadges(), getUserBadges(uid)
      ])
      const days = plan ? await getDays(plan.id) : []
      // Standard-Wochenziel = Anzahl der Plan-Tage (im Profil anpassbar)
      await ensureWeeklyTarget(uid, ws, days.length || 4)
      const week = await getWeeklyTarget(uid, ws)
      if (week) streakSrc.targets[ws] = week.target_workouts
      const anchor = deload.lastDeload ?? deload.firstSession
      const deloadDue = !!anchor && (Date.now() - new Date(anchor).getTime()) > 42 * 86400000
      return { stats, plan, days, tip, partners, week, deloadDue, settings, load, weights, logs, sessions, cardio, streakSrc, badges, earned }
    }
  })

  const pendingC = usePendingRows<CalorieLog>('calorie_logs')
  const pendingW = usePendingRows<WeightLog>('weight_logs')
  const logs = useMemo(() => [...pendingC, ...(data?.logs ?? [])], [pendingC, data])
  const weights = useMemo(() => [...pendingW, ...(data?.weights ?? [])], [pendingW, data])

  const points = useMemo(() => toPoints(weights), [weights])
  const currentWeight = points.length ? points[points.length - 1].w : null
  const trend = currentTrend(points)
  const slope = slopePerDay(points, 28)
  const perWeek = slope != null ? slope * 7 : null
  const weighedToday = weights.some(w => localDateISO(new Date(w.measured_at)) === today)

  const { target, macros } = useMemo(
    () => computeTargets(data?.settings ?? null, data?.load ?? null, currentWeight),
    [data, currentWeight])
  const todayLogs = useMemo(() => logs.filter(l => l.day === today)
    .sort((a, b) => b.logged_at.localeCompare(a.logged_at)), [logs, today])
  const eaten = Math.round(todayLogs.reduce((a, l) => a + Number(l.kcal), 0))
  const protein = Math.round(todayLogs.reduce((a, l) => a + (Number(l.protein_g) || 0), 0))
  const remaining = target != null ? target - eaten : null

  const days = data?.days ?? []
  const todayWd = WD[new Date().getDay()]
  const suggestedDay = useMemo(() => days.find(d => d.weekday === todayWd) ?? null, [days, todayWd])
  const week = data?.week ?? null

  // Serien: tägliches Wiegen und durchgezogene Trainingswochen
  const weigh = useMemo(() => weighStreakFrom(weights.map(w => w.measured_at), today), [weights, today])
  const weeks = useMemo(
    () => weekStreakFrom(data?.streakSrc ?? { sessionTimes: [], targets: {} }, week?.target_workouts ?? (days.length || 4), today),
    [data, week, days.length, today])
  const earnedBadges = useMemo(() => {
    const byCode = new Map((data?.badges ?? []).map(b => [b.code, b]))
    return [...(data?.earned ?? [])].sort((a, b) => b.earned_at.localeCompare(a.earned_at))
      .map(e => ({ badge: byCode.get(e.badge_code), at: e.earned_at })).filter(e => e.badge) as { badge: Badge; at: string }[]
  }, [data])
  const wins = useMemo(() => buildWins({
    today, weigh, weeks, badgesToday: earnedBadges.filter(e => localDateISO(new Date(e.at)) === today).map(e => e.badge)
  }), [today, weigh, weeks, earnedBadges])
  const stale = !!openSession && isStale(openSession.started_at)

  const review = useMemo(() => {
    if (!data) return null
    const since = Date.now() - 7 * 86400000
    const workouts7 = data.sessions.filter(s => new Date(s.completed_at ?? s.started_at).getTime() >= since).length
      + data.cardio.filter(c => new Date(c.performed_at).getTime() >= since).length
    // vorab geplante Mahlzeiten allein machen keinen getrackten Tag
    const tracked = trackedDays(logs, today)
    return weekReview({
      today, logs: logs.filter(l => tracked.has(l.day)), kcalTarget: target, proteinTarget: macros?.protein ?? null, goal: data.settings?.goal_type ?? null,
      workouts7, workoutTarget: week?.target_workouts ?? (days.length || 4), weightPerWeek: perWeek
    })
  }, [data, logs, target, macros, week, days.length, perWeek, today])

  const refreshTraining = () => ['today', 'open-session', 'workout-picker'].forEach(k => qc.invalidateQueries({ queryKey: [k] }))

  // Direktstart: heutiges Training sofort beginnen (offenes Training wird fortgesetzt)
  async function startToday() {
    if (!profile) return
    if (openSession) { nav(`/workout/run/${openSession.id}`); return }
    if (data?.plan && suggestedDay) {
      const s = await startSession({
        user_id: profile.id, plan_id: data.plan.id, plan_day_id: suggestedDay.id,
        day_title: `${suggestedDay.weekday} · ${suggestedDay.title}`, is_deload: false
      })
      refreshTraining()
      nav(`/workout/run/${s.id}`)
      return
    }
    nav(data?.plan ? '/workout' : '/plan')
  }

  if (isLoading || !data) return <PageSkeleton rows={5} />

  return (
    <div className="space-y-4 py-2">
      <header className="pt-2 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm text-white/60">{new Date().toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' })}</p>
          <h1 className="text-2xl font-bold font-display truncate">{greeting()}, {profile?.display_name}</h1>
        </div>
        <button onClick={() => nav('/profile')} aria-label="Profil und Einstellungen"
          className="w-11 h-11 shrink-0 rounded-full bg-surface2 grid place-items-center text-xl active:scale-90 transition">
          {profile?.avatar_emoji || <Icon name="user" />}
        </button>
      </header>

      {/* Heute erreicht: Serien-Meilensteine, Wochenziel, neue Abzeichen */}
      <Celebration wins={wins} />

      {/* Vergessenes Training: nachfragen statt stiller Riesendauer */}
      {openSession && stale && (
        <div className="card border-accent/40">
          <p className="font-semibold flex items-center gap-2"><Icon name="clock" size={18} className="text-accent" /> Training noch offen</p>
          <p className="text-sm text-white/70 mt-1">
            <b>{openSession.day_title}</b>, gestartet {fmtDateTime(openSession.started_at)}. Deine Sätze sind gespeichert.
            Beim Abschließen zählt die Dauer nur bis zum letzten Satz.
          </p>
          <div className="grid grid-cols-3 gap-2 mt-3">
            <AsyncButton className="btn-ghost !px-2 text-sm" onClick={async () => {
              if (!await confirmDialog({ title: 'Training verwerfen?', body: 'Alle Sätze dieses Trainings werden gelöscht.', confirm: 'Verwerfen', danger: true })) return
              await deleteSession(openSession.id)
              refreshTraining()
              toast('Training verworfen')
            }}>Verwerfen</AsyncButton>
            <button className="btn-ghost !px-2 text-sm" onClick={() => nav(`/workout/run/${openSession.id}`)}>Fortsetzen</button>
            <button className="btn-accent !px-2 text-sm" onClick={() => nav(`/workout/run/${openSession.id}?abschluss=1`)}>Abschließen</button>
          </div>
        </div>
      )}

      {/* Training heute */}
      <div className="card">
        <p className="eyebrow">{openSession && !stale ? 'Training läuft' : 'Heute geplant'}</p>
        {openSession && !stale ? (
          <h2 className="text-lg font-bold font-display mt-1">{openSession.day_title}</h2>
        ) : suggestedDay ? (
          <>
            <h2 className="text-lg font-bold font-display mt-1">{suggestedDay.title}</h2>
            {suggestedDay.effort && <p className="text-sm text-white/60 mt-0.5">{suggestedDay.effort}</p>}
          </>
        ) : (
          <h2 className="text-lg font-bold font-display mt-1">{data.plan ? 'Kein fester Trainingstag' : 'Noch kein Trainingsplan'}</h2>
        )}
        <AsyncButton className="btn-primary w-full mt-3 !min-h-[50px] text-base" onClick={startToday} busyLabel="Startet…">
          <Icon name="play" size={18} />
          {openSession ? 'Training fortsetzen' : suggestedDay ? 'Training starten' : data.plan ? 'Training wählen' : 'Plan anlegen'}
        </AsyncButton>
        {!openSession && data.plan && suggestedDay && (
          <button className="w-full mt-1 min-h-[40px] text-sm text-white/60 underline underline-offset-4" onClick={() => nav('/workout')}>
            Anderes Training wählen
          </button>
        )}
      </div>

      {/* Serien: Wiegen und Trainingswochen */}
      <StreakCard weigh={weigh} weeks={weeks}
        onWeigh={() => weigh.doneToday ? nav('/gewicht') : openQuick('Gewicht')}
        onTrain={() => nav(openSession ? `/workout/run/${openSession.id}` : '/workout')} />

      {/* Kalorien & Gewicht */}
      <div className="grid grid-cols-2 gap-3">
        <button className="card text-left flex items-center gap-3 active:scale-[0.98] transition" onClick={() => nav('/kalorien')}
          aria-label={`Kalorien: ${remaining != null ? `${remaining} übrig` : `${eaten} gegessen`}`}>
          <Ring pct={target ? eaten / target : 0} size={58} stroke={7} color={remaining != null && remaining < 0 ? C.danger : C.primary} />
          <span className="min-w-0">
            <span className={cls('num text-2xl block leading-none', remaining != null && remaining < 0 && 'text-danger')}>
              <Num>{remaining != null ? fmtInt(remaining) : fmtInt(eaten)}</Num>
            </span>
            <span className="text-xs text-white/60">{remaining != null ? 'kcal übrig' : 'kcal gegessen'}</span>
          </span>
        </button>
        <button className="card text-left active:scale-[0.98] transition" onClick={() => weighedToday ? nav('/gewicht') : openQuick('Gewicht')}>
          <span className="num text-2xl leading-none"><Num>{currentWeight != null ? fmtNum(currentWeight) : '–'}</Num> <span className="text-sm font-semibold text-white/60">kg</span></span>
          <span className="block text-xs mt-1">
            {!weighedToday
              ? <span className="text-accent font-semibold">Heute noch nicht gewogen</span>
              : <span className="text-white/60">{perWeek != null ? `Trend ${perWeek > 0 ? '+' : ''}${fmtNum(perWeek)} kg/Woche` : trend != null ? `Trend ${fmtNum(trend)} kg` : 'Heute eingetragen'}</span>}
          </span>
          {macros && (
            <>
              <ProgressBar className="mt-2 !h-1.5" pct={(protein / macros.protein) * 100} color={C.success} />
              <span className="block text-[11px] text-white/60 mt-1">Protein {protein}/{macros.protein} g</span>
            </>
          )}
        </button>
      </div>

      {/* Schnell eintragen */}
      <div>
        <p className="eyebrow mb-2 px-1">Schnell eintragen</p>
        <div className="grid grid-cols-4 gap-2">
          {[
            { icon: 'scale', label: 'Gewicht', fn: () => openQuick('Gewicht') },
            { icon: 'flame', label: 'Kalorien', fn: () => openQuick('Kalorien') },
            { icon: 'food', label: 'Mahlzeit', fn: () => nav('/kalorien?add=meals') },
            { icon: 'scan', label: 'Scannen', fn: () => nav('/kalorien?add=scan') }
          ].map(q => (
            <button key={q.label} onClick={q.fn}
              className="min-h-[68px] rounded-2xl bg-surface border border-white/[0.07] flex flex-col items-center justify-center gap-1.5 text-xs font-semibold active:scale-95 transition">
              <Icon name={q.icon} className="text-primary" />
              {q.label}
            </button>
          ))}
        </div>
      </div>

      {/* Heute gegessen */}
      {todayLogs.length > 0 && (
        <button className="card w-full text-left active:scale-[0.99] transition" onClick={() => nav('/kalorien')}>
          <div className="flex items-baseline justify-between">
            <p className="eyebrow">Heute gegessen</p>
            <p className="text-xs text-white/60">{fmtInt(eaten)}{target != null && ` / ${fmtInt(target)}`} kcal</p>
          </div>
          <div className="divide-y divide-white/5 mt-1">
            {todayLogs.slice(0, 3).map(l => (
              <div key={l.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                <span className="truncate">{entryName(l) || 'Eintrag'}</span>
                <span className="text-white/60 tabular-nums shrink-0">{Math.round(Number(l.kcal))} kcal</span>
              </div>
            ))}
          </div>
          {todayLogs.length > 3 && <p className="text-xs text-white/60 pt-1">+ {todayLogs.length - 3} weitere</p>}
        </button>
      )}

      {/* Rückblick mit einer Empfehlung */}
      {review && (
        <div className="card">
          <p className="eyebrow mb-1.5">Rückblick · letzte 7 Tage</p>
          <div className="grid grid-cols-3 gap-2 text-center mb-2.5">
            <Mini value={`${review.workouts}/${review.workoutTarget}`} label="Trainings" />
            <Mini value={review.avgKcal != null ? fmtInt(review.avgKcal) : '–'} label={`Ø kcal · ${review.daysLogged}/7 Tage`} />
            <Mini value={review.weightPerWeek != null ? `${review.weightPerWeek > 0 ? '+' : ''}${fmtNum(review.weightPerWeek)}` : '–'} label="kg/Woche" />
          </div>
          <p className={cls('text-sm leading-relaxed flex gap-2',
            review.tone === 'good' ? 'text-success' : review.tone === 'warn' ? 'text-accent' : 'text-white/75')}>
            <Icon name={review.tone === 'good' ? 'check' : review.tone === 'warn' ? 'target' : 'info'} size={18} className="mt-0.5" />
            <span>{review.tip}</span>
          </p>
        </div>
      )}

      {/* Abzeichen: die zuletzt verdienten auf einen Blick */}
      {earnedBadges.length > 0 && (
        <button className="card w-full text-left flex items-center gap-3 active:scale-[0.99] transition" onClick={() => nav('/profile?tab=erfolge')}
          aria-label={`Abzeichen: ${earnedBadges.length} von ${data.badges.length} verdient`}>
          <div className="min-w-0 flex-1">
            <p className="eyebrow">Abzeichen · {earnedBadges.length} von {data.badges.length}</p>
            <div className="flex gap-2 mt-2">
              {earnedBadges.slice(0, 6).map(e => (
                <span key={e.badge.code} title={e.badge.name}
                  className="w-10 h-10 rounded-full bg-accent/15 border border-accent/30 grid place-items-center text-lg">{e.badge.icon}</span>
              ))}
            </div>
            <p className="text-xs text-white/60 mt-2 truncate">Zuletzt: {earnedBadges[0].badge.name}</p>
          </div>
          <Icon name="right" className="text-white/40 shrink-0" />
        </button>
      )}

      {/* Deload-Hinweis (autoreguliert) */}
      {data.deloadDue && (
        <div className="card border-accent/30">
          <p className="font-semibold text-sm flex items-center gap-2"><Icon name="moon" size={18} className="text-accent" /> Deload empfohlen</p>
          <p className="text-sm text-white/70 mt-1 leading-relaxed">
            Mehr als 6 Wochen ohne leichtere Woche. Plane ein Training mit etwa halbem Gewicht
            (Schalter „Deload" beim Start) – das schont die Gelenke und hält die Progression am Laufen.
          </p>
        </div>
      )}

      {/* Tipp des Tages */}
      {data.tip && (
        <div className="card">
          <div className="flex items-center gap-2 mb-1.5">
            <span className="eyebrow">Tipp des Tages</span>
            <Chip>{CAT_LABEL[data.tip.category] ?? data.tip.category}</Chip>
          </div>
          <p className="text-white/85 leading-relaxed text-[15px]">{data.tip.text}</p>
        </div>
      )}

      {/* Partner */}
      {data.partners.length > 0 && (
        <div>
          <p className="eyebrow mb-2 px-1">Trainingspartner</p>
          <div className="flex gap-3">
            {data.partners.map(p => <PartnerCard key={p.id} p={p} />)}
          </div>
        </div>
      )}
    </div>
  )
}

function Mini({ value, label }: { value: string; label: string }) {
  return (
    <div className="bg-white/[0.05] rounded-xl py-2 px-1">
      <p className="num text-base leading-tight"><Num>{value}</Num></p>
      <p className="text-[10px] text-white/60 mt-0.5 leading-tight">{label}</p>
    </div>
  )
}

function PartnerCard({ p }: { p: Profile }) {
  const [st, setSt] = useState<UserStats | null>(null)
  useEffect(() => { getStats(p.id).then(setSt) }, [p.id])
  return (
    <div className="card flex-1 flex items-center gap-3 min-w-0">
      <span className="text-2xl">{p.avatar_emoji}</span>
      <div className="min-w-0">
        <p className="font-semibold truncate">{p.display_name}</p>
        <p className="text-xs text-white/60">Serie {st?.current_streak ?? 0} · {st?.total_workouts ?? 0} Trainings</p>
      </div>
    </div>
  )
}
