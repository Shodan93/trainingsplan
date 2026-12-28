import { loadWeighStreak } from '../lib/streakData'
import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '../lib/auth'
import {
  getWeightLogs, getCalorieLogs, getMeals, addWeightLog, updateWeightLog, deleteWeightLog,
  addCalorieLog, deleteCalorieLog
} from '../lib/db'
import { favorites, copyEntry, Favorite } from '../lib/nutrition'
import { closeQuick, useQuick, QuickTab } from '../lib/quick'
import { usePendingRows } from '../lib/sync'
import { CalorieLog, WeightLog } from '../lib/types'
import { cls, fmtNum, localDateISO, parseNum, todayISO, numInput } from '../lib/utils'
import { Modal, TopTabs, AsyncButton, toast } from './ui'
import { Icon } from './icons'

// Plus-Schnellzugriff: Gewicht und Kalorien von jeder Seite aus in zwei Taps.
// Gewicht ist mit dem letzten Wert vorbelegt (±0,1), häufige Lebensmittel sind
// ein Tipp. Scannen/Suchen/AI/Mahlzeiten führen in die Kalorien-Seite.
const TABS = ['Kalorien', 'Gewicht'] as const

export default function QuickAdd() {
  const { open, tab: wanted } = useQuick()
  if (!open) return null
  return <Sheet wanted={wanted} />
}

function Sheet({ wanted }: { wanted: QuickTab | null }) {
  const { profile } = useAuth()
  const qc = useQueryClient()
  const nav = useNavigate()
  const uid = profile?.id ?? ''
  const today = todayISO()

  const { data } = useQuery({
    queryKey: ['quick', uid],
    enabled: !!uid,
    staleTime: 30_000,
    queryFn: async () => {
      const since = localDateISO(new Date(Date.now() - 45 * 86400000))
      const [weights, logs, meals] = await Promise.all([getWeightLogs(uid, 5), getCalorieLogs(uid, since), getMeals(uid)])
      return { weights, logs, meals }
    }
  })
  const pendingW = usePendingRows<WeightLog>('weight_logs')
  const pendingC = usePendingRows<CalorieLog>('calorie_logs')
  const weights = useMemo(() => [...pendingW, ...(data?.weights ?? [])]
    .sort((a, b) => b.measured_at.localeCompare(a.measured_at)), [pendingW, data])
  const logs = useMemo(() => [...pendingC, ...(data?.logs ?? [])], [pendingC, data])

  const last = weights[0] ?? null
  const todayEntry = weights.find(w => localDateISO(new Date(w.measured_at)) === today) ?? null
  // Einmal am Tag zuerst das Gewicht: solange heute noch nicht gewogen wurde, öffnet der
  // Plus-Knopf „Gewicht" – danach immer „Kalorien". Ein gezielter Aufruf geht vor.
  const [tab, setTab] = useState<QuickTab>(wanted ?? (data && !todayEntry ? 'Gewicht' : 'Kalorien'))
  const [autoTab, setAutoTab] = useState(wanted == null)
  useEffect(() => {
    if (!autoTab || !data) return
    setAutoTab(false)
    setTab(todayEntry ? 'Kalorien' : 'Gewicht')
  }, [autoTab, data, todayEntry])

  const refresh = () => ['quick', 'calories', 'weight', 'today'].forEach(k => qc.invalidateQueries({ queryKey: [k] }))
  // replace: der Verlaufseintrag des Sheets wird zur Zielseite – so führt „Zurück" sauber zur Ausgangsseite
  const go = (to: string) => { closeQuick(); nav(to, { replace: true }) }

  const ACTIONS = [
    { icon: 'scan', label: 'Scannen', to: '/kalorien?add=scan' },
    { icon: 'search', label: 'Suchen', to: '/kalorien?add=search' },
    { icon: 'spark', label: 'AI', to: '/kalorien?add=ai' },
    { icon: 'food', label: 'Mahlzeit', to: '/kalorien?add=meals' }
  ]
  // Fester Fuß in Daumenhöhe: die vier Eintrags-Wege und der Wechsel Kalorien ⇄ Gewicht
  const footer = (
    <div className="space-y-2.5">
      {tab === 'Kalorien' && (
        <div className="grid grid-cols-4 gap-1.5">
          {ACTIONS.map(a => (
            <button key={a.label} onClick={() => go(a.to)}
              className="min-h-[54px] rounded-xl bg-white/[0.07] border border-white/10 flex flex-col items-center justify-center gap-1 text-[11px] font-semibold text-white/85 active:scale-95 transition">
              <Icon name={a.icon} size={20} className="text-primary" />
              {a.label}
            </button>
          ))}
        </div>
      )}
      <div role="tablist" aria-label="Was möchtest du eintragen?" className="grid grid-cols-2 gap-1.5 rounded-2xl bg-white/[0.07] p-1.5">
        {([['Kalorien', 'flame'], ['Gewicht', 'scale']] as const).map(([t, icon]) => (
          <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}
            className={cls('min-h-[50px] rounded-xl flex items-center justify-center gap-2 font-bold transition active:scale-[0.98]',
              tab === t ? 'bg-primary text-on-primary shadow-lg' : 'text-white/75')}>
            <Icon name={icon} size={20} strokeWidth={tab === t ? 2.4 : 2} />
            {t}
          </button>
        ))}
      </div>
    </div>
  )

  return (
    <Modal open onClose={closeQuick} title={tab === 'Gewicht' ? 'Gewicht eintragen' : 'Kalorien eintragen'} footer={footer}>
      {tab === 'Gewicht'
        ? <WeightPane uid={uid} last={last} todayEntry={todayEntry} onDone={() => { refresh(); closeQuick() }} />
        : <CaloriePane uid={uid} logs={logs} meals={data?.meals ?? []} today={today} loading={!data}
            onDone={() => { refresh(); closeQuick() }} go={go} />}
    </Modal>
  )
}

