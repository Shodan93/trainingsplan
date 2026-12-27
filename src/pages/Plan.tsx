import { useEffect, useState, useCallback, useMemo } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useAuth } from '../lib/auth'
import {
  getPartners, getActivePlan, getDays, getDayExercises, createEmptyPlan, getKnownExercises,
  updatePlan, updateExercise, addExercise, deleteExercise, addDay, updateDay, deleteDay, reorderExercises, reorderDays
} from '../lib/db'
import { Plan, PlanDay, PlanExercise, Profile, MUSCLE_LABELS, MUSCLE_HEX } from '../lib/types'
import { PageSkeleton, Modal, Chip, EmptyState, IconButton, AsyncButton, confirmDialog, toast, toastError } from '../components/ui'
import { Icon } from '../components/icons'
import { fmtWeight, cls, parseNum, numInput, EFFORT, effortInfo } from '../lib/utils'
import { ExerciseHint, suggestExercises } from '../lib/exercises'
import {
  DndContext, closestCenter, PointerSensor, useSensor, useSensors, DragEndEvent
} from '@dnd-kit/core'
import { SortableContext, verticalListSortingStrategy, useSortable, arrayMove } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'

const GROUPS = Object.keys(MUSCLE_LABELS)

export default function PlanPage() {
  const { profile } = useAuth()
  const qc = useQueryClient()
  const invalidatePlanCaches = () => ['workout-picker', 'today'].forEach(k => qc.invalidateQueries({ queryKey: [k] }))
  const [people, setPeople] = useState<Profile[]>([])
  const [viewId, setViewId] = useState<string>('')
  const [plan, setPlan] = useState<Plan | null>(null)
  const [days, setDays] = useState<PlanDay[]>([])
  const [exByDay, setExByDay] = useState<Record<string, PlanExercise[]>>({})
  const [openDay, setOpenDay] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [edit, setEdit] = useState(false)
  const [editEx, setEditEx] = useState<PlanExercise | null>(null)
  const [showEx, setShowEx] = useState<PlanExercise | null>(null)
  const [editPlanMeta, setEditPlanMeta] = useState(false)
  const [editDay, setEditDay] = useState<PlanDay | null>(null)
  const [known, setKnown] = useState<ExerciseHint[]>([])

  const isOwn = viewId === profile?.id

  const load = useCallback(async (uid: string) => {
    setLoading(true)
    try {
      const pl = await getActivePlan(uid)
      setPlan(pl)
      if (pl) {
        const d = await getDays(pl.id)
        setDays(d)
        setOpenDay((cur) => cur && d.some(x => x.id === cur) ? cur : d[0]?.id ?? null)
        const ex = await getDayExercises(d.map(x => x.id))
        const grouped: Record<string, PlanExercise[]> = {}
        ex.forEach(e => { (grouped[e.plan_day_id] ??= []).push(e) })
        setExByDay(grouped)
      } else { setDays([]); setExByDay({}) }
    } catch (e) { toastError(e) }
    setLoading(false)
  }, [])

  useEffect(() => {
    if (!profile) return
    // Nur ich + verknüpfte Trainingspartner (Freundes-Code im Profil)
    getPartners(profile.id).then(ps => {
      setPeople([profile, ...ps])
      setViewId(profile.id)
    })
    getKnownExercises().then(setKnown).catch(() => {})
  }, [profile])

  useEffect(() => { if (viewId) load(viewId) }, [viewId, load])

  // Ziehen & Ablegen: Reihenfolge wird sofort gespeichert
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }))
  async function handleDragEnd(dayId: string, e: DragEndEvent) {
    const { active, over } = e
    if (!over || active.id === over.id) return
    const list = exByDay[dayId] ?? []
    const oldI = list.findIndex(x => x.id === active.id)
    const newI = list.findIndex(x => x.id === over.id)
    if (oldI < 0 || newI < 0) return
    const next = arrayMove(list, oldI, newI)
    setExByDay(prev => ({ ...prev, [dayId]: next }))
    try {
      await reorderExercises(next.map(x => x.id))
      invalidatePlanCaches()
    } catch (err) {
      toastError(err)
      setExByDay(prev => ({ ...prev, [dayId]: list }))
    }
  }
  async function moveDay(index: number, dir: -1 | 1) {
    const j = index + dir
    if (j < 0 || j >= days.length) return
    const next = arrayMove(days, index, j)
    setDays(next)
    try { await reorderDays(next.map(d => d.id)); invalidatePlanCaches() }
    catch (err) { toastError(err); setDays(days) }
  }

  if (loading && !plan) return <PageSkeleton rows={4} />

  return (
    <div className="space-y-4 py-2">
      <div className="flex items-center justify-between pt-2 gap-3">
        <h1 className="text-2xl font-bold font-display">Plan</h1>
        {isOwn && plan && (
          <button className={cls('btn-sm', edit ? 'btn-primary' : 'btn-ghost')} onClick={() => setEdit(e => !e)}>
            <Icon name={edit ? 'check' : 'pencil'} size={16} /> {edit ? 'Fertig' : 'Bearbeiten'}
          </button>
        )}
      </div>

      {/* Wessen Plan */}
      {people.length > 1 && (
        <div className="flex gap-1 bg-white/[0.06] rounded-2xl p-1">
          {people.map(p => (
            <button key={p.id} onClick={() => { setViewId(p.id); setEdit(false) }}
              className={cls('flex-1 min-h-[40px] rounded-xl text-sm font-semibold truncate px-2', viewId === p.id ? 'bg-surface2 text-white' : 'text-white/60')}>
              {p.id === profile?.id ? 'Mein Plan' : p.display_name}
            </button>
          ))}
        </div>
      )}

      {!plan ? (
        <EmptyState icon="note" title="Noch kein Plan"
          hint={isOwn ? 'Erstelle deinen Plan – danach fügst du Trainingstage und Übungen hinzu.' : 'Hier wurde noch kein Plan angelegt.'}>
          {isOwn && (
            <AsyncButton className="btn-primary" busyLabel="Wird angelegt…" onClick={async () => {
              if (!profile) return
              await createEmptyPlan(profile.id)
              await load(profile.id)
              setEdit(true)
            }}><Icon name="plus" size={18} /> Plan erstellen</AsyncButton>
          )}
        </EmptyState>
      ) : (
        <>
          {/* Plan-Info */}
          {(plan.progression_note || plan.medical_note || edit) && (
            <div className="card">
              <div className="flex items-center justify-between gap-2">
                <p className="eyebrow">{plan.name}</p>
                {isOwn && edit && <IconButton icon="pencil" label="Plan-Angaben bearbeiten" onClick={() => setEditPlanMeta(true)} className="-my-2 -mr-2" />}
              </div>
              {plan.progression_note && <p className="text-sm text-white/70 mt-2 leading-relaxed">{plan.progression_note}</p>}
              {plan.medical_note && (
                <div className="mt-3 text-sm bg-danger/10 border border-danger/25 rounded-xl p-3 text-danger leading-relaxed flex gap-2">
                  <Icon name="warn" size={18} className="mt-0.5" /><span>{plan.medical_note}</span>
                </div>
              )}
            </div>
          )}

          {/* Trainingstage */}
          {days.map((day, dayIndex) => {
            const list = exByDay[day.id] ?? []
            const isOpen = openDay === day.id
            return (
              <div key={day.id} className="card !p-0 overflow-hidden">
                <div className="flex items-center">
                  <button className="flex-1 min-w-0 flex items-center justify-between gap-3 p-4 text-left" onClick={() => setOpenDay(isOpen ? null : day.id)} aria-expanded={isOpen}>
                    <div className="min-w-0">
                      <p className="font-bold truncate">{day.weekday} · {day.title}</p>
                      <p className="text-xs text-white/60">{[day.effort, `${list.length} Übungen`].filter(Boolean).join(' · ')}</p>
                    </div>
                    <Icon name="down" size={18} className={cls('transition-transform text-white/60', isOpen && 'rotate-180')} />
                  </button>
                  {edit && isOwn && (
                    <div className="flex pr-1">
                      <IconButton icon="arrowUp" label="Tag nach oben" disabled={dayIndex === 0} onClick={() => moveDay(dayIndex, -1)} />
                      <IconButton icon="arrowDown" label="Tag nach unten" disabled={dayIndex === days.length - 1} onClick={() => moveDay(dayIndex, 1)} />
                    </div>
                  )}
                </div>
                {isOpen && (
                  <div className="px-3 pb-3 space-y-2">
                    {edit && isOwn ? (
                      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={(e) => handleDragEnd(day.id, e)}>
                        <SortableContext items={list.map(x => x.id)} strategy={verticalListSortingStrategy}>
                          {list.map(ex => <SortableExercise key={ex.id} ex={ex} onEdit={() => setEditEx(ex)} />)}
                        </SortableContext>
                      </DndContext>
                    ) : (
                      list.map(ex => <ExerciseRow key={ex.id} ex={ex} onOpen={() => setShowEx(ex)} />)
                    )}
                    {!list.length && !edit && <p className="text-sm text-white/60 px-1 py-2">Noch keine Übungen.</p>}
                    {edit && isOwn && (
                      <>
                        <button className="btn-ghost w-full text-sm" onClick={() => setEditEx({
                          id: '', plan_day_id: day.id, exercise_id: null, name: '', muscle_group: 'other',
                          color: '⚪', sets: 3, rep_min: 8, rep_max: 12, per_side: false, is_home: false,
                          is_warning: false, target_weight: null, unit: 'kg', cue: '', technique: '', effort_code: 'rir12', sort_order: list.length + 1
                        })}><Icon name="plus" size={16} /> Übung hinzufügen</button>
                        <div className="flex gap-2">
                          <button className="btn-ghost btn-sm flex-1" onClick={() => setEditDay(day)}><Icon name="pencil" size={14} /> Tag bearbeiten</button>
                          <AsyncButton className="btn-ghost btn-sm flex-1 !text-danger" onClick={async () => {
                            if (!await confirmDialog({ title: `„${day.title}" löschen?`, body: `Der Tag und seine ${list.length} Übungen werden aus dem Plan entfernt. Bereits absolvierte Trainings bleiben im Verlauf.`, confirm: 'Löschen', danger: true })) return
                            await deleteDay(day.id)
                            await load(viewId); invalidatePlanCaches()
                            toast('Trainingstag gelöscht')
                          }}><Icon name="trash" size={14} /> Tag löschen</AsyncButton>
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>
            )
          })}

          {edit && isOwn && (
            <button className="btn-ghost w-full" onClick={() => setEditDay({
              id: '', plan_id: plan.id, weekday: 'Mo', title: '', effort: '', sort_order: days.length + 1
            })}><Icon name="plus" size={18} /> Trainingstag hinzufügen</button>
          )}
          {!days.length && !edit && isOwn && (
            <EmptyState icon="calendar" title="Noch keine Trainingstage" hint="Tippe oben auf „Bearbeiten“, um deinen ersten Tag anzulegen." />
          )}
        </>
      )}

      {editEx && plan && (
        <ExerciseEditor ex={editEx} known={known} onClose={() => setEditEx(null)}
          onSaved={() => { setEditEx(null); load(viewId); invalidatePlanCaches() }} />
      )}
      {showEx && <ExerciseDetail ex={showEx} onClose={() => setShowEx(null)} />}
      {editPlanMeta && plan && (
        <PlanMetaEditor plan={plan} onClose={() => setEditPlanMeta(false)}
          onSaved={() => { setEditPlanMeta(false); load(viewId) }} />
      )}
      {editDay && (
        <DayEditor day={editDay} onClose={() => setEditDay(null)}
          onSaved={() => { setEditDay(null); load(viewId); invalidatePlanCaches() }} />
      )}
    </div>
  )
}

function SortableExercise({ ex, onEdit }: { ex: PlanExercise; onEdit: () => void }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: ex.id })
  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform), transition,
    opacity: isDragging ? 0.6 : 1, zIndex: isDragging ? 20 : undefined, position: 'relative'
  }
  return (
    <div ref={setNodeRef} style={style} className="bg-surface2 rounded-xl flex items-center">
      <button ref={setActivatorNodeRef} {...attributes} {...listeners}
        className="w-11 self-stretch grid place-items-center text-white/60 cursor-grab active:cursor-grabbing shrink-0"
        style={{ touchAction: 'none' }} aria-label={`${ex.name} verschieben`}><Icon name="grip" size={20} strokeWidth={2.6} /></button>
      <div className="flex-1 min-w-0 py-3">
        <p className="font-semibold truncate">{ex.name}</p>
        <p className="text-sm text-white/70">{ex.sets} × {ex.rep_min}–{ex.rep_max}{ex.target_weight != null && ` · ${fmtWeight(ex.target_weight, ex.unit)}`}</p>
      </div>
      <IconButton icon="pencil" label={`${ex.name} bearbeiten`} onClick={onEdit} />
    </div>
  )
}

