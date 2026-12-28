import { supabase } from './supabase'
import { outbox } from './sync'
import { isNetworkError, uuid } from './utils'
import {
  Plan, PlanDay, PlanExercise, WorkoutSession, SetLog, Goal,
  BodyMeasurement, WeeklyTarget, UserStats, Badge, UserBadge,
  MotivationTip, Profile, Settings, WeightLog, CalorieLog, Meal, CardioSession
} from './types'

// ---- Grundbausteine ----
// Schreibzugriffe melden Fehler jetzt immer (früher wurden sie verschluckt)
function check(error: unknown) { if (error) throw error }

// Supabase liefert pro Abfrage höchstens 1000 Zeilen. Alles, was darüber
// wachsen kann (Sätze, Kalorien-Einträge), wird seitenweise geladen.
type Page<T> = PromiseLike<{ data: T[] | null; error: unknown }>
async function fetchAll<T>(page: (from: number, to: number) => Page<T>, size = 1000): Promise<T[]> {
  const out: T[] = []
  for (let from = 0; ; from += size) {
    const { data, error } = await page(from, from + size - 1)
    check(error)
    out.push(...(data ?? []))
    if (!data || data.length < size) break
  }
  return out
}
const chunks = <T,>(xs: T[], n: number) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n))

// Eintrag mit eigener ID anlegen. Ohne Netz landet er in der Warteschlange
// (queued = true) und wird später nachgesendet – doppelte Einträge sind durch
// die feste ID ausgeschlossen.
async function safeInsert<T extends { id: string }>(table: string, row: Partial<T>): Promise<{ row: T; queued: boolean }> {
  const full = { ...row, id: row.id ?? uuid() } as unknown as T
  try {
    const { error } = await supabase.from(table).upsert(full, { onConflict: 'id' })
    check(error)
    return { row: full, queued: false }
  } catch (e) {
    if (!isNetworkError(e)) throw e
    outbox.enqueue({ key: `${table}|${full.id}`, table, onConflict: 'id', row: full as unknown as Record<string, unknown> })
    return { row: full, queued: true }
  }
}

export type WorkoutBootstrap = {
  session: WorkoutSession
  settings: Settings | null
  current_logs: { plan_exercise_id: string | null; set_number: number; weight: number | null; reps: number | null; completed: boolean; is_failure: boolean }[]
  exercises: (PlanExercise & { last_sets: { set_number: number; weight: number | null; reps: number | null }[]; last_count: number; suggestion: { action: string; message: string; weight: number | null } })[]
}
export async function workoutBootstrap(sessionId: string): Promise<WorkoutBootstrap> {
  const { data, error } = await supabase.rpc('workout_bootstrap', { p_session_id: sessionId })
  check(error)
  return data as WorkoutBootstrap
}
export async function tipOfTheDay(): Promise<MotivationTip | null> {
  const { data } = await supabase.rpc('tip_of_the_day')
  return (data ?? null) as MotivationTip | null
}

// ---- Trainingspartner (verknüpft per Freundes-Code) ----
export async function getPartners(uid: string): Promise<Profile[]> {
  const { data: ps } = await supabase.from('partnerships').select('a,b')
  const ids = (ps ?? []).map(p => (p.a === uid ? p.b : p.a)).filter(id => id !== uid)
  if (!ids.length) return []
  const { data } = await supabase.from('profiles').select('*').in('id', ids)
  return (data ?? []) as Profile[]
}
export async function addPartnerByCode(uid: string, code: string): Promise<Profile> {
  const { data } = await supabase.from('profiles').select('*')
    .eq('friend_code', code.trim().toUpperCase()).maybeSingle()
  if (!data) throw new Error('Code nicht gefunden – bitte prüfen.')
  if (data.id === uid) throw new Error('Das ist dein eigener Code.')
  const [a, b] = [uid, data.id].sort()
  const { error } = await supabase.from('partnerships').insert({ a, b })
  if (error && !error.message.toLowerCase().includes('duplicate')) throw new Error(error.message)
  return data as Profile
}
export async function removePartner(uid: string, partnerId: string) {
  const [a, b] = [uid, partnerId].sort()
  const { error } = await supabase.from('partnerships').delete().eq('a', a).eq('b', b)
  check(error)
}
export async function updateProfile(uid: string, patch: Partial<Profile>) {
  const { error } = await supabase.from('profiles').update(patch).eq('id', uid)
  check(error)
}

