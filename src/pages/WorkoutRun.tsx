import { loadStreakSource, weekStreakFrom } from '../lib/streakData'
import { WeekStreak } from '../lib/streaks'
import { useEffect, useRef, useState, useCallback } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { useAuth } from '../lib/auth'
import {
  saveSetLog, finalizeSession, deleteSession,
  getStats, getWeeklyTarget, tipOfTheDay, getBadges,
  setExerciseTargetWeight, updateSession, workoutBootstrap,
  updateExercise, renameSessionExercise, deleteSetLogByNumber, lastSetTime, recomputeStats
} from '../lib/db'
import { PlanExercise, WorkoutSession, Settings, MUSCLE_HEX, Badge } from '../lib/types'
import { Spinner, Modal, ProgressBar, IconButton, AsyncButton, confirmDialog, toast, toastError } from '../components/ui'
import { Icon } from '../components/icons'
import { cls, fmtWeight, fmtInt, isoWeekStart, vibrate, parseNum, numInput, MOODS, effortInfo } from '../lib/utils'
import { timerDoneSound, successSound, beep } from '../lib/sound'
import { evaluateBadges } from '../lib/gamification'
import { confetti } from '../lib/confetti'
import { notify, ensureNotifyPermission } from '../lib/notify'
import { isStale, saneDuration } from '../lib/session'
import { useOutboxCount } from '../lib/sync'
import { C } from '../lib/theme'
import { Num } from '../components/motion'

type Row = { weight: number | null; reps: number | null; completed: boolean; failure: boolean; lastWeight: number | null; lastReps: number | null }
type Sug = { action: string; message: string }

