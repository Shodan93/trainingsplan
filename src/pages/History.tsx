import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '../lib/auth'
import {
  getSessions, setLogsForSessions, deleteSession,
  getSessionLogs, updateSetLogById, deleteSetLog, updateSession, recomputeSessionVolume, recomputeStats,
  getCardioSessions
} from '../lib/db'
import { WorkoutSession, SetLog, CardioSession } from '../lib/types'
import { Spinner, PageSkeleton, EmptyState, Modal, TopTabs, IconButton, AsyncButton, confirmDialog, toast } from '../components/ui'
import { Icon } from '../components/icons'
import CardioForm, { CardioEntryRow } from '../components/CardioForm'
import { fmtDate, fmtDuration, fmtInt, parseNum, numInput, MOODS, moodEmoji, cls } from '../lib/utils'
import { plausibleDuration } from '../lib/session'

const MODES = ['Kraft', 'Ausdauer'] as const

export default function History() {
  const { profile } = useAuth()
  const qc = useQueryClient()
  const [editSession, setEditSession] = useState<WorkoutSession | null>(null)
  const [mode, setMode] = useState<typeof MODES[number]>('Kraft')
  const [editCardio, setEditCardio] = useState<CardioSession | null>(null)

  const { data, isLoading } = useQuery({
    queryKey: ['history', profile?.id],
    enabled: !!profile,
    queryFn: async () => {
      const [ss, cardio] = await Promise.all([
        getSessions(profile!.id, 150),
        getCardioSessions(profile!.id, 300)
      ])
      const logs = await setLogsForSessions(ss.map(s => s.id))
      const c: Record<string, number> = {}
      logs.forEach(l => { c[l.session_id] = (c[l.session_id] ?? 0) + 1 })
      return { sessions: ss, counts: c, cardio }
    }
  })
  const sessions = data?.sessions ?? []
  const counts = data?.counts ?? {}
  const cardio = data?.cardio ?? []
  const refresh = () => ['history', 'stats', 'today', 'cardio'].forEach(k => qc.invalidateQueries({ queryKey: [k] }))

  if (isLoading) return <PageSkeleton rows={5} />

  return (
    <div className="space-y-4 py-2">
      <h1 className="text-2xl font-bold font-display pt-2">Verlauf</h1>
      <TopTabs items={MODES} value={mode} onChange={setMode} />

      {mode === 'Ausdauer' ? (
        !cardio.length ? (
          <EmptyState icon="run" title="Noch keine Ausdauer-Einheiten"
            hint="Trage Ausdauer im Reiter „Ausdauer“ ein – live, von Hand oder per Foto vom Gerätedisplay." />
        ) : (
          <div className="space-y-2">
            {cardio.map(s => <CardioEntryRow key={s.id} s={s} onClick={() => setEditCardio(s)} />)}
          </div>
        )
      ) : !sessions.length ? (
        <EmptyState icon="dumbbell" title="Noch keine Trainings" hint="Abgeschlossene Trainings erscheinen hier – mit Sätzen und Notiz." />
      ) : (
        <div className="space-y-2">
          {sessions.map(s => {
            const odd = s.duration_seconds != null && !plausibleDuration(s.duration_seconds) && s.duration_seconds > 0
            return (
              <button key={s.id} onClick={() => setEditSession(s)} className="card w-full text-left active:scale-[0.99] transition flex gap-3 items-start">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <p className="font-semibold truncate">{s.day_title ?? 'Training'}{s.is_deload && <span className="chip bg-white/10 text-white/70 ml-2">Deload</span>}</p>
                    <span className="text-xs text-white/60 shrink-0">{fmtDate(s.completed_at ?? s.started_at)}</span>
                  </div>
                  <p className="text-xs text-white/60 mt-0.5 tabular-nums">
                    {odd ? <span className="text-accent font-semibold">Dauer prüfen</span> : fmtDuration(s.duration_seconds)}
                    {' · '}{fmtInt(Number(s.total_volume))} kg · {counts[s.id] ?? 0} Sätze
                  </p>
                  {s.notes && <p className="text-xs text-white/70 mt-1 line-clamp-2">{s.notes}</p>}
                </div>
                {s.mood && <span className="text-2xl leading-none shrink-0" title="Bewertung">{moodEmoji(s.mood)}</span>}
              </button>
            )
          })}
        </div>
      )}
      {editSession && (
        <SessionEditor session={editSession} onClose={() => setEditSession(null)}
          onChanged={() => { setEditSession(null); refresh() }} />
      )}
      {editCardio && profile && (
        <CardioForm uid={profile.id} existing={editCardio}
          onClose={() => setEditCardio(null)}
          onSaved={() => { setEditCardio(null); refresh() }} />
      )}
    </div>
  )
}