export async function getSettings(uid: string): Promise<Settings | null> {
  const { data } = await supabase.from('settings').select('*').eq('user_id', uid).maybeSingle()
  return data as Settings | null
}
export async function updateSettings(uid: string, patch: Partial<Settings>) {
  const { error } = await supabase.from('settings').update(patch).eq('user_id', uid)
  check(error)
}

export async function getStats(uid: string): Promise<UserStats | null> {
  const { data } = await supabase.from('user_stats').select('*').eq('user_id', uid).maybeSingle()
  return data as UserStats | null
}
export async function recomputeStats(uid: string) {
  await supabase.rpc('recompute_user_stats', { p_uid: uid })
}
// Abgeschlossene Workouts in einer Woche (robust aus den Sessions, kein Counter)
export async function countCompletedSessionsInWeek(uid: string, weekStartISO: string): Promise<number> {
  // Wochengrenzen in LOKALER Zeit in Timestamps übersetzen (Mo 00:00 – Mo 00:00)
  const start = new Date(weekStartISO + 'T00:00:00')
  const end = new Date(start)
  end.setDate(end.getDate() + 7)
  const { count } = await supabase
    .from('workout_sessions')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', uid)
    .not('completed_at', 'is', null)
    .gte('completed_at', start.toISOString())
    .lt('completed_at', end.toISOString())
  return count ?? 0
}

export async function getActivePlan(uid: string): Promise<Plan | null> {
  const { data } = await supabase
    .from('plans').select('*')
    .eq('owner_id', uid).eq('is_active', true)
    .order('created_at', { ascending: false }).limit(1).maybeSingle()
  return data as Plan | null
}
export async function getDays(planId: string): Promise<PlanDay[]> {
  const { data } = await supabase.from('plan_days').select('*').eq('plan_id', planId).order('sort_order')
  return (data ?? []) as PlanDay[]
}
export async function getDayExercises(dayIds: string[]): Promise<PlanExercise[]> {
  if (!dayIds.length) return []
  const { data } = await supabase.from('plan_exercises').select('*').in('plan_day_id', dayIds).order('sort_order')
  return (data ?? []) as PlanExercise[]
}