function WeightPane({ uid, last, todayEntry, onDone }: {
  uid: string; last: WeightLog | null; todayEntry: WeightLog | null; onDone: () => void
}) {
  const start = Number(todayEntry?.weight ?? last?.weight ?? 80)
  const [val, setVal] = useState(start)
  const [text, setText] = useState<string | null>(null)   // nur während des Tippens
  useEffect(() => { setVal(start) }, [start])
  const step = (d: number) => { setText(null); setVal(v => Math.round((v + d) * 10) / 10) }
  const current = text != null ? parseNum(text) : val
  const valid = current != null && current >= 20 && current <= 400
  const lastDay = last ? localDateISO(new Date(last.measured_at)) : null
  const lastLabel = !last ? null
    : lastDay === todayISO() ? 'heute'
    : lastDay === localDateISO(new Date(Date.now() - 86400000)) ? 'gestern'
    : new Date(last.measured_at).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' })

  async function save() {
    if (!valid || current == null) return
    const w = Math.round(current * 10) / 10
    if (todayEntry) {
      const before = Number(todayEntry.weight)
      await updateWeightLog(todayEntry.id, { weight: w })
      onDone()
      toast(`Heutiges Gewicht auf ${fmtNum(w)} kg geändert`, { undo: async () => { await updateWeightLog(todayEntry.id, { weight: before }); onDone() } })
    } else {
      const { row, queued } = await addWeightLog(uid, w)
      onDone()
      // Serie gleich mit zurückmelden (ohne Netz lässt sie sich nicht bestimmen – dann ohne)
      const streak = await loadWeighStreak(uid, [row.measured_at]).then(s => s.current).catch(() => 0)
      const serie = streak >= 2 ? ` · ${streak} Tage in Folge` : streak === 1 ? ' · Serie gestartet' : ''
      toast(queued ? `${fmtNum(w)} kg ohne Netz gespeichert – wird nachgesendet` : `${fmtNum(w)} kg eingetragen${serie}`,
        { undo: async () => { await deleteWeightLog(row.id); onDone() } })
    }
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-white/60 text-center">
        {last ? <>Letzter Eintrag: <b className="text-white/85">{fmtNum(Number(last.weight))} kg</b> · {lastLabel}</> : 'Dein erster Eintrag'}
      </p>
      <div className="grid grid-cols-[64px_1fr_64px] gap-2 items-center">
        <button className="btn-ghost !min-h-[64px] text-lg" onClick={() => step(-0.1)} aria-label="0,1 kg weniger">−0,1</button>
        <label className="block text-center">
          <span className="sr-only">Gewicht in kg</span>
          <input className="w-full bg-transparent text-center num text-5xl outline-none rounded-xl focus:ring-2 focus:ring-primary/40 py-1"
            type="text" inputMode="decimal" value={text ?? numInput(val)}
            onFocus={e => { setText(numInput(val)); e.currentTarget.select() }}
            onChange={e => setText(e.target.value)}
            onBlur={() => { const n = text != null ? parseNum(text) : null; if (n != null) setVal(Math.round(n * 10) / 10); setText(null) }} />
          <span className="text-sm text-white/60">kg</span>
        </label>
        <button className="btn-ghost !min-h-[64px] text-lg" onClick={() => step(0.1)} aria-label="0,1 kg mehr">+0,1</button>
      </div>
      <AsyncButton className="btn-primary w-full !min-h-[52px] text-base" disabled={!valid} onClick={save} busyLabel="Speichern…">
        <Icon name="check" size={20} /> {todayEntry ? 'Heutigen Wert ersetzen' : 'Speichern'}
      </AsyncButton>
    </div>
  )
}

