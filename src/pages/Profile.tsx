import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { useAuth } from '../lib/auth'
import {
  getSettings, updateSettings, getStats, getBadges, getUserBadges,
  getGoals, upsertGoal, deleteGoal,
  getWeeklyTarget, setWeeklyTargetCount, ensureWeeklyTarget,
  getSessions, updateSession, updateProfile,
  getPartners, addPartnerByCode, removePartner
} from '../lib/db'
import { Settings, UserStats, Badge, UserBadge, Goal, WorkoutSession } from '../lib/types'
import {
  Spinner, PageSkeleton, Modal, ProgressBar, TopTabs, Switch, IconButton, AsyncButton, EmptyState,
  confirmDialog, toast, toastError
} from '../components/ui'
import { Icon } from '../components/icons'
import { fmtDate, fmtNum, levelProgress, isoWeekStart, cls, MOODS, moodEmoji, parseNum, numInput } from '../lib/utils'
import { ensureNotifyPermission } from '../lib/notify'
import { LOOKS, useLook, motionOn, setMotion } from '../lib/theme'
import { C } from '../lib/theme'

const AVATARS = ['💪', '🏋️', '🔥', '🦾', '🏃', '🧗', '⚡', '🦁', '🐺', '🌟']
const TABS = ['Einstellungen', 'Erfolge', 'Ziele', 'Tagebuch'] as const
type Tab = typeof TABS[number]