// ---- Plan bearbeiten ----
// Leeren Plan anlegen (neue Nutzer) – wird direkt aktiv
export async function createEmptyPlan(uid: string, name = 'Mein Plan'): Promise<Plan> {
  await supabase.from('plans').update({ is_active: false }).eq('owner_id', uid)
  const { data, error } = await supabase.from('plans')
    .insert({ owner_id: uid, name, is_active: true }).select().single()
  check(error)
  return data as Plan
}
export async function updatePlan(id: string, patch: Partial<Plan>) {
  const { error } = await supabase.from('plans').update(patch).eq('id', id)
  check(error)
}
export async function updateExercise(id: string, patch: Partial<PlanExercise>) {
  const { error } = await supabase.from('plan_exercises').update(patch).eq('id', id)
  check(error)
}
export async function addExercise(ex: Partial<PlanExercise>) {
  const { data, error } = await supabase.from('plan_exercises').insert(ex).select().single()
  check(error)
  return data as PlanExercise
}
export async function deleteExercise(id: string) {
  const { error } = await supabase.from('plan_exercises').delete().eq('id', id)
  check(error)
}
// Reihenfolge speichern: sort_order anhand der übergebenen ID-Reihenfolge setzen
export async function reorderExercises(ids: string[]) {
  const res = await Promise.all(ids.map((id, i) =>
    supabase.from('plan_exercises').update({ sort_order: i + 1 }).eq('id', id)))
  res.forEach(r => check(r.error))
}
export async function reorderDays(ids: string[]) {
  const res = await Promise.all(ids.map((id, i) =>
    supabase.from('plan_days').update({ sort_order: i + 1 }).eq('id', id)))
  res.forEach(r => check(r.error))
}
export async function addDay(day: Partial<PlanDay>) {
  const { data, error } = await supabase.from('plan_days').insert(day).select().single()
  check(error)
  return data as PlanDay
}
export async function updateDay(id: string, patch: Partial<PlanDay>) {
  const { error } = await supabase.from('plan_days').update(patch).eq('id', id)
  check(error)
}
export async function deleteDay(id: string) {
  const { error } = await supabase.from('plan_days').delete().eq('id', id)
  check(error)
}
// Alle bisher genutzten Übungsnamen (für Vorschläge beim Anlegen)
export async function getKnownExercises(): Promise<{ name: string; muscle_group: string }[]> {
  // RLS liefert eigene Übungen und die der Trainingspartner
  const { data } = await supabase.from('plan_exercises').select('name, muscle_group').limit(800)
  const seen = new Map<string, { name: string; muscle_group: string }>()
  ;(data ?? []).forEach(e => { if (!seen.has(e.name.toLowerCase())) seen.set(e.name.toLowerCase(), { name: e.name, muscle_group: e.muscle_group }) })
  return [...seen.values()]
}