export default function WorkoutRun() {
  const { sessionId } = useParams()
  const [params] = useSearchParams()
  const { profile } = useAuth()
  const nav = useNavigate()
  const qc = useQueryClient()
  const pending = useOutboxCount()
  function invalidateAll() {
    ;['today', 'stats', 'history', 'workout-picker', 'open-session'].forEach(k => qc.invalidateQueries({ queryKey: [k] }))
  }

  const [session, setSession] = useState<WorkoutSession | null>(null)
  const [exs, setExs] = useState<PlanExercise[]>([])
  const [settings, setSettings] = useState<Settings | null>(null)
  const [rows, setRows] = useState<Record<string, Row[]>>({})
  const rowsRef = useRef<Record<string, Row[]>>({})
  const persistTimers = useRef<Record<string, number>>({})
  const [sugs, setSugs] = useState<Record<string, Sug>>({})
  const [lastCounts, setLastCounts] = useState<Record<string, number>>({})
  const [idx, setIdx] = useState(0)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)

  // Pausen-Timer (über Endzeitstempel – übersteht gedrosselte Hintergrund-Tabs)
  const [restTotal, setRestTotal] = useState(90)
  const [restLeft, setRestLeft] = useState<number | null>(null)
  const [restEndAt, setRestEndAt] = useState<number | null>(null)
  const firedRef = useRef(false)
  const wakeRef = useRef<WakeLockSentinel | null>(null)

  const [summary, setSummary] = useState<null | {
    xp: number; volume: number; weeks: WeekStreak | null; level: number; badges: Badge[]; tip: string; corrected: boolean
  }>(null)

  // Dynamic Double Progression: Vorschlag Gewicht erhöhen (up) oder reduzieren (down)
  const [ddp, setDdp] = useState<null | { exId: string; name: string; current: number; suggested: number; unit: string; direction: 'up' | 'down' }>(null)
  const celebrated = useRef<Set<string>>(new Set())
  const progressed = useRef<Set<string>>(new Set())

  const [elapsed, setElapsed] = useState(0)
  const [showTech, setShowTech] = useState(false)
  const [showWhy, setShowWhy] = useState(false)
  const [overview, setOverview] = useState(false)
  const [editEx, setEditEx] = useState(false)
  const [nameDraft, setNameDraft] = useState('')
  const [repHint, setRepHint] = useState<string | null>(null)
  const [incomplete, setIncomplete] = useState<{ index: number; name: string; missing: number }[] | null>(null)
  const [finishing, setFinishing] = useState(false)
  // zuletzt geändertes Gewicht → „für alle offenen Sätze übernehmen"
  const [spread, setSpread] = useState<{ exId: string; weight: number } | null>(null)

  // Tagebuch nach dem Training
  const [mood, setMood] = useState<number | null>(null)
  const [diaryText, setDiaryText] = useState('')
  const [savedDiary, setSavedDiary] = useState(false)

  const load = useCallback(async () => {
    if (!sessionId || !profile) return
    try {
      // Alles in EINEM Aufruf (statt ~30 Einzel-Requests)
      const boot = await workoutBootstrap(sessionId)
      const sess = boot.session
      setSession(sess)
      setSettings(boot.settings)
      setRestTotal(boot.settings?.default_rest_seconds ?? 90)
      setExs(boot.exercises as unknown as PlanExercise[])

      // Bereits in DIESER Session gespeicherte Sätze (z. B. nach Reload)
      const byKey: Record<string, { weight: number | null; reps: number | null; completed: boolean; is_failure: boolean }> = {}
      boot.current_logs.forEach(l => { if (l.plan_exercise_id) byKey[`${l.plan_exercise_id}|${l.set_number}`] = l })

      const r: Record<string, Row[]> = {}
      const sg: Record<string, Sug> = {}
      const lc: Record<string, number> = {}
      boot.exercises.forEach(ex => {
        if (ex.suggestion) sg[ex.id] = ex.suggestion
        lc[ex.id] = ex.last_count ?? 0
        const lastArr = ex.last_sets ?? []
        r[ex.id] = Array.from({ length: ex.sets }, (_, i) => {
          const prev = lastArr[i]
          const lastWeight = prev?.weight ?? null
          const lastReps = prev?.reps ?? null
          const saved = byKey[`${ex.id}|${i + 1}`]
          if (saved) {
            return { weight: saved.weight ?? null, reps: saved.reps ?? null, completed: saved.completed, failure: saved.is_failure, lastWeight, lastReps }
          }
          let w = prev?.weight ?? ex.target_weight ?? null
          if (sess.is_deload && w != null) w = Math.round((w * 0.5) / 0.25) * 0.25
          return { weight: w, reps: null, completed: false, failure: false, lastWeight, lastReps }
        })
      })
      setRows(r); rowsRef.current = r; setSugs(sg); setLastCounts(lc)
    } catch (e) {
      console.error(e); setLoadError(true)
    }
    setLoading(false)
  }, [sessionId, profile])

  useEffect(() => { load() }, [load])

  const ex = exs[idx]
  const next = idx < exs.length - 1 ? exs[idx + 1] : null

  // Timer-Takt – Restzeit aus Endzeitstempel berechnen
  useEffect(() => {
    if (restEndAt === null) { setRestLeft(null); return }
    const tick = () => {
      const left = Math.max(0, Math.round((restEndAt - Date.now()) / 1000))
      setRestLeft(left)
      if (left <= 0 && !firedRef.current) {
        firedRef.current = true
        if (settings?.sound_enabled) timerDoneSound()
        if (settings?.vibration_enabled) vibrate([300, 150, 300, 150, 400])
        if (settings?.notifications_enabled) notify('Pause vorbei', `${ex?.name ?? 'Nächster Satz'} – auf geht's!`)
        setRestEndAt(null); setRestLeft(null)
      }
    }
    tick()
    const id = window.setInterval(tick, 250)
    return () => clearInterval(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restEndAt, settings])

  // Bildschirm während des Trainings anlassen, damit der Timer läuft
  useEffect(() => {
    let active = true
    async function acquire() {
      try {
        if ('wakeLock' in navigator && active) wakeRef.current = await navigator.wakeLock.request('screen')
      } catch { /* z. B. Tab nicht sichtbar – wird bei Sichtbarkeit neu versucht */ }
    }
    acquire()
    const onVis = () => { if (document.visibilityState === 'visible') acquire() }
    document.addEventListener('visibilitychange', onVis)
    return () => {
      active = false
      document.removeEventListener('visibilitychange', onVis)
      wakeRef.current?.release?.().catch(() => {})
      wakeRef.current = null
    }
  }, [])

  useEffect(() => { setShowTech(false); setShowWhy(false); setSpread(null) }, [idx])

  // Gesamt-Timer ab Session-Start
  useEffect(() => {
    if (!session) return
    const start = new Date(session.started_at).getTime()
    const upd = () => setElapsed(Math.max(0, Math.floor((Date.now() - start) / 1000)))
    upd()
    const id = window.setInterval(upd, 1000)
    return () => clearInterval(id)
  }, [session])

  function startRest() {
    firedRef.current = false
    if (settings?.notifications_enabled) ensureNotifyPermission()
    setRestEndAt(Date.now() + restTotal * 1000)
  }
  function stopRest() { setRestEndAt(null); setRestLeft(null) }
  function adjustRest(delta: number) {
    setRestTotal(t => Math.max(15, t + delta))
    if (restEndAt !== null) setRestEndAt(e => (e ? e + delta * 1000 : e))
  }

  // Satz hinzufügen / letzten Satz entfernen
  async function addSet() {
    if (!ex) return
    const list = rowsRef.current[ex.id] ?? []
    const lastW = list.length ? list[list.length - 1].weight : ex.target_weight
    const updated = [...list, { weight: lastW ?? null, reps: null, completed: false, failure: false, lastWeight: null, lastReps: null }]
    const all = { ...rowsRef.current, [ex.id]: updated }
    rowsRef.current = all
    setRows(all)
    setExs(prev => prev.map(e => e.id === ex.id ? { ...e, sets: updated.length } : e))
    try { await updateExercise(ex.id, { sets: updated.length }) } catch (e) { toastError(e) }
  }
  async function removeLastSet() {
    if (!ex) return
    const list = rows[ex.id] ?? []
    if (list.length <= 1) return
    const last = list[list.length - 1]
    if ((last.completed || last.reps != null) &&
      !await confirmDialog({ title: 'Letzten Satz entfernen?', body: 'Dieser Satz hat bereits Werte.', confirm: 'Entfernen', danger: true })) return
    try {
      await deleteSetLogByNumber(sessionId!, ex.id, list.length)
      await updateExercise(ex.id, { sets: list.length - 1 })
    } catch (e) { toastError(e); return }
    const updated = list.slice(0, -1)
    const all = { ...rowsRef.current, [ex.id]: updated }
    rowsRef.current = all
    setRows(all)
    setExs(prev => prev.map(e => e.id === ex.id ? { ...e, sets: updated.length } : e))
  }
  async function saveName() {
    if (!ex) return
    const n = nameDraft.trim()
    if (!n) return
    await updateExercise(ex.id, { name: n })
    await renameSessionExercise(sessionId!, ex.id, n)
    setExs(prev => prev.map(e => e.id === ex.id ? { ...e, name: n } : e))
    setEditEx(false)
  }

  function updateRow(exId: string, i: number, patch: Partial<Row>) {
    // rowsRef sofort (synchron) aktualisieren: das Speichern liest daraus und
    // darf nie einen veralteten Stand erwischen
    const copy = { ...rowsRef.current, [exId]: (rowsRef.current[exId] ?? []).map((row, j) => j === i ? { ...row, ...patch } : row) }
    rowsRef.current = copy
    setRows(copy)
    if (patch.weight != null) setSpread({ exId, weight: patch.weight })
    debouncedPersist(exId, i)
  }
  // Gewicht auf alle noch offenen Sätze der Übung übertragen
  function applyWeightToOpen(exId: string, weight: number) {
    const list = rowsRef.current[exId] ?? []
    list.forEach((r, i) => { if (!r.completed && r.weight !== weight) updateRow(exId, i, { weight }) })
    setSpread(null)
  }

  // Eingetippte Werte automatisch sichern (auch ohne Abhaken) → übersteht Reload
  function debouncedPersist(exId: string, i: number) {
    const key = `${exId}|${i}`
    if (persistTimers.current[key]) clearTimeout(persistTimers.current[key])
    persistTimers.current[key] = window.setTimeout(() => persistSet(exId, i), 500)
  }
  function persistSet(exId: string, i: number) {
    const ex2 = exs.find(e => e.id === exId)
    const row = rowsRef.current[exId]?.[i]
    if (!ex2 || !row) return
    if (row.weight == null && row.reps == null && !row.completed) return
    // saveSetLog legt den Satz in die Warteschlange und wirft nie
    saveSetLog({
      session_id: sessionId!, plan_exercise_id: exId, exercise_name: ex2.name,
      muscle_group: ex2.muscle_group, set_number: i + 1,
      target_rep_min: ex2.rep_min, target_rep_max: ex2.rep_max,
      weight: row.weight, reps: row.reps, is_failure: row.failure,
      completed: row.completed, rest_seconds: restTotal
    })
  }

  function toggleComplete(exId: string, i: number) {
    const ex2 = exs.find(e => e.id === exId)!
    const cur = rowsRef.current[exId][i]
    const next = !cur.completed
    // Satz kann nur abgehakt werden, wenn Wiederholungen eingetragen sind
    if (next && (cur.reps == null || cur.reps <= 0)) {
      const key = `${exId}|${i}`
      setRepHint(key)
      if (settings?.vibration_enabled) vibrate(80)
      setTimeout(() => setRepHint(h => (h === key ? null : h)), 2800)
      return
    }
    const updated = rowsRef.current[exId].map((r, j) => j === i ? { ...r, completed: next } : r)
    const all = { ...rowsRef.current, [exId]: updated }
    rowsRef.current = all
    setRows(all)
    if (persistTimers.current[`${exId}|${i}`]) clearTimeout(persistTimers.current[`${exId}|${i}`])
    persistSet(exId, i)
    if (next) {
      if (settings?.sound_enabled) beep(740, 0.1)
      if (settings?.vibration_enabled) vibrate(40)
      startRest()
      maybeCelebrateDDP(ex2, updated)
    }
  }

  // Dynamic Double Progression: alle Sätze am oberen Ende → erhöhen (feiern);
  // unter der Mindest-Range → reduzieren vorschlagen.
  function maybeCelebrateDDP(ex2: PlanExercise, list: Row[]) {
    if (celebrated.current.has(ex2.id)) return
    const allDone = list.every(r => r.completed)
    const weights = list.map(r => r.weight ?? 0).filter(w => w > 0)
    if (!allDone || !weights.length) return
    const w = Math.max(...weights)
    const repsArr = list.map(r => r.reps ?? 0)
    const step = ex2.unit === 'kg' ? 2.5 : 5

    if (repsArr.every(r => r >= ex2.rep_max)) {
      celebrated.current.add(ex2.id)
      confetti()
      if (settings?.sound_enabled) successSound()
      if (settings?.vibration_enabled) vibrate([60, 40, 60, 40, 120])
      setDdp({ exId: ex2.id, name: ex2.name, current: w, suggested: w + step, unit: ex2.unit, direction: 'up' })
    } else if (Math.min(...repsArr) < ex2.rep_min) {
      celebrated.current.add(ex2.id)
      if (settings?.vibration_enabled) vibrate(80)
      setDdp({ exId: ex2.id, name: ex2.name, current: w, suggested: Math.max(0, w - step), unit: ex2.unit, direction: 'down' })
    }
  }

  async function applyChange() {
    if (!ddp) return
    await setExerciseTargetWeight(ddp.exId, ddp.suggested)
    setExs(prev => prev.map(e => e.id === ddp.exId ? { ...e, target_weight: ddp.suggested } : e))
    if (ddp.direction === 'up') progressed.current.add(ddp.exId)
    setDdp(null)
  }

  const totalSets = exs.reduce((a, e) => a + e.sets, 0)
  const doneSets = Object.values(rows).flat().filter(r => r.completed).length
  const doneOf = (e: PlanExercise) => (rows[e.id] ?? []).filter(r => r.completed).length

  function goto(i: number) { setIdx(i); window.scrollTo(0, 0) }

  function requestFinish() {
    const miss = exs
      .map((e, index) => ({ index, name: e.name, missing: (rows[e.id] ?? []).filter(r => !r.completed).length }))
      .filter(m => m.missing > 0)
    setIncomplete(miss)
  }
  // Von „Heute" aus („Abschließen" bei vergessenem Training) direkt in den Abschluss
  const autoFinish = useRef(params.get('abschluss') === '1')
  useEffect(() => {
    if (!loading && exs.length && autoFinish.current) { autoFinish.current = false; requestFinish() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, exs.length])

  async function doFinish() {
    if (!profile || !sessionId || finishing) return
    setFinishing(true)
    try {
      // offene Eingaben (Entprell-Timer) sofort sichern
      Object.keys(persistTimers.current).forEach(k => {
        clearTimeout(persistTimers.current[k])
        const [exId, i] = k.split('|'); persistSet(exId, Number(i))
      })
      persistTimers.current = {}
      const res = await finalizeSession(sessionId)
      // Vergessenes Training: Dauer nur bis zum letzten Satz zählen
      let corrected = false
      if (session && isStale(session.started_at)) {
        const d = saneDuration(session.started_at, await lastSetTime(sessionId))
        await updateSession(sessionId, { duration_seconds: d.seconds, completed_at: d.endedAt })
        await recomputeStats(profile.id)
        corrected = true
      }
      invalidateAll()
      if (settings?.sound_enabled) successSound()
      vibrate([100, 60, 100, 60, 200])

      const didIncrease = progressed.current.size > 0
      const [stats, week, tip1, allBadges, streakSrc] = await Promise.all([
        getStats(profile.id), getWeeklyTarget(profile.id, isoWeekStart()), tipOfTheDay(), getBadges(),
        loadStreakSource(profile.id).catch(() => null)
      ])
      if (streakSrc && week) streakSrc.targets[isoWeekStart()] = week.target_workouts
      const weeks = streakSrc ? weekStreakFrom(streakSrc, week?.target_workouts ?? 4) : null
      const newCodes = stats ? await evaluateBadges(profile.id, stats, {
        totalVolume: res.total_volume, isDeload: session?.is_deload ?? false,
        startedHour: session ? new Date(session.started_at).getHours() : 12,
        didIncrease, weeklyAchieved: week?.achieved ?? false
      }) : []
      setSummary({
        xp: res.xp_earned, volume: res.total_volume, weeks, level: stats?.level ?? res.level,
        badges: allBadges.filter(b => newCodes.includes(b.code)), tip: tip1?.text ?? '', corrected
      })
    } catch (e) {
      console.error(e); toastError(e)
    }
    setFinishing(false)
  }

  async function finishAndGoHome() {
    // Bewertung + Notiz gehören zum Training (= Tagebuch-Eintrag des Trainings)
    if ((mood || diaryText.trim()) && !savedDiary) {
      try {
        await updateSession(sessionId!, { notes: diaryText.trim() || null, mood: mood ?? null })
        setSavedDiary(true)
      } catch (e) { toastError(e); return }
    }
    nav('/')
  }

  async function discard() {
    if (!await confirmDialog({
      title: 'Training abbrechen?', body: 'Das Training wird nicht gespeichert, alle Sätze werden gelöscht. Das lässt sich nicht rückgängig machen.',
      confirm: 'Abbrechen und löschen', cancel: 'Weiter trainieren', danger: true
    })) return
    try {
      await deleteSession(sessionId!)
      invalidateAll()
      toast('Training abgebrochen – nichts gespeichert')
      nav('/workout', { replace: true })
    } catch (e) { toastError(e) }
  }

  if (loading) return <div className="min-h-screen grid place-items-center"><Spinner label="Training wird geladen…" /></div>
  if (loadError || !ex) return (
    <div className="min-h-screen grid place-items-center p-6 text-center">
      <div>
        <p className="text-white/70 mb-4">{loadError ? 'Das Training konnte nicht geladen werden – bist du online?' : 'Keine Übungen in diesem Training.'}</p>
        <div className="flex gap-2 justify-center">
          {loadError && <button className="btn-primary" onClick={() => { setLoadError(false); setLoading(true); load() }}>Erneut versuchen</button>}
          <button className="btn-ghost" onClick={() => nav('/workout')}>Zurück</button>
        </div>
      </div>
    </div>
  )

  const sug = sugs[ex.id]
  const color = MUSCLE_HEX[ex.muscle_group] ?? '#64748b'
  const list = rows[ex.id] ?? []
  const step = ex.unit === 'kg' ? 2.5 : 5
  const canSpread = spread && spread.exId === ex.id && list.some(r => !r.completed && r.weight !== spread.weight)
  const h = Math.floor(elapsed / 3600)

  return (
    <div className="min-h-screen flex flex-col bg-bg">
      {/* Kopf: minimieren · Zeit · fertig */}
      <header className="pt-safe px-2 pb-2 sticky top-0 bg-bg/95 backdrop-blur z-10 border-b border-white/[0.07]">
        <div className="flex items-center justify-between gap-1 pt-1">
          <IconButton icon="down" label="Training minimieren (läuft weiter)" onClick={() => nav('/')} />
          <div className="text-center min-w-0 px-1">
            <p className="text-[11px] text-white/60 truncate">{session?.day_title}</p>
            <p className="num text-lg leading-none flex items-center justify-center gap-1.5">
              <Icon name="timer" size={15} className="text-white/60" />
              {h > 0 ? `${h}:` : ''}{String(Math.floor((elapsed % 3600) / 60)).padStart(h > 0 ? 2 : 1, '0')}:{String(elapsed % 60).padStart(2, '0')}
            </p>
          </div>
          <button className="btn-accent btn-sm !min-h-[40px] mr-2" disabled={finishing} onClick={requestFinish}>
            {finishing ? '…' : <>Fertig <Icon name="check" size={16} /></>}
          </button>
        </div>
        <div className="flex items-center gap-2 px-2 mt-2">
          <ProgressBar pct={(doneSets / Math.max(1, totalSets)) * 100} color={C.success} />
          <span className="text-xs text-white/60 shrink-0 tabular-nums">{doneSets}/{totalSets}</span>
        </div>
        {pending > 0 && (
          <p className="text-[11px] text-accent mt-1.5 px-2 flex items-center gap-1.5" role="status">
            <Icon name="cloudOff" size={14} /> {pending === 1 ? '1 Satz wartet' : `${pending} Sätze warten`} auf Verbindung – gesichert im Gerät
          </p>
        )}
        {session?.is_deload && <p className="text-xs text-accent mt-1 px-2">Deload – Gewichte etwa 50 %</p>}
        {/* Immer sichtbar: was nach dieser Übung kommt */}
        {exs.length > 0 && (next ? (
          <button onClick={() => goto(idx + 1)} data-testid="naechste-uebung" aria-label={`Danach: ${next.name}`}
            className="w-full mt-2 px-2 min-h-[40px] flex items-center gap-2 text-left rounded-xl active:bg-white/[0.05] transition">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-white/50 shrink-0">Danach</span>
            <span className="flex-1 min-w-0 text-sm font-semibold truncate">{next.name}</span>
            <span className="text-xs text-white/60 tabular-nums shrink-0">
              {next.sets}×{next.rep_min === next.rep_max ? next.rep_min : `${next.rep_min}–${next.rep_max}`}
              {next.target_weight != null && <> · {fmtWeight(next.target_weight, next.unit)}</>}
            </span>
            <Icon name="right" size={16} className="text-white/40 shrink-0" />
          </button>
        ) : (
          <p className="mt-2 px-2 min-h-[40px] flex items-center gap-2 text-sm text-white/60" data-testid="naechste-uebung">
            <Icon name="trophy" size={16} className="text-accent" /> Letzte Übung – danach ist das Training geschafft
          </p>
        ))}
      </header>

      <main className="flex-1 px-4 py-4 pb-56 md:pb-40">
        {/* Übungsübersicht zum Springen */}
        <button className="flex items-center gap-1.5 text-xs font-semibold text-white/60 min-h-[40px] -mt-2" onClick={() => setOverview(true)}>
          <Icon name="list" size={16} /> Übung {idx + 1} / {exs.length} · Übersicht
        </button>
        <h1 className="text-2xl font-bold font-display flex items-center gap-2.5">
          <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: color }} />
          <span className="flex-1 min-w-0">{ex.name}</span>
          <IconButton icon="pencil" label="Übung umbenennen" onClick={() => { setNameDraft(ex.name); setEditEx(true) }} />
        </h1>
        <p className="text-white/70 -mt-1">
          {ex.sets} × {ex.rep_min}–{ex.rep_max}{ex.per_side ? '/Seite' : ''}
          {ex.target_weight != null && <> · {fmtWeight(ex.target_weight, ex.unit)}</>}
        </p>

        {/* Anstrengungs-Anweisung (evidenzbasiert) */}
        <div className="mt-3 rounded-xl border border-white/10 bg-surface p-3">
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm font-semibold">{effortInfo(ex.effort_code).label}</p>
            <button className="text-xs text-white/60 underline underline-offset-4 min-h-[40px] min-w-[44px] px-1 -my-2" onClick={() => setShowWhy(s => !s)}>
              {showWhy ? 'schließen' : 'Warum?'}
            </button>
          </div>
          {showWhy && <p className="text-xs text-white/70 leading-relaxed mt-1.5">{effortInfo(ex.effort_code).explain}</p>}
        </div>

        {ex.is_warning && ex.cue && (
          <div className="mt-3 text-sm bg-danger/10 border border-danger/25 rounded-xl p-3 text-danger flex gap-2">
            <Icon name="warn" size={18} className="mt-0.5" /><span>{ex.cue}</span>
          </div>
        )}
        {!ex.is_warning && ex.cue && <p className="text-sm text-white/60 mt-2 leading-snug">{ex.cue}</p>}

        {ex.technique && (
          <div className="mt-3">
            <button className="btn-ghost w-full !justify-between text-sm" onClick={() => setShowTech(s => !s)} aria-expanded={showTech}>
              <span>Ausführung im Detail</span>
              <Icon name="down" size={18} className={cls('transition-transform', showTech && 'rotate-180')} />
            </button>
            {showTech && (
              <p className="text-sm text-white/80 leading-relaxed mt-2 bg-surface rounded-xl p-3 whitespace-pre-wrap">{ex.technique}</p>
            )}
          </div>
        )}

        {sug && (
          <div className={cls('mt-3 text-sm rounded-xl p-3 border flex gap-2',
            sug.action === 'increase' ? 'bg-success/10 border-success/30 text-success'
              : sug.action === 'decrease' ? 'bg-accent/10 border-accent/30 text-accent'
                : 'bg-white/5 border-white/10 text-white/80')}>
            <Icon name={sug.action === 'increase' ? 'trendUp' : sug.action === 'decrease' ? 'trendDown' : 'info'} size={18} className="mt-0.5" />
            <span>{sug.message}</span>
          </div>
        )}

        {/* Sätze */}
        <div className="mt-5 space-y-2">
          <div className="grid grid-cols-[1.25rem_1fr_1fr_3rem] gap-2 px-1 text-[11px] text-white/60 font-medium">
            <span>#</span><span>Gewicht ({ex.unit})</span><span>Wiederholungen</span><span className="text-center">fertig</span>
          </div>
          {list.map((row, i) => (
            <div key={i}>
              <div className={cls('grid grid-cols-[1.25rem_1fr_1fr_3rem] gap-2 items-center rounded-2xl p-2 transition border',
                row.completed ? 'bg-success/10 border-success/30' : 'bg-surface border-white/[0.07]')}>
                <span className="text-center font-bold text-white/70 text-sm">{i + 1}</span>
                <NumberStepper value={row.weight} step={step} label={`Gewicht Satz ${i + 1}`}
                  onChange={(v) => updateRow(ex.id, i, { weight: v })} />
                <NumberStepper value={row.reps} step={1} placeholder={`${ex.rep_min}–${ex.rep_max}`} label={`Wiederholungen Satz ${i + 1}`}
                  onChange={(v) => updateRow(ex.id, i, { reps: v })} />
                <button onClick={() => toggleComplete(ex.id, i)}
                  aria-label={row.completed ? `Satz ${i + 1} wieder öffnen` : `Satz ${i + 1} abhaken`} aria-pressed={row.completed}
                  className={cls('h-12 w-12 rounded-xl grid place-items-center transition active:scale-90',
                    row.completed ? 'bg-success text-bg' : 'bg-white/10 text-white/60')}>
                  <Icon name="check" size={24} strokeWidth={row.completed ? 2.6 : 1.8} />
                </button>
              </div>
              {row.lastReps != null && <LastHint row={row} unit={ex.unit} />}
            </div>
          ))}

          {canSpread && spread && (
            <button className="btn-ghost w-full text-sm" onClick={() => applyWeightToOpen(ex.id, spread.weight)}>
              <Icon name="copy" size={16} /> {fmtWeight(spread.weight, ex.unit)} für alle offenen Sätze übernehmen
            </button>
          )}

          {(() => {
            const lc = lastCounts[ex.id] ?? 0
            if (lc <= 0) return null
            const done = list.filter(r => r.completed).length
            return done >= lc
              ? <p className="text-sm px-1 text-success font-semibold animate-pop">{done}/{lc} Sätze – mindestens so viel wie letztes Mal</p>
              : <p className="text-xs px-1 text-white/60">Sätze: {done}/{lc} · letztes Mal {lc}</p>
          })()}
          {repHint?.startsWith(`${ex.id}|`) && (
            <p className="text-danger text-sm px-1 animate-pop" role="alert">Bitte zuerst die Wiederholungen eintragen, dann abhaken.</p>
          )}
          <div className="flex gap-2 pt-1">
            <button className="btn-ghost flex-1 text-sm" onClick={addSet}><Icon name="plus" size={16} /> Satz</button>
            <button className="btn-ghost flex-1 text-sm" disabled={list.length <= 1} onClick={removeLastSet}><Icon name="minus" size={16} /> Letzter Satz</button>
          </div>
        </div>

        {/* Übungs-Navigation */}
        <div className="flex gap-2 mt-6">
          <button className="btn-ghost flex-1 !min-h-[52px]" disabled={idx === 0} onClick={() => goto(idx - 1)}><Icon name="left" size={18} /> Zurück</button>
          {idx < exs.length - 1
            ? <button className="btn-primary flex-1 !min-h-[52px]" onClick={() => goto(idx + 1)}>Nächste <Icon name="right" size={18} /></button>
            : <button className="btn-accent flex-1 !min-h-[52px]" disabled={finishing} onClick={requestFinish}>Training beenden</button>}
        </div>
      </main>

      {/* Pausen-Timer – auf dem Handy direkt über der Navigation */}
      <div className="fixed inset-x-0 above-nav z-20 bg-surface border-t border-white/10">
        <div className="px-3 py-2.5 max-w-2xl mx-auto">
          {restLeft !== null ? (
            <div className="flex items-center gap-2">
              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between mb-1">
                  <span className="text-sm text-white/70">Pause</span>
                  <span className={cls('num text-2xl', restLeft <= 5 ? 'text-danger' : 'text-primary')}>
                    {Math.floor(restLeft / 60)}:{String(restLeft % 60).padStart(2, '0')}
                  </span>
                </div>
                <ProgressBar pct={(restLeft / restTotal) * 100} color={restLeft <= 5 ? C.danger : C.primary} />
              </div>
              <button className="btn-ghost !px-3" onClick={() => adjustRest(-15)} aria-label="15 Sekunden kürzer">−15</button>
              <button className="btn-ghost !px-3" onClick={() => adjustRest(15)} aria-label="15 Sekunden länger">+15</button>
              <button className="btn-primary !px-3" onClick={stopRest}>Weiter</button>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <button className="btn-ghost !px-3" onClick={() => adjustRest(-15)} aria-label="Pause 15 Sekunden kürzer">−15</button>
              <button className="btn-ghost flex-1" onClick={startRest}><Icon name="timer" size={18} /> Pause {restTotal} s starten</button>
              <button className="btn-ghost !px-3" onClick={() => adjustRest(15)} aria-label="Pause 15 Sekunden länger">+15</button>
            </div>
          )}
        </div>
      </div>

      {/* Übersicht aller Übungen */}
      {overview && (
        <Modal open onClose={() => setOverview(false)} title="Übungen in diesem Training">
          <div className="space-y-2">
            {exs.map((e, i) => {
              const done = doneOf(e)
              return (
                <button key={e.id} onClick={() => { goto(i); setOverview(false) }}
                  className={cls('w-full min-h-[52px] rounded-xl px-3.5 flex items-center gap-3 text-left border transition active:scale-[0.99]',
                    i === idx ? 'border-primary bg-primary/10' : 'border-white/[0.07] bg-surface2')}>
                  <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: MUSCLE_HEX[e.muscle_group] ?? '#64748b' }} />
                  <span className="flex-1 min-w-0 font-semibold truncate">{e.name}</span>
                  <span className={cls('text-sm tabular-nums shrink-0', done >= e.sets ? 'text-success font-bold' : 'text-white/60')}>
                    {done >= e.sets ? <Icon name="check" size={18} /> : `${done}/${e.sets}`}
                  </span>
                </button>
              )
            })}
            <button className="w-full min-h-[44px] text-sm text-danger font-semibold mt-2 flex items-center justify-center gap-2"
              onClick={() => { setOverview(false); discard() }}>
              <Icon name="trash" size={16} /> Training verwerfen
            </button>
          </div>
        </Modal>
      )}

      {/* Übung umbenennen */}
      {editEx && (
        <Modal open onClose={() => setEditEx(false)} title="Übung umbenennen">
          <div className="space-y-3">
            <div>
              <label className="label" htmlFor="ex-name">Name der Übung</label>
              <input id="ex-name" className="input" value={nameDraft} onChange={e => setNameDraft(e.target.value)} autoFocus />
            </div>
            <p className="text-xs text-white/60">Gilt auch für deinen Plan. Der bisherige Verlauf dieser Übung bleibt in der Statistik zusammen.</p>
            <AsyncButton className="btn-primary w-full" onClick={saveName} busyLabel="Speichern…">Speichern</AsyncButton>
          </div>
        </Modal>
      )}

      {/* Fertig: speichern, weiter trainieren oder ohne Speichern abbrechen – drei gleich klare Wege */}
      {incomplete && (
        <Modal open onClose={() => setIncomplete(null)} title="Training beenden">
          <div className="space-y-4">
            <p className="text-sm text-white/80 flex items-center gap-2">
              <Icon name={incomplete.length ? 'info' : 'check'} size={18} className={cls('shrink-0', incomplete.length ? 'text-accent' : 'text-success')} />
              {incomplete.length
                ? <span><b>{doneSets} von {totalSets} Sätzen</b> erledigt. Gespeichert wird, was abgehakt ist.</span>
                : <span>Alle {totalSets} Sätze sind erledigt.</span>}
            </p>
            <div className="space-y-2">
              <button className="btn-accent w-full !min-h-[54px] text-base" disabled={finishing} onClick={() => { setIncomplete(null); doFinish() }}>
                <Icon name="check" size={18} /> Training speichern
              </button>
              <button className="btn-ghost w-full !min-h-[50px]" onClick={() => setIncomplete(null)}>
                <Icon name="play" size={16} /> Weiter trainieren
              </button>
              <button className="w-full min-h-[50px] rounded-xl border border-danger/50 bg-danger/10 text-danger font-semibold flex items-center justify-center gap-2 active:scale-[0.98] transition"
                onClick={() => { setIncomplete(null); discard() }}>
                <Icon name="trash" size={16} /> Abbrechen – nicht speichern
              </button>
            </div>
            {incomplete.length > 0 && (
              <div>
                <p className="eyebrow mb-2">Noch offen · antippen zum Hinspringen</p>
                <div className="space-y-1.5">
                  {incomplete.map(m => (
                    <button key={m.index} onClick={() => { goto(m.index); setIncomplete(null) }}
                      className="w-full min-h-[44px] rounded-xl bg-surface2 border border-white/[0.07] px-3.5 text-left flex items-center justify-between gap-3 active:scale-[0.99]">
                      <span className="text-sm font-semibold min-w-0 truncate">{m.name}</span>
                      <span className="text-xs text-white/60 shrink-0">{m.missing} offen</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </Modal>
      )}

      {/* DDP-Vorschlag: erhöhen (up) oder reduzieren (down) */}
      {ddp && (
        <Modal open onClose={() => setDdp(null)} title={ddp.direction === 'up' ? 'Wiederholungsbereich geknackt' : 'Unter dem Wiederholungsbereich'}>
          <div className="space-y-4 text-center">
            <p className="text-white/85 text-sm">
              {ddp.direction === 'up'
                ? <>Bei <b>{ddp.name}</b> hast du alle Sätze am oberen Ende geschafft. Zeit für mehr Gewicht.</>
                : <>Bei <b>{ddp.name}</b> warst du unter dem Mindestwert. Mit etwas weniger Gewicht trainierst du wieder sauber im Zielbereich.</>}
            </p>
            <div className={cls('rounded-2xl border p-4', ddp.direction === 'up' ? 'bg-success/10 border-success/30' : 'bg-accent/10 border-accent/30')}>
              <p className="text-sm text-white/70">Neues Arbeitsgewicht</p>
              <p className={cls('num text-2xl', ddp.direction === 'up' ? 'text-success' : 'text-accent')}>
                {fmtWeight(ddp.current, ddp.unit)} → {fmtWeight(ddp.suggested, ddp.unit)}
              </p>
            </div>
            <div className="flex items-center justify-center gap-2">
              <IconButton icon="minus" label="Vorschlag verringern" className="bg-white/[0.07]"
                onClick={() => setDdp(d => d && { ...d, suggested: Math.max(0, d.suggested - (ddp.unit === 'kg' ? 2.5 : 5)) })} />
              <span className="text-sm text-white/70">Gewicht anpassen</span>
              <IconButton icon="plus" label="Vorschlag erhöhen" className="bg-white/[0.07]"
                onClick={() => setDdp(d => d && { ...d, suggested: d.suggested + (ddp.unit === 'kg' ? 2.5 : 5) })} />
            </div>
            <p className="text-[11px] text-white/60">Gilt für alle Trainingstage mit dieser Übung.</p>
            <div className="flex gap-2">
              <button className="btn-ghost flex-1" onClick={() => setDdp(null)}>Später</button>
              <AsyncButton className={cls('flex-1', ddp.direction === 'up' ? 'btn-accent' : 'btn-primary')} onClick={applyChange}>
                {ddp.direction === 'up' ? 'Gewicht erhöhen' : 'Gewicht reduzieren'}
              </AsyncButton>
            </div>
          </div>
        </Modal>
      )}

      {/* Zusammenfassung */}
      {summary && (
        <Modal open onClose={finishAndGoHome} title="Training gespeichert">
          <div className="space-y-4">
            <p className="text-sm text-success flex items-center gap-2 -mt-2">
              <Icon name="check" size={18} /> Dein Training ist gespeichert. Alles Weitere hier ist freiwillig.
            </p>
            <div className="grid grid-cols-2 gap-3">
              <SumBox icon="bolt" v={`+${summary.xp}`} l="XP verdient" />
              <SumBox icon="medal" v={`Level ${summary.level}`} l="dein Level" />
              <SumBox icon="trophy" v={summary.weeks ? `${summary.weeks.thisWeek.done}/${summary.weeks.thisWeek.target}` : '–'} l="Trainings diese Woche" />
              <SumBox icon="dumbbell" v={`${fmtInt(summary.volume)} kg`} l="Volumen" />
            </div>
            {summary.weeks?.thisWeek.met && (
              <div className="rounded-2xl border border-accent/40 bg-accent/[0.12] p-3 flex items-center gap-3 animate-pop">
                <span className="w-11 h-11 rounded-full bg-accent text-on-accent grid place-items-center shrink-0 ring-4 ring-accent/20">
                  <Icon name="trophy" size={22} strokeWidth={2.2} />
                </span>
                <div>
                  <p className="font-bold font-display leading-snug">Wochenziel geschafft!</p>
                  <p className="text-sm text-white/75">
                    {summary.weeks.current > 1 ? `${summary.weeks.current} Wochen in Folge durchgezogen.` : 'Die Woche ist durchgezogen.'}
                  </p>
                </div>
              </div>
            )}
            {summary.corrected && (
              <p className="text-xs text-white/60">Das Training war länger offen – als Dauer zählt die Zeit bis zum letzten Satz.</p>
            )}
            {summary.badges.length > 0 && (
              <div>
                <p className="eyebrow mb-2">Neue Abzeichen</p>
                <div className="flex flex-wrap gap-2">
                  {summary.badges.map(b => (
                    <div key={b.code} className="bg-accent/15 border border-accent/30 rounded-xl px-3 py-2 text-sm animate-pop">
                      <span className="text-lg mr-1">{b.icon}</span>{b.name}
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="rounded-2xl bg-surface2 p-4">
              <p className="font-semibold mb-2 flex items-baseline justify-between gap-2">
                Wie war dein Training? <span className="text-xs font-medium text-white/50">optional</span>
              </p>
              <div className="flex justify-between gap-1 mb-3">
                {MOODS.map(m => (
                  <button key={m.v} onClick={() => setMood(m.v)} aria-pressed={mood === m.v} aria-label={m.l}
                    className={cls('flex-1 flex flex-col items-center gap-0.5 py-2 min-h-[56px] rounded-xl transition active:scale-90',
                      mood === m.v ? 'bg-primary/20 ring-2 ring-primary' : 'bg-white/5')}>
                    <span className="text-2xl">{m.e}</span>
                    <span className="text-[10px] text-white/60">{m.l}</span>
                  </button>
                ))}
              </div>
              <textarea className="input min-h-[64px]" value={diaryText} onChange={e => setDiaryText(e.target.value)}
                placeholder="Notiz (optional) – Gedanken, Schmerzen, Highlights …" aria-label="Notiz zum Training" />
            </div>

            {summary.tip && (
              <p className="text-sm text-white/80 flex gap-2"><Icon name="info" size={18} className="text-primary mt-0.5" /><span>{summary.tip}</span></p>
            )}
            <AsyncButton className="btn-primary w-full" onClick={finishAndGoHome} busyLabel="Speichern…">
              {mood || diaryText.trim() ? 'Bewertung speichern und schließen' : 'Fertig'}
            </AsyncButton>
          </div>
        </Modal>
      )}
    </div>
  )
}

function SumBox({ icon, v, l }: { icon: string; v: string; l: string }) {
  return (
    <div className="rounded-2xl bg-surface2 flex flex-col items-center py-3">
      <Icon name={icon} className="text-primary" />
      <span className="num text-xl mt-1"><Num>{v}</Num></span>
      <span className="text-xs text-white/60">{l}</span>
    </div>
  )
}

function LastHint({ row, unit }: { row: Row; unit: string }) {
  const lr = row.lastReps as number
  const lw = row.lastWeight
  const wTxt = lw != null ? `${fmtWeight(lw, unit)} × ` : ''
  if (row.reps == null) {
    return <p className="text-[11px] mt-1 px-1 text-white/60">Letztes Mal {wTxt}{lr} – mindestens {lr} halten</p>
  }
  if (row.reps > lr) return <p className="text-[11px] mt-1 px-1 text-success">Mehr als letztes Mal ({lr} → {row.reps})</p>
  if (row.reps === lr) return <p className="text-[11px] mt-1 px-1 text-success">Gehalten ({lr})</p>
  return <p className="text-[11px] mt-1 px-1 text-accent">Letztes Mal {wTxt}{lr} – noch {lr - row.reps} bis dahin</p>
}

function NumberStepper({ value, step, onChange, placeholder, label }:
  { value: number | null; step: number; onChange: (v: number | null) => void; placeholder?: string; label: string }) {
  const [draft, setDraft] = useState(numInput(value))
  const [focused, setFocused] = useState(false)
  useEffect(() => { if (!focused) setDraft(numInput(value)) }, [value, focused])
  return (
    <div className="flex items-stretch bg-bg rounded-xl overflow-hidden border border-white/10 h-12">
      <button className="w-10 shrink-0 grid place-items-center text-white/70 active:bg-white/10" aria-label={`${label} verringern`}
        onClick={() => onChange(Math.max(0, Math.round(((value ?? 0) - step) * 100) / 100))}><Icon name="minus" size={18} /></button>
      <input className="w-full min-w-0 bg-transparent text-center font-bold outline-none text-base tabular-nums"
        type="text" inputMode="decimal" value={draft} placeholder={placeholder ?? '0'} aria-label={label}
        onFocus={(e) => { setFocused(true); e.currentTarget.select() }}
        onBlur={() => { setFocused(false); onChange(parseNum(draft)) }}
        onChange={(e) => { setDraft(e.target.value); onChange(parseNum(e.target.value)) }} />
      <button className="w-10 shrink-0 grid place-items-center text-white/70 active:bg-white/10" aria-label={`${label} erhöhen`}
        onClick={() => onChange(Math.round(((value ?? 0) + step) * 100) / 100)}><Icon name="plus" size={18} /></button>
    </div>
  )
}