function CaloriePane({ uid, logs, meals, today, loading, onDone, go }: {
  uid: string; logs: CalorieLog[]; meals: { id: string; name: string; kcal: number }[]; today: string; loading: boolean
  onDone: () => void; go: (to: string) => void
}) {
  const [kcal, setKcal] = useState('')
  const [label, setLabel] = useState('')
  const favs = useMemo(() => favorites(logs, today, 15), [logs, today])
  const yesterday = localDateISO(new Date(Date.now() - 86400000))
  const yLogs = useMemo(() => logs.filter(l => l.day === yesterday), [logs, yesterday])
  const hasToday = logs.some(l => l.day === today)
  const n = parseNum(kcal)

  async function undoAll(ids: string[]) {
    for (const id of ids) await deleteCalorieLog(id)
    onDone()
  }
  async function logNumber() {
    if (n == null || n <= 0) return
    const { row, queued } = await addCalorieLog({ user_id: uid, day: today, kcal: Math.round(n), label: label.trim() || null, source: 'manual' })
    onDone()
    toast(`${Math.round(n)} kcal ${queued ? 'ohne Netz gespeichert – wird nachgesendet' : 'eingetragen'}`, { undo: () => undoAll([row.id]) })
  }
  async function logFav(f: Favorite) {
    const { row, queued } = await addCalorieLog(copyEntry(f.sample, today))
    onDone()
    toast(`${f.name} · ${f.kcal} kcal ${queued ? 'gespeichert (wird nachgesendet)' : 'eingetragen'}`, { undo: () => undoAll([row.id]) })
  }
  async function copyYesterday() {
    const ids: string[] = []
    for (const l of [...yLogs].reverse()) ids.push((await addCalorieLog(copyEntry(l, today))).row.id)
    onDone()
    toast(`${ids.length} Einträge von gestern übernommen`, { undo: () => undoAll(ids) })
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-[7.5rem_1fr] gap-2">
        <div>
          <label className="label" htmlFor="q-kcal">Kalorien</label>
          <input id="q-kcal" className="input text-center num text-xl" type="text" inputMode="numeric" placeholder="kcal"
            value={kcal} onChange={e => setKcal(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="q-label">Bezeichnung (optional)</label>
          <input id="q-label" className="input" placeholder="z. B. Mittagessen" value={label} onChange={e => setLabel(e.target.value)} />
        </div>
      </div>
      <AsyncButton className="btn-primary w-full" disabled={n == null || n <= 0} onClick={logNumber} busyLabel="Speichern…">
        Eintragen
      </AsyncButton>

      {(favs.length > 0 || loading) && (
        <div>
          <p className="eyebrow mb-2">Zuletzt und häufig · ein Tipp trägt ein</p>
          <div className="space-y-1.5 max-h-[min(14.75rem,32vh)] overflow-y-auto overscroll-contain rounded-xl pr-0.5" data-testid="vorschlaege">
            {loading && !favs.length && <div className="h-12 rounded-xl bg-white/5 animate-pulse" />}
            {favs.map(f => (
              <AsyncButton key={f.key} onClick={() => logFav(f)}
                className="w-full min-h-[48px] shrink-0 flex items-center justify-between gap-3 rounded-xl bg-surface2 border border-white/[0.07] px-3.5 text-left active:scale-[0.99] transition disabled:opacity-50">
                <span className="min-w-0">
                  <span className="block text-sm font-semibold truncate">{f.name}</span>
                  {f.sample.amount_g ? <span className="block text-[11px] text-white/60">{f.sample.amount_g} g</span> : null}
                </span>
                <span className="text-sm text-white/70 tabular-nums shrink-0">{f.kcal} kcal</span>
              </AsyncButton>
            ))}
          </div>
        </div>
      )}

      {!hasToday && yLogs.length > 0 && (
        <AsyncButton className="btn-ghost w-full text-sm" onClick={copyYesterday} busyLabel="Übernehme…">
          <Icon name="copy" size={18} />
          Wie gestern: {yLogs.length} Einträge · {Math.round(yLogs.reduce((a, l) => a + Number(l.kcal), 0))} kcal
        </AsyncButton>
      )}

      {meals.length > 0 && (
        <div>
          <p className="eyebrow mb-2">Meine Mahlzeiten</p>
          <div className="flex gap-1.5 overflow-x-auto -mx-1 px-1 pb-1">
            {meals.slice(0, 8).map(m => (
              <button key={m.id} onClick={() => go(`/kalorien?meal=${m.id}`)}
                className="shrink-0 max-w-[11rem] min-h-[44px] rounded-xl bg-white/[0.07] px-3 text-left active:scale-95 transition">
                <span className="block text-sm font-semibold truncate">{m.name}</span>
                <span className="block text-[11px] text-white/60">{Math.round(Number(m.kcal))} kcal</span>
              </button>
            ))}
          </div>
        </div>
      )}

    </div>
  )
}