// ---- Trainings (Sessions) ----
export async function startSession(s: Partial<WorkoutSession>): Promise<WorkoutSession> {
  const { data, error } = await supabase.from('workout_sessions').insert(s).select().single()
  check(error)
  return data as WorkoutSession
}
// Satz sichern: erst ins Gerät (Warteschlange), dann senden. Wirft nie –
// ohne Netz bleibt der Satz liegen und wird automatisch nachgesendet.
const setKey = (l: Partial<SetLog>) => `set|${l.session_id}|${l.plan_exercise_id}|${l.set_number}`
export async function saveSetLog(log: Partial<SetLog>): Promise<void> {
  outbox.enqueue({ key: setKey(log), table: 'set_logs', onConflict: 'session_id,plan_exercise_id,set_number', row: log as Record<string, unknown> })
  await outbox.flush()
}
const pendingSets = (sessionId: string) => outbox.pending().filter(o => o.table === 'set_logs' && o.row.session_id === sessionId).length
export async function getSessionLogs(sessionId: string): Promise<SetLog[]> {
  const { data } = await supabase.from('set_logs').select('*').eq('session_id', sessionId).order('set_number')
  return (data ?? []) as SetLog[]
}
export async function finalizeSession(sessionId: string) {
  // Erst alle wartenden Sätze senden – sonst würde das Training ohne sie abgerechnet
  await outbox.flush()
  if (pendingSets(sessionId) > 0) throw new Error('Keine Verbindung – es warten noch Sätze aufs Speichern. Bitte gleich nochmal versuchen.')
  const { data, error } = await supabase.rpc('finalize_session', { p_session_id: sessionId })
  check(error)
  return data as { xp_earned: number; total_volume: number; sets: number; streak: number; level: number }
}
// Zeitpunkt des letzten gespeicherten Satzes (für die Dauer vergessener Trainings)
export async function lastSetTime(sessionId: string): Promise<string | null> {
  const { data } = await supabase.from('set_logs').select('created_at')
    .eq('session_id', sessionId).order('created_at', { ascending: false }).limit(1)
  return (data?.[0] as { created_at?: string } | undefined)?.created_at ?? null
}
export async function deleteSession(sessionId: string) {
  outbox.discard(o => o.table === 'set_logs' && o.row.session_id === sessionId)
  // Sätze ausdrücklich zuerst löschen – nicht darauf verlassen, dass die Datenbank sie mitnimmt
  check((await supabase.from('set_logs').delete().eq('session_id', sessionId)).error)
  // select(): nur so zeigt sich, ob wirklich etwas gelöscht wurde (sonst meldet der Server stillen Erfolg)
  const { data, error } = await supabase.from('workout_sessions').delete().eq('id', sessionId).select('id')
  check(error)
  if (!data?.length) {
    const { data: still } = await supabase.from('workout_sessions').select('id').eq('id', sessionId).maybeSingle()
    if (still) throw new Error('Das Training konnte nicht gelöscht werden.')
  }
}
export async function updateSession(sessionId: string, patch: Partial<WorkoutSession>) {
  const { error } = await supabase.from('workout_sessions').update(patch).eq('id', sessionId)
  check(error)
}
export async function updateSetLogById(id: string, patch: Partial<SetLog>) {
  const { error } = await supabase.from('set_logs').update(patch).eq('id', id)
  check(error)
}
export async function deleteSetLog(id: string) {
  const { error } = await supabase.from('set_logs').delete().eq('id', id)
  check(error)
}
// Recompute a session's total_volume from its completed set logs and persist it.
export async function recomputeSessionVolume(sessionId: string): Promise<number> {
  const logs = await getSessionLogs(sessionId)
  const vol = logs.filter(l => l.completed)
    .reduce((a, l) => a + (Number(l.weight) || 0) * (Number(l.reps) || 0), 0)
  const { error } = await supabase.from('workout_sessions').update({ total_volume: vol }).eq('id', sessionId)
  check(error)
  return vol
}
// DDP: neues Arbeitsgewicht – wirkt via RPC auf ALLE Tage mit derselben Übung (Carry-over)
export async function setExerciseTargetWeight(planExerciseId: string, weight: number) {
  const { error } = await supabase.rpc('set_exercise_weight', { p_plan_exercise_id: planExerciseId, p_weight: weight })
  check(error)
}
// Deload-Autoregulation: letztes Deload-Datum bzw. Programmstart
export async function getDeloadInfo(uid: string): Promise<{ lastDeload: string | null; firstSession: string | null }> {
  const [{ data: d }, { data: f }] = await Promise.all([
    supabase.from('workout_sessions').select('completed_at').eq('user_id', uid).eq('is_deload', true)
      .not('completed_at', 'is', null).order('completed_at', { ascending: false }).limit(1).maybeSingle(),
    supabase.from('workout_sessions').select('completed_at').eq('user_id', uid)
      .not('completed_at', 'is', null).order('completed_at', { ascending: true }).limit(1).maybeSingle()
  ])
  return { lastDeload: d?.completed_at ?? null, firstSession: f?.completed_at ?? null }
}
// Einzelnen Satz (nach Satznummer) aus dem laufenden Training entfernen
export async function deleteSetLogByNumber(sessionId: string, planExerciseId: string, setNumber: number) {
  outbox.discard(o => o.key === `set|${sessionId}|${planExerciseId}|${setNumber}`)
  const { error } = await supabase.from('set_logs').delete()
    .eq('session_id', sessionId).eq('plan_exercise_id', planExerciseId).eq('set_number', setNumber)
  check(error)
}
// Alle Logs einer Übung in der Session löschen (für Resync nach Satz-Löschung)
export async function deleteAllSetLogsForExercise(sessionId: string, planExerciseId: string) {
  outbox.discard(o => o.table === 'set_logs' && o.row.session_id === sessionId && o.row.plan_exercise_id === planExerciseId)
  const { error } = await supabase.from('set_logs').delete()
    .eq('session_id', sessionId).eq('plan_exercise_id', planExerciseId)
  check(error)
}
// Übungsnamen in den Logs der laufenden Session mit umbenennen
export async function renameSessionExercise(sessionId: string, planExerciseId: string, name: string) {
  const { error } = await supabase.from('set_logs').update({ exercise_name: name })
    .eq('session_id', sessionId).eq('plan_exercise_id', planExerciseId)
  check(error)
}
// Offenes (noch nicht beendetes) Training
export async function getOpenSession(uid: string): Promise<WorkoutSession | null> {
  const { data } = await supabase
    .from('workout_sessions').select('*')
    .eq('user_id', uid).is('completed_at', null)
    .order('started_at', { ascending: false }).limit(1).maybeSingle()
  return data as WorkoutSession | null
}
export async function getSessions(uid: string, limit = 50): Promise<WorkoutSession[]> {
  const { data } = await supabase
    .from('workout_sessions').select('*')
    .eq('user_id', uid).not('completed_at', 'is', null)
    .order('completed_at', { ascending: false }).limit(limit)
  return (data ?? []) as WorkoutSession[]
}