function ExerciseRow({ ex, onOpen }: { ex: PlanExercise; onOpen: () => void }) {
  return (
    <button onClick={onOpen} className="w-full text-left bg-surface2 rounded-xl p-3 flex items-start gap-3 active:scale-[0.99] transition">
      <span className="w-1 self-stretch rounded-full shrink-0" style={{ background: MUSCLE_HEX[ex.muscle_group] ?? '#64748b' }} />
      <span className="flex-1 min-w-0">
        <span className="flex items-center gap-2 flex-wrap">
          <span className="font-semibold">{ex.name}</span>
          {ex.is_warning && <Chip className="!bg-danger/15 !text-danger">Hinweis</Chip>}
          {ex.is_home && <Chip>Zuhause</Chip>}
        </span>
        <span className="block text-sm text-white/70 mt-0.5">
          {ex.sets} × {ex.rep_min}–{ex.rep_max}{ex.per_side ? '/Seite' : ''}
          {ex.target_weight != null && <> · <b className="text-white">{fmtWeight(ex.target_weight, ex.unit)}</b></>}
          <span className="text-white/60"> · {effortInfo(ex.effort_code).label}</span>
        </span>
        {ex.cue && <span className="block text-xs text-white/60 mt-1 leading-snug line-clamp-2">{ex.cue}</span>}
      </span>
      {(ex.technique || ex.cue) && <Icon name="info" size={18} className="text-white/60 mt-0.5" />}
    </button>
  )
}