function SessionEditor({ session, onClose, onChanged }:
  { session: WorkoutSession; onClose: () => void; onChanged: () => void }) {
  const [orig, setOrig] = useState<SetLog[]>([])
  const [logs, setLogs] = useState<SetLog[]>([])
  const [deleted, setDeleted] = useState<Set<string>>(new Set())
  const [notes, setNotes] = useState(session.notes ?? '')
  const [mood, setMood] = useState<number | null>(session.mood ?? null)
  const [minutes, setMinutes] = useState(session.duration_seconds ? numInput(Math.round(session.duration_seconds / 60)) : '')
  const [loading, setLoading] = useState(true)

  useEffect(() => { getSessionLogs(session.id).then(l => { setOrig(l); setLogs(l); setLoading(false) }) }, [session.id])

  const grouped = useMemo(() => {
    const m: Record<string, SetLog[]> = {}
    logs.forEach(l => { (m[l.exercise_name] ??= []).push(l) })
    return Object.entries(m)
  }, [logs])
  // Vorschlag bei unplausibler Dauer: Zeit bis zum letzten gespeicherten Satz
  const suggestMin = useMemo(() => {
    const times = orig.map(l => (l as SetLog & { created_at?: string }).created_at).filter(Boolean) as string[]
    if (!times.length) return null
    const last = Math.max(...times.map(t => new Date(t).getTime()))
    const min = Math.round((last - new Date(session.started_at).getTime()) / 60000) + 2
    return min >= 5 && min <= 240 ? min : null
  }, [orig, session.started_at])
  const odd = session.duration_seconds != null && session.duration_seconds > 0 && !plausibleDuration(session.duration_seconds)

  function patch(id: string, p: Partial<SetLog>) {
    setLogs(prev => prev.map(l => l.id === id ? { ...l, ...p } : l))
  }
  async function save() {
    const byId = new Map(orig.map(l => [l.id, l]))
    const jobs: Promise<unknown>[] = []
    logs.forEach(l => {
      if (deleted.has(l.id)) { jobs.push(deleteSetLog(l.id)); return }
      const o = byId.get(l.id)
      if (o && (o.weight !== l.weight || o.reps !== l.reps)) jobs.push(updateSetLogById(l.id, { weight: l.weight, reps: l.reps }))
    })
    await Promise.all(jobs)
    const min = parseNum(minutes)
    const sessionPatch: Partial<WorkoutSession> = { notes: notes.trim() || null, mood }
    if (min != null && min > 0 && Math.round(min * 60) !== session.duration_seconds) sessionPatch.duration_seconds = Math.round(min * 60)
    await updateSession(session.id, sessionPatch)
    if (jobs.length) { await recomputeSessionVolume(session.id); await recomputeStats(session.user_id) }
    toast('Training gespeichert')
    onChanged()
  }

  return (
    <Modal open onClose={onClose} title="Training bearbeiten">
      {loading ? <Spinner /> : (
        <div className="space-y-4">
          <p className="text-xs text-white/60">{session.day_title} · {fmtDate(session.completed_at ?? session.started_at)}</p>

          <div>
            <label className="label" htmlFor="dur">Dauer (Minuten)</label>
            <div className="flex gap-2">
              <input id="dur" className="input !w-28 text-center" type="text" inputMode="numeric" value={minutes} onChange={e => setMinutes(e.target.value)} />
              {odd && suggestMin != null && (
                <button className="btn-ghost text-sm flex-1" onClick={() => setMinutes(String(suggestMin))}>Bis zum letzten Satz: {suggestMin} min</button>
              )}
            </div>
            {odd && <p className="text-xs text-accent mt-1">Die gespeicherte Dauer ({fmtDuration(session.duration_seconds)}) wirkt zu lang – das Training blieb vermutlich offen.</p>}
          </div>

          {grouped.map(([name, sets]) => (
            <div key={name}>
              <p className="font-semibold text-sm mb-1.5">{name}</p>
              <div className="grid grid-cols-[1.5rem_1fr_1fr_2.75rem] gap-2 text-[11px] text-white/60 mb-1">
                <span /><span className="text-center">Gewicht</span><span className="text-center">Wdh.</span><span />
              </div>
              <div className="space-y-1.5">
                {[...sets].sort((a, b) => a.set_number - b.set_number).map(l => {
                  const del = deleted.has(l.id)
                  return (
                    <div key={l.id} className={cls('grid grid-cols-[1.5rem_1fr_1fr_2.75rem] gap-2 items-center', del && 'opacity-40')}>
                      <span className="text-center text-xs text-white/60">{l.set_number}</span>
                      <input className="input text-center" type="text" inputMode="decimal" defaultValue={numInput(l.weight)} disabled={del}
                        aria-label={`${name} Satz ${l.set_number} Gewicht`} onChange={e => patch(l.id, { weight: parseNum(e.target.value) })} />
                      <input className="input text-center" type="text" inputMode="numeric" defaultValue={numInput(l.reps)} disabled={del}
                        aria-label={`${name} Satz ${l.set_number} Wiederholungen`} onChange={e => patch(l.id, { reps: parseNum(e.target.value) })} />
                      <IconButton icon={del ? 'undo' : 'trash'} label={del ? 'Satz behalten' : 'Satz löschen'}
                        onClick={() => setDeleted(p => { const n = new Set(p); n.has(l.id) ? n.delete(l.id) : n.add(l.id); return n })} />
                    </div>
                  )
                })}
              </div>
            </div>
          ))}
          {!grouped.length && <p className="text-sm text-white/60">Keine Sätze gespeichert.</p>}
          {deleted.size > 0 && <p className="text-xs text-accent">{deleted.size} Satz/Sätze werden beim Speichern gelöscht.</p>}

          <div>
            <label className="label">Bewertung</label>
            <div className="flex justify-between gap-1">
              {MOODS.map(m => (
                <button key={m.v} onClick={() => setMood(mood === m.v ? null : m.v)} aria-pressed={mood === m.v} aria-label={m.l}
                  className={cls('flex-1 flex flex-col items-center gap-0.5 py-2 min-h-[56px] rounded-xl transition active:scale-90',
                    mood === m.v ? 'bg-primary/20 ring-2 ring-primary' : 'bg-white/5')}>
                  <span className="text-2xl">{m.e}</span>
                  <span className="text-[10px] text-white/60">{m.l}</span>
                </button>
              ))}
            </div>
          </div>
          <div>
            <label className="label" htmlFor="notes">Notiz</label>
            <textarea id="notes" className="input min-h-[70px]" value={notes} onChange={e => setNotes(e.target.value)} />
          </div>
          <div className="flex gap-2">
            <AsyncButton className="btn-ghost !text-danger" aria-label="Training löschen" onClick={async () => {
              if (!await confirmDialog({ title: 'Ganzes Training löschen?', body: 'Alle Sätze gehen verloren. Das lässt sich nicht rückgängig machen.', confirm: 'Löschen', danger: true })) return
              await deleteSession(session.id)
              await recomputeStats(session.user_id)
              toast('Training gelöscht')
              onChanged()
            }}><Icon name="trash" size={18} /></AsyncButton>
            <AsyncButton className="btn-primary flex-1" onClick={save} busyLabel="Speichern…">Speichern</AsyncButton>
          </div>
        </div>
      )}
    </Modal>
  )
}