// ---- Ausdauer (Cardio pro Gerät) ----
export async function getCardioSessions(uid: string, limit = 500): Promise<CardioSession[]> {
  const { data } = await supabase.from('cardio_sessions').select('*')
    .eq('user_id', uid).order('performed_at', { ascending: false }).limit(limit)
  return (data ?? []) as CardioSession[]
}
export async function addCardioSession(s: Partial<CardioSession>): Promise<CardioSession> {
  const { data, error } = await supabase.from('cardio_sessions').insert(s).select().single()
  check(error)
  return data as CardioSession
}
export async function updateCardioSession(id: string, patch: Partial<CardioSession>) {
  const { error } = await supabase.from('cardio_sessions').update(patch).eq('id', id)
  check(error)
}
export async function deleteCardioSession(id: string) {
  const { error } = await supabase.from('cardio_sessions').delete().eq('id', id)
  check(error)
}

// Display-Foto → strukturierte Werte (Edge Function mit Claude Vision)
export type CardioOcrResult = {
  type: 'values'
  machine_guess?: string
  duration_seconds?: number
  calories?: number
  distance_km?: number
  floors?: number
  level?: number
  avg_watts?: number
  avg_hr?: number
  cadence?: number
  speed_kmh?: number
  incline_pct?: number
  note?: string
}
export async function cardioOcr(imageBase64: string, mediaType: string): Promise<CardioOcrResult> {
  const { data, error } = await supabase.functions.invoke('cardio-ocr', {
    body: { image: imageBase64, media_type: mediaType }
  })
  if (error) throw new Error('Scan fehlgeschlagen – bitte erneut versuchen oder manuell eintragen.')
  if (data?.error) throw new Error(String(data.error))
  return data as CardioOcrResult
}

// ---- Statistik ----
// Alle abgeschlossenen Sätze der angegebenen Trainings – in Blöcken und
// seitenweise, damit weder die URL-Länge noch die 1000-Zeilen-Grenze greift.
export async function setLogsForSessions(sessionIds: string[]): Promise<SetLog[]> {
  if (!sessionIds.length) return []
  const parts = await Promise.all(chunks(sessionIds, 40).map(ids =>
    fetchAll<SetLog>((from, to) => supabase.from('set_logs').select('*')
      .in('session_id', ids).eq('completed', true).order('id').range(from, to))))
  return parts.flat()
}

// ---- Ziele / Körpermaße ----
export async function getGoals(uid: string): Promise<Goal[]> {
  const { data } = await supabase.from('goals').select('*').eq('user_id', uid).order('created_at')
  return (data ?? []) as Goal[]
}
export async function upsertGoal(g: Partial<Goal>) {
  const { data, error } = await supabase.from('goals').upsert(g).select().single()
  check(error)
  return data as Goal
}
export async function deleteGoal(id: string) {
  const { error } = await supabase.from('goals').delete().eq('id', id)
  check(error)
}
export async function getMeasurements(uid: string): Promise<BodyMeasurement[]> {
  const { data } = await supabase.from('body_measurements').select('*').eq('user_id', uid).order('measured_at', { ascending: false }).limit(500)
  return (data ?? []) as BodyMeasurement[]
}
export async function addMeasurement(m: Partial<BodyMeasurement>) {
  const { data, error } = await supabase.from('body_measurements').upsert({ ...m, id: m.id ?? uuid() }).select().single()
  check(error)
  return data as BodyMeasurement
}
export async function deleteMeasurement(id: string) {
  const { error } = await supabase.from('body_measurements').delete().eq('id', id)
  check(error)
}