// Übung ansehen: Ausführung und Hinweise auch außerhalb des Trainings
function ExerciseDetail({ ex, onClose }: { ex: PlanExercise; onClose: () => void }) {
  const eff = effortInfo(ex.effort_code)
  return (
    <Modal open onClose={onClose} title={ex.name}>
      <div className="space-y-3 text-sm">
        <p className="text-white/80">
          {ex.sets} × {ex.rep_min}–{ex.rep_max}{ex.per_side ? ' pro Seite' : ''}{ex.target_weight != null && ` · ${fmtWeight(ex.target_weight, ex.unit)}`} · {MUSCLE_LABELS[ex.muscle_group] ?? ex.muscle_group}
        </p>
        <div className="rounded-xl bg-surface2 p-3">
          <p className="font-semibold">{eff.label}</p>
          <p className="text-white/70 mt-1 leading-relaxed">{eff.explain}</p>
        </div>
        {ex.cue && (
          <div className={cls('rounded-xl p-3 leading-relaxed', ex.is_warning ? 'bg-danger/10 border border-danger/25 text-danger' : 'bg-surface2 text-white/80')}>{ex.cue}</div>
        )}
        {ex.technique && (
          <div>
            <p className="eyebrow mb-1.5">Ausführung</p>
            <p className="text-white/80 leading-relaxed whitespace-pre-wrap">{ex.technique}</p>
          </div>
        )}
      </div>
    </Modal>
  )
}