export default function Profile() {
  const { profile, signOut, refreshProfile, session, updatePassword } = useAuth()
  const nav = useNavigate()
  const qc = useQueryClient()
  // Direktsprung von der Startseite: /profile?tab=erfolge
  const [tab, setTab] = useState<Tab>(() => new URLSearchParams(window.location.search).get('tab') === 'erfolge' ? 'Erfolge' : 'Einstellungen')
  const [stats, setStats] = useState<UserStats | null>(null)
  const [settings, setSettings] = useState<Settings | null>(null)
  const [badges, setBadges] = useState<Badge[]>([])
  const [earned, setEarned] = useState<UserBadge[]>([])
  const [loading, setLoading] = useState(true)
  const [weekTarget, setWeekTarget] = useState(4)
  const [avatarOpen, setAvatarOpen] = useState(false)

  useEffect(() => {
    if (!profile) return
    let alive = true
    ;(async () => {
      try {
        const ws = isoWeekStart()
        await ensureWeeklyTarget(profile.id, ws)
        const [st, se, b, ub, wt] = await Promise.all([
          getStats(profile.id), getSettings(profile.id), getBadges(), getUserBadges(profile.id), getWeeklyTarget(profile.id, ws)
        ])
        if (!alive) return
        setStats(st); setSettings(se); setBadges(b); setEarned(ub)
        if (wt) setWeekTarget(wt.target_workouts)
      } catch (e) { toastError(e) }
      if (alive) setLoading(false)
    })()
    return () => { alive = false }
  }, [profile])

  if (loading || !profile) return <PageSkeleton rows={4} />
  const earnedSet = new Set(earned.map(e => e.badge_code))
  const lp = stats ? levelProgress(stats.xp, stats.level) : { pct: 0, next: 0 }
  const invalidate = () => qc.invalidateQueries()

  return (
    <div className="space-y-4 py-2">
      <div className="flex items-center gap-1 pt-2">
        <IconButton icon="left" label="Zurück" onClick={() => (window.history.length > 1 ? nav(-1) : nav('/'))} className="-ml-2" />
        <h1 className="text-2xl font-bold font-display">Profil</h1>
      </div>

      <div className="card flex items-center gap-4">
        <button className="w-14 h-14 rounded-full bg-surface2 grid place-items-center text-3xl shrink-0 active:scale-90 transition"
          onClick={() => setAvatarOpen(true)} aria-label="Avatar ändern">{profile.avatar_emoji}</button>
        <div className="flex-1 min-w-0">
          <p className="text-lg font-bold font-display truncate">{profile.display_name}</p>
          <p className="text-xs text-white/60">Level {stats?.level ?? 1} · Serie {stats?.current_streak ?? 0} Tage · {stats?.total_workouts ?? 0} Trainings</p>
        </div>
      </div>

      <TopTabs items={TABS} value={tab} onChange={setTab} />

      {tab === 'Erfolge' && (
        <div className="card">
          <div className="flex items-baseline justify-between mb-2">
            <p className="font-bold text-sm">Level {stats?.level ?? 1}</p>
            <p className="text-xs text-white/60 tabular-nums">{stats?.xp ?? 0} / {lp.next} XP</p>
          </div>
          <ProgressBar pct={lp.pct} className="mb-4" />
          <p className="eyebrow mb-2">Abzeichen · {earnedSet.size} von {badges.length}</p>
          <div className="grid grid-cols-3 gap-2">
            {badges.map(b => {
              const has = earnedSet.has(b.code)
              return (
                <div key={b.code} className={cls('rounded-xl p-2.5 text-center border', has ? 'bg-primary/10 border-primary/30' : 'bg-white/[0.04] border-transparent')}>
                  <div className={cls('text-2xl mb-1 h-8 grid place-items-center', !has && 'text-white/60')}>{has ? b.icon : <Icon name="lock" size={18} />}</div>
                  <p className={cls('text-xs font-medium leading-tight', !has && 'text-white/60')}>{b.name}</p>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {tab === 'Ziele' && <GoalsTab uid={profile.id} />}
      {tab === 'Tagebuch' && <DiaryTab uid={profile.id} />}
      {tab === 'Einstellungen' && settings && (
        <div className="space-y-3">
          <LookCard />
          <SettingsCards uid={profile.id} settings={settings} weekTarget={weekTarget}
            onWeek={async (n) => { await setWeeklyTargetCount(profile.id, isoWeekStart(), n); setWeekTarget(n); invalidate() }}
            onChange={(s) => { setSettings(s); invalidate() }} displayName={profile.display_name}
            onName={async (name) => { await updateProfile(profile.id, { display_name: name }); await refreshProfile(); toast('Name geändert') }} />
          <PartnersCard uid={profile.id} myCode={profile.friend_code} />
          <AccountCard email={session?.user?.email ?? ''} onPassword={updatePassword} />
          <button className="w-full min-h-[48px] rounded-2xl border border-white/10 text-sm font-semibold text-white/80 flex items-center justify-center gap-2"
            onClick={async () => {
              if (await confirmDialog({ title: 'Abmelden?', body: 'Du brauchst danach wieder E-Mail und Passwort.', confirm: 'Abmelden' })) signOut()
            }}>
            <Icon name="logout" size={18} /> Abmelden
          </button>
        </div>
      )}

      {avatarOpen && (
        <Modal open onClose={() => setAvatarOpen(false)} title="Avatar wählen">
          <div className="grid grid-cols-5 gap-2">
            {AVATARS.map(a => (
              <button key={a} aria-pressed={profile.avatar_emoji === a}
                className={cls('aspect-square rounded-2xl text-3xl grid place-items-center active:scale-90 transition', profile.avatar_emoji === a ? 'bg-primary/20 ring-2 ring-primary' : 'bg-white/[0.06]')}
                onClick={async () => {
                  try { await updateProfile(profile.id, { avatar_emoji: a }); await refreshProfile(); setAvatarOpen(false) } catch (e) { toastError(e) }
                }}>{a}</button>
            ))}
          </div>
        </Modal>
      )}
    </div>
  )
}

// Farbwelt wählen – gilt für dieses Gerät
function LookCard() {
  const [look, setLook] = useLook()
  const [anim, setAnim] = useState(motionOn)
  return (
    <div className="card space-y-3">
      <p className="font-bold text-sm">Darstellung</p>
      <div className="grid grid-cols-2 gap-2">
        {LOOKS.map(l => (
          <button key={l.id} onClick={() => setLook(l.id)} aria-pressed={look === l.id}
            className={cls('rounded-2xl p-2.5 text-left border-2 transition active:scale-[0.98]', look === l.id ? 'border-primary' : 'border-white/10')}>
            <span className="flex h-10 rounded-lg overflow-hidden border border-black/10" aria-hidden="true">
              <span className="flex-1" style={{ background: l.bg }} />
              <span className="flex-1" style={{ background: l.surface }} />
              <span className="flex-1" style={{ background: l.primary }} />
            </span>
            <span className="block text-sm font-semibold mt-2 leading-tight">{l.name}</span>
            <span className="block text-[11px] text-white/60">{l.hint}</span>
          </button>
        ))}
      </div>
      <div className="flex items-center justify-between gap-3 pt-1">
        <div className="min-w-0">
          <p className="text-sm font-semibold">Animationen</p>
          <p className="text-xs text-white/60">Ringe und Balken füllen sich, Zahlen zählen hoch</p>
        </div>
        <Switch on={anim} onChange={v => { setMotion(v); setAnim(v) }} label="Animationen" />
      </div>
    </div>
  )
}

function GoalsTab({ uid }: { uid: string }) {
  const [goals, setGoals] = useState<Goal[]>([])
  const [loading, setLoading] = useState(true)
  const [edit, setEdit] = useState<Partial<Goal> | null>(null)
  const load = () => getGoals(uid).then(g => { setGoals(g); setLoading(false) }).catch(toastError)
  useEffect(() => { load() }, [uid]) // eslint-disable-line react-hooks/exhaustive-deps
  if (loading) return <Spinner />
  return (
    <div className="space-y-2">
      {!goals.length && <EmptyState icon="target" title="Noch keine Ziele" hint="Zum Beispiel „Bankdrücken 100 kg“ oder „Klimmzüge 10 am Stück“." />}
      {goals.map(g => {
        const pct = g.target_value != null && g.current_value != null && g.target_value !== 0
          ? (g.current_value / g.target_value) * 100 : null
        return (
          <div key={g.id} className="card flex items-center gap-2">
            <button className="flex-1 min-w-0 text-left" onClick={() => setEdit(g)}>
              <p className={cls('font-semibold flex items-center gap-2', g.achieved && 'text-success')}>
                {g.achieved && <Icon name="check" size={18} />}<span className="truncate">{g.title}</span>
              </p>
              {(g.current_value != null || g.target_value != null) && (
                <p className="text-xs text-white/60 tabular-nums">
                  {g.current_value != null ? fmtNum(g.current_value, g.current_value % 1 ? 1 : 0) : '–'} von {g.target_value != null ? fmtNum(g.target_value, g.target_value % 1 ? 1 : 0) : '–'} {g.unit}
                </p>
              )}
              {pct != null && !g.achieved && <ProgressBar className="mt-2 !h-1.5" pct={pct} color={C.success} />}
            </button>
            <IconButton icon={g.achieved ? 'undo' : 'check'} label={g.achieved ? 'Wieder öffnen' : 'Als erreicht markieren'} tone={g.achieved ? undefined : 'primary'}
              onClick={async () => { try { await upsertGoal({ ...g, achieved: !g.achieved }); load() } catch (e) { toastError(e) } }} />
          </div>
        )
      })}
      <button className="btn-ghost w-full" onClick={() => setEdit({ title: '', unit: 'kg' })}><Icon name="plus" size={18} /> Ziel hinzufügen</button>
      {edit && <GoalEditor uid={uid} goal={edit} onClose={() => setEdit(null)} onChanged={() => { setEdit(null); load() }} />}
    </div>
  )
}

function GoalEditor({ uid, goal, onClose, onChanged }: { uid: string; goal: Partial<Goal>; onClose: () => void; onChanged: () => void }) {
  const [title, setTitle] = useState(goal.title ?? '')
  const [cur, setCur] = useState(numInput(goal.current_value))
  const [target, setTarget] = useState(numInput(goal.target_value))
  const [unit, setUnit] = useState(goal.unit ?? '')
  const isNew = !goal.id
  return (
    <Modal open onClose={onClose} title={isNew ? 'Neues Ziel' : 'Ziel bearbeiten'}>
      <div className="space-y-3">
        <div><label className="label" htmlFor="g-title">Titel</label><input id="g-title" className="input" value={title} onChange={e => setTitle(e.target.value)} placeholder="z. B. Bankdrücken 100 kg" autoFocus={isNew} /></div>
        <div className="grid grid-cols-3 gap-2">
          <div><label className="label" htmlFor="g-cur">Aktuell</label><input id="g-cur" className="input" type="text" inputMode="decimal" value={cur} onChange={e => setCur(e.target.value)} /></div>
          <div><label className="label" htmlFor="g-target">Ziel</label><input id="g-target" className="input" type="text" inputMode="decimal" value={target} onChange={e => setTarget(e.target.value)} /></div>
          <div><label className="label" htmlFor="g-unit">Einheit</label><input id="g-unit" className="input" value={unit} onChange={e => setUnit(e.target.value)} placeholder="kg" /></div>
        </div>
        <div className="flex gap-2">
          {!isNew && (
            <AsyncButton className="btn-ghost !text-danger" aria-label="Ziel löschen" onClick={async () => {
              if (!await confirmDialog({ title: `„${goal.title}" löschen?`, confirm: 'Löschen', danger: true })) return
              await deleteGoal(goal.id!); toast('Ziel gelöscht'); onChanged()
            }}><Icon name="trash" size={18} /></AsyncButton>
          )}
          <AsyncButton className="btn-primary flex-1" disabled={!title.trim()} busyLabel="Speichern…" onClick={async () => {
            await upsertGoal({ ...(goal.id ? { id: goal.id } : {}), user_id: uid, title: title.trim(), current_value: parseNum(cur), target_value: parseNum(target), unit: unit.trim() || null, achieved: goal.achieved ?? false })
            onChanged()
          }}>Speichern</AsyncButton>
        </div>
      </div>
    </Modal>
  )
}

function MoodPicker({ value, onChange }: { value: number | null; onChange: (v: number | null) => void }) {
  return (
    <div className="flex justify-between gap-1">
      {MOODS.map(m => (
        <button key={m.v} onClick={() => onChange(value === m.v ? null : m.v)} aria-pressed={value === m.v} aria-label={m.l}
          className={cls('flex-1 flex flex-col items-center gap-0.5 py-2 min-h-[56px] rounded-xl transition active:scale-90',
            value === m.v ? 'bg-primary/20 ring-2 ring-primary' : 'bg-white/5')}>
          <span className="text-2xl">{m.e}</span>
          <span className="text-[10px] text-white/60">{m.l}</span>
        </button>
      ))}
    </div>
  )
}

// Tagebuch = Bewertung und Notiz deiner Trainings
function DiaryTab({ uid }: { uid: string }) {
  const [sessions, setSessions] = useState<WorkoutSession[]>([])
  const [editS, setEditS] = useState<WorkoutSession | null>(null)
  const [loading, setLoading] = useState(true)

  async function load() {
    try {
      const ss = await getSessions(uid, 300)
      setSessions(ss.filter(s => (s.notes && s.notes.trim()) || s.mood))
    } catch (e) { toastError(e) }
    setLoading(false)
  }
  useEffect(() => { load() }, [uid]) // eslint-disable-line react-hooks/exhaustive-deps

  if (loading) return <Spinner />

  return (
    <div className="space-y-2">
      {!sessions.length && (
        <EmptyState icon="note" title="Noch keine Einträge" hint="Bewertung und Notiz gibst du am Ende eines Trainings ein – sie erscheinen dann hier." />
      )}
      {sessions.map(s => (
        <button key={s.id} onClick={() => setEditS(s)} className="card w-full text-left active:scale-[0.99] transition flex gap-3 items-start">
          <div className="flex-1 min-w-0">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-semibold truncate">{s.day_title}</span>
              <span className="text-xs text-white/60 shrink-0">{fmtDate(s.completed_at ?? s.started_at)}</span>
            </div>
            {s.notes && <p className="text-sm text-white/80 whitespace-pre-wrap leading-relaxed mt-1">{s.notes}</p>}
          </div>
          {s.mood && <span className="text-2xl leading-none shrink-0">{moodEmoji(s.mood)}</span>}
        </button>
      ))}
      {editS && <TrainingEntryEditor session={editS} onClose={() => setEditS(null)} onSaved={() => { setEditS(null); load() }} />}
    </div>
  )
}

function TrainingEntryEditor({ session, onClose, onSaved }: { session: WorkoutSession; onClose: () => void; onSaved: () => void }) {
  const [notes, setNotes] = useState(session.notes ?? '')
  const [mood, setMood] = useState<number | null>(session.mood ?? null)
  return (
    <Modal open onClose={onClose} title="Eintrag bearbeiten">
      <div className="space-y-3">
        <p className="text-xs text-white/60">{session.day_title} · {fmtDate(session.completed_at ?? session.started_at)}</p>
        <div><span className="label">Bewertung</span><MoodPicker value={mood} onChange={setMood} /></div>
        <div><label className="label" htmlFor="d-notes">Notiz</label>
          <textarea id="d-notes" className="input min-h-[80px]" value={notes} onChange={e => setNotes(e.target.value)} /></div>
        <AsyncButton className="btn-primary w-full" busyLabel="Speichern…" onClick={async () => { await updateSession(session.id, { notes: notes.trim() || null, mood }); onSaved() }}>Speichern</AsyncButton>
      </div>
    </Modal>
  )
}

// Schieberegler, der erst beim Loslassen speichert (nicht bei jedem Pixel)
function CommitSlider({ label, value, min, max, step, format, onCommit }: {
  label: string; value: number; min: number; max: number; step: number; format: (v: number) => string; onCommit: (v: number) => void
}) {
  const [v, setV] = useState(value)
  useEffect(() => { setV(value) }, [value])
  const commit = () => { if (v !== value) onCommit(v) }
  return (
    <label className="block">
      <span className="flex items-baseline justify-between mb-1"><span className="text-sm font-semibold">{label}</span><span className="text-sm tabular-nums text-white/80">{format(v)}</span></span>
      <input type="range" min={min} max={max} step={step} className="w-full accent-primary h-10" value={v}
        onChange={e => setV(+e.target.value)} onPointerUp={commit} onKeyUp={commit} onBlur={commit} />
    </label>
  )
}

function SettingsCards({ uid, settings, onChange, weekTarget, onWeek, displayName, onName }: {
  uid: string; settings: Settings; onChange: (s: Settings) => void
  weekTarget: number; onWeek: (n: number) => Promise<void>
  displayName: string; onName: (n: string) => Promise<void>
}) {
  const [name, setName] = useState(displayName)
  const save = async (patch: Partial<Settings>) => {
    const before = settings
    onChange({ ...settings, ...patch })
    try { await updateSettings(uid, patch) } catch (e) { onChange(before); toastError(e) }
  }
  const year = new Date().getFullYear()
  return (
    <>
      <div className="card space-y-4">
        <p className="font-bold text-sm">Training</p>
        <CommitSlider label="Pause zwischen Sätzen" value={settings.default_rest_seconds} min={30} max={240} step={5}
          format={v => `${v} s`} onCommit={v => save({ default_rest_seconds: v })} />
        <CommitSlider label="Wochenziel" value={weekTarget} min={1} max={7} step={1}
          format={v => `${v} Trainings`} onCommit={v => { onWeek(v).catch(toastError) }} />
        <div className="space-y-1 pt-1">
          <ToggleRow icon="sound" label="Ton bei Timer und Sätzen" on={settings.sound_enabled} set={v => save({ sound_enabled: v })} />
          <ToggleRow icon="bolt" label="Vibration" on={settings.vibration_enabled} set={v => save({ vibration_enabled: v })} />
          <ToggleRow icon="bell" label="Mitteilung, wenn die Pause vorbei ist" on={settings.notifications_enabled} set={async v => {
            if (v && !await ensureNotifyPermission()) {
              toast('Bitte Mitteilungen erlauben. Auf dem iPhone muss die App dafür auf dem Home-Bildschirm installiert sein.', { kind: 'error', ms: 7000 })
              return
            }
            save({ notifications_enabled: v })
          }} />
        </div>
      </div>

      {/* Persönliche Daten – einzige Stelle; Basis für Kalorienziel, BMI und Prognosen */}
      <div className="card space-y-3">
        <p className="font-bold text-sm">Persönliche Daten</p>
        <div>
          <label className="label" htmlFor="p-name">Anzeigename</label>
          <div className="flex gap-2">
            <input id="p-name" className="input" value={name} onChange={e => setName(e.target.value)} />
            <AsyncButton className="btn-ghost shrink-0" disabled={!name.trim() || name.trim() === displayName} onClick={() => onName(name.trim())}>Ändern</AsyncButton>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <NumField label="Geburtsjahr" value={settings.birth_year} min={year - 100} max={year - 10} onSave={v => save({ birth_year: Math.round(v) })} />
          <NumField label="Größe (cm)" value={settings.height_cm != null ? Number(settings.height_cm) : null} min={120} max={230} onSave={v => save({ height_cm: v })} />
        </div>
        <div>
          <span className="label">Geschlecht (für die Kalorienformel)</span>
          <div className="flex gap-1.5">
            {[['m', 'Männlich'], ['f', 'Weiblich']].map(([v, l]) => (
              <button key={v} onClick={() => save({ sex: v })} aria-pressed={settings.sex === v}
                className={cls('flex-1 min-h-[44px] rounded-xl text-sm font-semibold', settings.sex === v ? 'bg-primary text-on-primary' : 'bg-white/[0.07]')}>{l}</button>
            ))}
          </div>
        </div>
        <p className="text-xs text-white/60">Zielgewicht und Kalorienziel stellst du unter „Essen“ → „Ziel“ ein.</p>
      </div>
    </>
  )
}

function AccountCard({ email, onPassword }: { email: string; onPassword: (pw: string) => Promise<{ error: string | null }> }) {
  const [pw, setPw] = useState('')
  return (
    <div className="card space-y-3">
      <p className="font-bold text-sm">Konto</p>
      <p className="text-sm text-white/70">Angemeldet als <span className="text-white">{email}</span></p>
      <div>
        <label className="label" htmlFor="new-pw">Neues Passwort</label>
        <div className="flex gap-2">
          <input id="new-pw" className="input" type="password" autoComplete="new-password" value={pw}
            onChange={e => setPw(e.target.value)} placeholder="mindestens 8 Zeichen" />
          <AsyncButton className="btn-ghost shrink-0" disabled={pw.length < 8} onClick={async () => {
            const { error } = await onPassword(pw)
            if (error) toast(`Passwort nicht geändert: ${error}`, { kind: 'error' })
            else { toast('Passwort geändert'); setPw('') }
          }}>Ändern</AsyncButton>
        </div>
      </div>
    </div>
  )
}

// Trainingspartner: verknüpfen per Freundes-Code – nur Partner sehen
// gegenseitig Plan, Serie und die Karte auf „Heute"
function PartnersCard({ uid, myCode }: { uid: string; myCode: string | null }) {
  const [partners, setPartners] = useState<{ id: string; display_name: string; avatar_emoji: string }[]>([])
  const [code, setCode] = useState('')
  const load = () => getPartners(uid).then(setPartners).catch(() => {})
  useEffect(() => { load() }, [uid]) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="card space-y-3">
      <p className="font-bold text-sm">Trainingspartner</p>
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-white/70">Dein Code: <span className="font-mono font-bold text-white tracking-wider">{myCode ?? '–'}</span></p>
        {myCode && (
          <button className="btn-ghost btn-sm" onClick={async () => {
            try { await navigator.clipboard.writeText(myCode); toast('Code kopiert') } catch { toast('Kopieren nicht möglich', { kind: 'error' }) }
          }}><Icon name="copy" size={14} /> Kopieren</button>
        )}
      </div>
      <p className="text-xs text-white/60">Wer deinen Code eingibt, sieht deinen Plan und deine Serie – und du seine.</p>
      {partners.map(p => (
        <div key={p.id} className="flex items-center justify-between gap-2">
          <span className="text-sm font-semibold">{p.avatar_emoji} {p.display_name}</span>
          <IconButton icon="x" label={`Verknüpfung mit ${p.display_name} lösen`} onClick={async () => {
            if (!await confirmDialog({ title: `Verknüpfung mit ${p.display_name} lösen?`, confirm: 'Lösen', danger: true })) return
            try { await removePartner(uid, p.id); load() } catch (e) { toastError(e) }
          }} />
        </div>
      ))}
      <div className="flex gap-2">
        <label className="sr-only" htmlFor="partner-code">Code des Partners</label>
        <input id="partner-code" className="input font-mono uppercase" value={code} placeholder="Code eingeben"
          onChange={e => setCode(e.target.value)} maxLength={6} autoCapitalize="characters" />
        <AsyncButton className="btn-ghost shrink-0" disabled={code.trim().length < 6} onClick={async () => {
          try { const p = await addPartnerByCode(uid, code); toast(`Mit ${p.display_name} verknüpft`); setCode(''); load() }
          catch (e) { toast((e as Error).message, { kind: 'error' }) }
        }}>Verknüpfen</AsyncButton>
      </div>
    </div>
  )
}

// Zahlenfeld: speichert beim Verlassen – nur geänderte Werte im plausiblen Bereich
function NumField({ label, value, onSave, min, max }: { label: string; value: number | null; onSave: (v: number) => void; min: number; max: number }) {
  const [draft, setDraft] = useState(numInput(value))
  const [bad, setBad] = useState(false)
  return (
    <div>
      <label className="label">{label}
        <input className={cls('input mt-1', bad && '!border-danger')} type="text" inputMode="decimal" value={draft} placeholder="–"
          onChange={e => { setDraft(e.target.value); setBad(false) }}
          onBlur={() => {
            const v = parseNum(draft)
            if (draft.trim() === '') { setDraft(numInput(value)); return }
            if (v == null || v < min || v > max) { setBad(true); return }
            if (v !== value) onSave(v)
          }} />
      </label>
      {bad && <p className="text-xs text-danger mt-1" role="alert">Bitte {min}–{max} eingeben.</p>}
    </div>
  )
}

function ToggleRow({ icon, label, on, set }: { icon: string; label: string; on: boolean; set: (v: boolean) => void }) {
  return (
    <div className="flex items-center justify-between gap-3 min-h-[44px]">
      <span className="text-sm flex items-center gap-2.5"><Icon name={icon} size={18} className="text-white/60" />{label}</span>
      <Switch on={on} onChange={set} label={label} />
    </div>
  )
}