// ---- Wochenziel / Abzeichen ----
export async function getWeeklyTarget(uid: string, weekStart: string): Promise<WeeklyTarget | null> {
  const { data } = await supabase.from('weekly_targets').select('*').eq('user_id', uid).eq('week_start', weekStart).maybeSingle()
  return data as WeeklyTarget | null
}
export async function ensureWeeklyTarget(uid: string, weekStart: string, target = 4) {
  const existing = await getWeeklyTarget(uid, weekStart)
  if (existing) return existing
  const { data } = await supabase.from('weekly_targets').insert({ user_id: uid, week_start: weekStart, target_workouts: target }).select().single()
  return data as WeeklyTarget
}
export async function setWeeklyTargetCount(uid: string, weekStart: string, target: number) {
  const { error } = await supabase.from('weekly_targets').update({ target_workouts: target }).eq('user_id', uid).eq('week_start', weekStart)
  check(error)
}
// Alle Wochenziele ab einer Woche (für die Wochen-Serie)
export async function getWeeklyTargets(uid: string, sinceWeekStart: string): Promise<WeeklyTarget[]> {
  const { data } = await supabase.from('weekly_targets').select('*')
    .eq('user_id', uid).gte('week_start', sinceWeekStart).order('week_start', { ascending: false }).limit(200)
  return (data ?? []) as WeeklyTarget[]
}
// Abschlusszeiten der Trainings seit einem Zeitpunkt (für die Wochen-Serie)
export async function getCompletedSessionTimes(uid: string, sinceISO: string): Promise<string[]> {
  const { data } = await supabase.from('workout_sessions').select('completed_at')
    .eq('user_id', uid).not('completed_at', 'is', null).gte('completed_at', sinceISO)
    .order('completed_at', { ascending: false }).limit(1000)
  return ((data ?? []) as { completed_at: string }[]).map(r => r.completed_at)
}
// Messzeitpunkte der Gewichtseinträge (für die Wiege-Serie)
export async function getWeighTimes(uid: string, limit = 800): Promise<string[]> {
  const { data } = await supabase.from('weight_logs').select('measured_at')
    .eq('user_id', uid).order('measured_at', { ascending: false }).limit(limit)
  return ((data ?? []) as { measured_at: string }[]).map(r => r.measured_at)
}
export async function getBadges(): Promise<Badge[]> {
  const { data } = await supabase.from('badges').select('*').order('sort_order')
  return (data ?? []) as Badge[]
}
export async function getUserBadges(uid: string): Promise<UserBadge[]> {
  const { data } = await supabase.from('user_badges').select('*').eq('user_id', uid)
  return (data ?? []) as UserBadge[]
}
export async function awardBadge(uid: string, code: string) {
  await supabase.from('user_badges').upsert({ user_id: uid, badge_code: code }).select()
}

// ---- Gewicht ----
export async function getWeightLogs(uid: string, limit = 1000): Promise<WeightLog[]> {
  const { data } = await supabase.from('weight_logs').select('*')
    .eq('user_id', uid).order('measured_at', { ascending: false }).limit(limit)
  return (data ?? []) as WeightLog[]
}
export async function addWeightLog(uid: string, weight: number, measuredAt?: string, id?: string) {
  return safeInsert<WeightLog>('weight_logs', { id, user_id: uid, weight, measured_at: measuredAt ?? new Date().toISOString() })
}
export async function updateWeightLog(id: string, patch: { weight?: number; measured_at?: string }) {
  const { error } = await supabase.from('weight_logs').update(patch).eq('id', id)
  check(error)
}
export async function deleteWeightLog(id: string) {
  outbox.discard(o => o.key === `weight_logs|${id}`)
  const { error } = await supabase.from('weight_logs').delete().eq('id', id)
  check(error)
}