function IntStepper({ label, value, onChange, min = 1, max = 99 }: { label: string; value: number; onChange: (v: number) => void; min?: number; max?: number }) {
  return (
    <div>
      <span className="label">{label}</span>
      <div className="flex items-stretch bg-surface2 border border-white/10 rounded-xl h-11 overflow-hidden">
        <button type="button" className="w-9 grid place-items-center text-white/70 active:bg-white/10" aria-label={`${label} verringern`} onClick={() => onChange(Math.max(min, value - 1))}><Icon name="minus" size={16} /></button>
        <span className="flex-1 grid place-items-center font-bold tabular-nums">{value}</span>
        <button type="button" className="w-9 grid place-items-center text-white/70 active:bg-white/10" aria-label={`${label} erhöhen`} onClick={() => onChange(Math.min(max, value + 1))}><Icon name="plus" size={16} /></button>
      </div>
    </div>
  )
}

function ExerciseEditor({ ex, known, onClose, onSaved }: { ex: PlanExercise; known: ExerciseHint[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<PlanExercise>(ex)
  const [weight, setWeight] = useState(numInput(ex.target_weight))
  const [more, setMore] = useState(!!(ex.cue || ex.technique || ex.per_side || ex.is_home || ex.is_warning))
  const [picked, setPicked] = useState(false)
  const isNew = !ex.id
  const set = (patch: Partial<PlanExercise>) => setF(p => ({ ...p, ...patch }))
  const hints = useMemo(() => picked ? [] : suggestExercises(f.name, known), [f.name, known, picked])
  const valid = f.name.trim().length > 0 && f.rep_min <= f.rep_max

  async function save() {
    if (!valid) return
    const payload = {
      plan_day_id: f.plan_day_id, name: f.name.trim(), muscle_group: f.muscle_group, color: f.color,
      sets: f.sets, rep_min: f.rep_min, rep_max: f.rep_max, per_side: f.per_side, is_home: f.is_home,
      is_warning: f.is_warning, target_weight: parseNum(weight), unit: f.unit, cue: f.cue,
      technique: f.technique, effort_code: f.effort_code || 'rir12', sort_order: f.sort_order
    }
    if (isNew) await addExercise(payload)
    else await updateExercise(f.id, payload)
    toast(isNew ? 'Übung hinzugefügt' : 'Übung gespeichert')
    onSaved()
  }

  return (
    <Modal open onClose={onClose} title={isNew ? 'Übung hinzufügen' : 'Übung bearbeiten'}>
      <div className="space-y-3">
        <div>
          <label className="label" htmlFor="pe-name">Name</label>
          <input id="pe-name" className="input" value={f.name} autoFocus={isNew} autoComplete="off" placeholder="z. B. Bankdrücken"
            onChange={e => { setPicked(false); set({ name: e.target.value }) }} />
          {hints.length > 0 && (
            <div className="mt-1.5 flex flex-wrap gap-1.5" aria-label="Vorschläge">
              {hints.map(h => (
                <button key={h.name} type="button" onClick={() => { set({ name: h.name, muscle_group: GROUPS.includes(h.muscle_group) ? h.muscle_group : f.muscle_group }); setPicked(true) }}
                  className="min-h-[36px] px-3 rounded-full bg-white/[0.08] text-sm active:scale-95 transition flex items-center gap-1.5">
                  <span className="w-1.5 h-1.5 rounded-full" style={{ background: MUSCLE_HEX[h.muscle_group] ?? '#64748b' }} />{h.name}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="grid grid-cols-3 gap-2">
          <IntStepper label="Sätze" value={f.sets} onChange={v => set({ sets: v })} max={12} />
          <IntStepper label="Wdh. von" value={f.rep_min} onChange={v => set({ rep_min: v, rep_max: Math.max(v, f.rep_max) })} />
          <IntStepper label="Wdh. bis" value={f.rep_max} onChange={v => set({ rep_max: v, rep_min: Math.min(v, f.rep_min) })} />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="label" htmlFor="pe-weight">Gewicht ({f.unit})</label>
            <input id="pe-weight" className="input" type="text" inputMode="decimal" value={weight} placeholder="ohne" onChange={e => setWeight(e.target.value)} />
          </div>
          <div>
            <label className="label" htmlFor="pe-group">Muskelgruppe</label>
            <select id="pe-group" className="input" value={f.muscle_group} onChange={e => set({ muscle_group: e.target.value })}>
              {GROUPS.map(g => <option key={g} value={g}>{MUSCLE_LABELS[g]}</option>)}
            </select>
          </div>
        </div>
        <div>
          <label className="label" htmlFor="pe-effort">Anstrengung</label>
          <select id="pe-effort" className="input" value={f.effort_code || 'rir12'} onChange={e => set({ effort_code: e.target.value })}>
            {Object.entries(EFFORT).map(([code, v]) => <option key={code} value={code}>{v.label}</option>)}
          </select>
        </div>

        {!more ? (
          <button className="text-sm text-white/60 underline underline-offset-4 min-h-[40px]" onClick={() => setMore(true)}>Hinweise, Ausführung und weitere Angaben</button>
        ) : (
          <>
            <div>
              <label className="label" htmlFor="pe-cue">Haltungshinweis</label>
              <textarea id="pe-cue" className="input min-h-[64px]" value={f.cue ?? ''} onChange={e => set({ cue: e.target.value })} />
            </div>
            <div>
              <label className="label" htmlFor="pe-tech">Ausführung im Detail</label>
              <textarea id="pe-tech" className="input min-h-[90px]" value={f.technique ?? ''} onChange={e => set({ technique: e.target.value })} placeholder="Schritt für Schritt …" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="label" htmlFor="pe-unit">Einheit</label>
                <select id="pe-unit" className="input" value={f.unit} onChange={e => set({ unit: e.target.value })}>
                  <option value="kg">kg</option><option value="lbs">lbs</option>
                </select>
              </div>
            </div>
            <div className="flex flex-wrap gap-x-5 gap-y-1">
              {([['per_side', 'Pro Seite'], ['is_home', 'Zuhause'], ['is_warning', 'Als Warnhinweis zeigen']] as const).map(([k, l]) => (
                <label key={k} className="flex items-center gap-2 text-sm min-h-[40px]">
                  <input type="checkbox" className="w-5 h-5 accent-primary" checked={f[k]} onChange={e => set({ [k]: e.target.checked })} /> {l}
                </label>
              ))}
            </div>
          </>
        )}

        <div className="flex gap-2 pt-1">
          {!isNew && (
            <AsyncButton className="btn-ghost !text-danger" aria-label="Übung löschen" onClick={async () => {
              if (!await confirmDialog({ title: `„${f.name}" aus dem Plan löschen?`, body: 'Bisherige Trainings mit dieser Übung bleiben im Verlauf.', confirm: 'Löschen', danger: true })) return
              await deleteExercise(f.id); toast('Übung gelöscht'); onSaved()
            }}><Icon name="trash" size={18} /></AsyncButton>
          )}
          <AsyncButton className="btn-primary flex-1" disabled={!valid} onClick={save} busyLabel="Speichern…">Speichern</AsyncButton>
        </div>
      </div>
    </Modal>
  )
}

function PlanMetaEditor({ plan, onClose, onSaved }: { plan: Plan; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(plan.name)
  const [prog, setProg] = useState(plan.progression_note ?? '')
  const [med, setMed] = useState(plan.medical_note ?? '')
  return (
    <Modal open onClose={onClose} title="Plan-Angaben">
      <div className="space-y-3">
        <div><label className="label" htmlFor="pm-name">Name</label><input id="pm-name" className="input" value={name} onChange={e => setName(e.target.value)} /></div>
        <div><label className="label" htmlFor="pm-prog">Hinweis zur Progression</label><textarea id="pm-prog" className="input min-h-[70px]" value={prog} onChange={e => setProg(e.target.value)} /></div>
        <div><label className="label" htmlFor="pm-med">Gesundheitlicher Hinweis</label><textarea id="pm-med" className="input min-h-[80px]" value={med} onChange={e => setMed(e.target.value)} /></div>
        <AsyncButton className="btn-primary w-full" disabled={!name.trim()} busyLabel="Speichern…" onClick={async () => {
          await updatePlan(plan.id, { name: name.trim(), progression_note: prog.trim() || null, medical_note: med.trim() || null }); onSaved()
        }}>Speichern</AsyncButton>
      </div>
    </Modal>
  )
}

function DayEditor({ day, onClose, onSaved }: { day: PlanDay; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState(day)
  const isNew = !day.id
  return (
    <Modal open onClose={onClose} title={isNew ? 'Trainingstag hinzufügen' : 'Trainingstag bearbeiten'}>
      <div className="space-y-3">
        <div>
          <span className="label">Wochentag</span>
          <div className="grid grid-cols-7 gap-1">
            {['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'].map(w => (
              <button key={w} type="button" onClick={() => setF({ ...f, weekday: w })} aria-pressed={f.weekday === w}
                className={cls('min-h-[44px] rounded-xl text-sm font-semibold', f.weekday === w ? 'bg-primary text-on-primary' : 'bg-white/[0.07] text-white/80')}>{w}</button>
            ))}
          </div>
        </div>
        <div><label className="label" htmlFor="d-title">Titel</label><input id="d-title" className="input" value={f.title} autoFocus={isNew} placeholder="z. B. Oberkörper" onChange={e => setF({ ...f, title: e.target.value })} /></div>
        <div><label className="label" htmlFor="d-effort">Belastung (optional)</label><input id="d-effort" className="input" value={f.effort ?? ''} onChange={e => setF({ ...f, effort: e.target.value })} placeholder="z. B. schwer" /></div>
        <AsyncButton className="btn-primary w-full" disabled={!f.title.trim()} busyLabel="Speichern…" onClick={async () => {
          if (isNew) await addDay({ plan_id: f.plan_id, weekday: f.weekday, title: f.title.trim(), effort: f.effort?.trim() || null, sort_order: f.sort_order })
          else await updateDay(f.id, { weekday: f.weekday, title: f.title.trim(), effort: f.effort?.trim() || null })
          onSaved()
        }}>Speichern</AsyncButton>
      </div>
    </Modal>
  )
}