// ---- Kalorien ----
export async function getCalorieLogs(uid: string, sinceDay: string): Promise<CalorieLog[]> {
  return fetchAll<CalorieLog>((from, to) => supabase.from('calorie_logs').select('*')
    .eq('user_id', uid).gte('day', sinceDay)
    .order('logged_at', { ascending: false }).order('id').range(from, to))
}
export async function addCalorieLog(log: Partial<CalorieLog>) {
  return safeInsert<CalorieLog>('calorie_logs', { logged_at: new Date().toISOString(), ...log })
}
export async function deleteCalorieLog(id: string) {
  outbox.discard(o => o.key === `calorie_logs|${id}`)
  const { error } = await supabase.from('calorie_logs').delete().eq('id', id)
  check(error)
}
export async function updateCalorieLog(id: string, patch: Partial<CalorieLog>) {
  const { error } = await supabase.from('calorie_logs').update(patch).eq('id', id)
  check(error)
}

// ---- Mahlzeiten ----
export async function getMeals(uid: string): Promise<Meal[]> {
  const { data } = await supabase.from('meals').select('*')
    .eq('user_id', uid).order('created_at', { ascending: false })
  return (data ?? []) as Meal[]
}
export async function addMeal(meal: Partial<Meal>): Promise<Meal> {
  const { data, error } = await supabase.from('meals').insert(meal).select().single()
  check(error)
  return data as Meal
}
export async function deleteMeal(id: string) {
  const { error } = await supabase.from('meals').delete().eq('id', id)
  check(error)
}
// Auch Partner-Mahlzeiten lesbar (RLS erlaubt select für beide) – für geteilte Links
export async function getMealById(id: string): Promise<Meal | null> {
  const { data } = await supabase.from('meals').select('*').eq('id', id).maybeSingle()
  return (data as Meal) ?? null
}

// Echte Trainingslast für die Kalorienrechnung: Ø Dauer & Ø Volumen aus den
// letzten 28 Tagen plus geplante Frequenz aus dem aktiven Plan (Anzahl Plan-Tage)
export type TrainingLoad = {
  avgSessionMin: number | null
  avgTonnageKg: number | null
  observedPerWeek: number
  plannedPerWeek: number | null
}
export async function trainingLoad(uid: string): Promise<TrainingLoad> {
  const since = new Date(Date.now() - 28 * 86400000).toISOString()
  const [{ data: sessions }, plan] = await Promise.all([
    supabase.from('workout_sessions')
      .select('duration_seconds,total_volume')
      .eq('user_id', uid).not('completed_at', 'is', null).gte('completed_at', since),
    getActivePlan(uid)
  ])
  const ss = (sessions ?? []).filter(s => (s.duration_seconds ?? 0) > 0 || Number(s.total_volume) > 0)
  const avg = (xs: number[]) => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null
  // Plausibilität: offen liegen gelassene Sessions (z. B. 25 h) nicht mitzählen
  const durs = ss.map(s => (s.duration_seconds ?? 0) / 60).filter(v => v >= 15 && v <= 240)
  const tons = ss.map(s => Number(s.total_volume) || 0).filter(v => v > 0)
  let plannedPerWeek: number | null = null
  if (plan) {
    const { count } = await supabase.from('plan_days')
      .select('id', { count: 'exact', head: true }).eq('plan_id', plan.id)
    plannedPerWeek = count ?? null
  }
  return {
    avgSessionMin: avg(durs) ? Math.round(avg(durs)!) : null,
    avgTonnageKg: avg(tons) ? Math.round(avg(tons)!) : null,
    observedPerWeek: Math.round(((sessions?.length ?? 0) / 4) * 10) / 10,
    plannedPerWeek
  }
}
