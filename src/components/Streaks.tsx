import { useEffect, useMemo, useState } from 'react'
import { Icon } from './icons'
import { cls } from '../lib/utils'
import { C } from '../lib/theme'
import {
  DayStreak, WeekStreak, DAY_MILESTONES, WEEK_MILESTONES, nextMilestone, isMilestone
} from '../lib/streaks'
import { Badge } from '../lib/types'
import { Num } from './motion'

const WD = ['S', 'M', 'D', 'M', 'D', 'F', 'S']
const dayLetter = (iso: string) => WD[new Date(iso + 'T12:00:00').getDay()]

// ISO-Kalenderwoche zum Montag einer Woche
function isoWeekNo(mondayIso: string) {
  const d = new Date(mondayIso + 'T12:00:00')
  d.setDate(d.getDate() + 3) // Donnerstag derselben Woche bestimmt das Jahr
  const jan4 = new Date(d.getFullYear(), 0, 4, 12)
  const firstThu = new Date(jan4)
  firstThu.setDate(jan4.getDate() - ((jan4.getDay() + 6) % 7) + 3)
  return 1 + Math.round((d.getTime() - firstThu.getTime()) / (7 * 86400000))
}

// Medaille: gefüllt = heute bzw. diese Woche geschafft, Rand = Serie läuft noch, grau = keine Serie
function Medal({ icon, state }: { icon: string; state: 'done' | 'open' | 'off' }) {
  return (
    <span className={cls('w-11 h-11 rounded-full grid place-items-center shrink-0 transition',
      state === 'done' && 'bg-accent text-on-accent ring-4 ring-accent/20 animate-pop',
      state === 'open' && 'border-2 border-accent text-accent',
      state === 'off' && 'bg-white/[0.07] text-white/35')}>
      <Icon name={icon} size={24} strokeWidth={2.2} />
    </span>
  )
}

function Status({ done, children }: { done: boolean; children: React.ReactNode }) {
  return (
    <p className={cls('text-xs font-semibold mt-2.5 flex items-center gap-1', done ? 'text-success' : 'text-accent')}>
      {done && <Icon name="check" size={14} strokeWidth={3} />}{children}
    </p>
  )
}

// Die zwei Serien auf der Startseite: tägliches Wiegen und durchgezogene Trainingswochen.
export function StreakCard({ weigh, weeks, onWeigh, onTrain }: {
  weigh: DayStreak; weeks: WeekStreak; onWeigh: () => void; onTrain: () => void
}) {
  const w = weeks.thisWeek
  return (
    <div className="card !p-0 overflow-hidden" data-testid="serien">
      <div className="grid grid-cols-2 divide-x divide-white/[0.07]">
        <button className="p-4 text-left active:bg-white/[0.04] transition" onClick={onWeigh}
          aria-label={`Wiege-Serie: ${weigh.current} Tage in Folge${weigh.doneToday ? ', heute erledigt' : ', heute noch offen'}`}>
          <div className="flex items-center gap-2.5">
            <Medal icon="flame" state={weigh.doneToday ? 'done' : weigh.alive ? 'open' : 'off'} />
            <div className="min-w-0">
              <p className={cls('num text-3xl leading-none', !weigh.alive && 'text-white/40')} data-testid="serie-wiegen"><Num>{weigh.current}</Num></p>
              <p className="text-[11px] text-white/60 mt-1 whitespace-nowrap">{weigh.current === 1 ? 'Tag gewogen' : 'Tage gewogen'}</p>
            </div>
          </div>
          <div className="flex justify-between mt-3.5" aria-hidden="true">
            {weigh.last7.map((d, i) => (
              <span key={d.day} className="flex flex-col items-center gap-1">
                <span className={cls('w-[17px] h-[17px] rounded-full grid place-items-center',
                  d.done ? 'bg-accent text-on-accent' : i === 6 ? 'border-2 border-dashed border-accent/70' : 'bg-white/[0.09]')}>
                  {d.done && <Icon name="check" size={10} strokeWidth={4} />}
                </span>
                <span className={cls('text-[9px] leading-none', i === 6 ? 'text-white/80 font-bold' : 'text-white/45')}>{dayLetter(d.day)}</span>
              </span>
            ))}
          </div>
          <Status done={weigh.doneToday}>
            {weigh.doneToday ? 'Heute erledigt' : weigh.alive ? 'Heute noch wiegen' : 'Heute neu starten'}
          </Status>
          <p className="text-[11px] text-white/50 mt-0.5">Bestwert {weigh.best} {weigh.best === 1 ? 'Tag' : 'Tage'}</p>
        </button>

        <button className="p-4 text-left active:bg-white/[0.04] transition" onClick={onTrain}
          aria-label={`Wochen-Serie: ${weeks.current} Wochen in Folge, diese Woche ${w.done} von ${w.target} Trainings`}>
          <div className="flex items-center gap-2.5">
            <Medal icon="trophy" state={w.met ? 'done' : weeks.current > 0 ? 'open' : 'off'} />
            <div className="min-w-0">
              <p className={cls('num text-3xl leading-none', weeks.current === 0 && 'text-white/40')} data-testid="serie-wochen"><Num>{weeks.current}</Num></p>
              <p className="text-[11px] text-white/60 mt-1 whitespace-nowrap">{weeks.current === 1 ? 'Woche in Folge' : 'Wochen in Folge'}</p>
            </div>
          </div>
          <div className="flex gap-1.5 mt-3.5" aria-hidden="true">
            {weeks.recent.map((wk, i) => {
              const last = i === weeks.recent.length - 1
              return (
                <span key={wk.weekStart} className="flex-1 flex flex-col items-center gap-1">
                  <span className={cls('w-full h-[17px] rounded-md overflow-hidden relative',
                    wk.met ? 'bg-accent' : last ? 'bg-white/[0.09] ring-1 ring-inset ring-accent/70' : 'bg-white/[0.09]')}>
                    {!wk.met && last && wk.done > 0 && (
                      <span className="absolute inset-y-0 left-0 bg-accent/70 animate-fill" style={{ width: `${Math.min(100, (wk.done / wk.target) * 100)}%` }} />
                    )}
                  </span>
                  <span className={cls('text-[9px] leading-none tabular-nums', last ? 'text-white/80 font-bold' : 'text-white/45')}>{isoWeekNo(wk.weekStart)}</span>
                </span>
              )
            })}
          </div>
          <Status done={w.met}>
            {w.met ? 'Woche geschafft' : `Diese Woche ${w.done}/${w.target}`}
          </Status>
          <p className="text-[11px] text-white/50 mt-0.5">Bestwert {weeks.best} {weeks.best === 1 ? 'Woche' : 'Wochen'}</p>
        </button>
      </div>
    </div>
  )
}

// ---------- Erfolge des Tages ----------

export type Win = { key: string; icon: string; emoji?: string; title: string; text: string }

export function buildWins(input: {
  today: string; weigh: DayStreak; weeks: WeekStreak; badgesToday: Badge[]
}): Win[] {
  const { today, weigh, weeks, badgesToday } = input
  const wins: Win[] = []
  if (weeks.reachedToday) {
    const n = weeks.current
    const next = nextMilestone(n, WEEK_MILESTONES)
    wins.push({
      key: `woche:${weeks.thisWeek.weekStart}`, icon: 'trophy',
      title: n > 1 ? `Wochenziel geschafft – ${n} Wochen in Folge!` : 'Wochenziel geschafft!',
      text: isMilestone(n, WEEK_MILESTONES) ? 'Meilenstein erreicht. Genau so entsteht Fortschritt.'
        : next ? `Noch ${next - n} ${next - n === 1 ? 'Woche' : 'Wochen'} bis zur ${next}-Wochen-Serie.` : 'Alle Trainings dieser Woche sind durchgezogen.'
    })
  }
  if (weigh.doneToday && isMilestone(weigh.current, DAY_MILESTONES)) {
    const n = weigh.current
    const next = nextMilestone(n, DAY_MILESTONES)
    wins.push({
      key: `wiegen:${today}`, icon: 'flame',
      title: `${n} Tage in Folge gewogen!`,
      text: next ? `Nächstes Ziel: ${next} Tage.` : 'Ein ganzes Jahr – beeindruckend.'
    })
  }
  for (const b of badgesToday) {
    wins.push({ key: `abzeichen:${b.code}`, icon: 'medal', emoji: b.icon, title: `Neues Abzeichen: ${b.name}`, text: b.description })
  }
  return wins
}
const SEEN_KEY = 'erfolge-v1'
type Seen = Record<string, 'gezeigt' | 'zu'>
function loadSeen(): Seen {
  try { return JSON.parse(localStorage.getItem(SEEN_KEY) || '{}') } catch { return {} }
}
function saveSeen(s: Seen) {
  try {
    const keys = Object.keys(s)
    const trimmed = keys.length > 60 ? Object.fromEntries(keys.slice(-40).map(k => [k, s[k]])) : s
    localStorage.setItem(SEEN_KEY, JSON.stringify(trimmed))
  } catch { /* privater Modus: dann eben ohne Merken */ }
}

// Banner mit Konfetti für alles, was heute erreicht wurde. Konfetti fällt einmal,
// das Banner bleibt bis zum Wegtippen stehen.
export function Celebration({ wins }: { wins: Win[] }) {
  const [seen, setSeen] = useState<Seen>(loadSeen)
  const open = wins.filter(w => seen[w.key] !== 'zu')
  const fresh = useMemo(() => open.some(w => !seen[w.key]), [open, seen])
  const [confetti, setConfetti] = useState(false)

  useEffect(() => {
    if (!fresh) return
    setConfetti(true)
    const next = { ...loadSeen() }
    for (const w of wins) if (!next[w.key]) next[w.key] = 'gezeigt'
    saveSeen(next)
    const t = window.setTimeout(() => { setConfetti(false); setSeen(next) }, 2600)
    return () => window.clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fresh])

  if (!open.length) return null
  const close = (key: string) => {
    const next: Seen = { ...loadSeen(), [key]: 'zu' }
    saveSeen(next); setSeen(next)
  }
  return (
    <div className="space-y-2" data-testid="erfolge">
      {open.map((w, i) => (
        <div key={w.key} role="status"
          className="relative overflow-hidden rounded-2xl border border-accent/40 bg-accent/[0.12] p-4 pr-11 flex items-center gap-3 animate-slideup">
          {confetti && i === 0 && <Confetti />}
          <span className="w-12 h-12 rounded-full bg-accent text-on-accent grid place-items-center shrink-0 text-2xl ring-4 ring-accent/20 animate-pop">
            {w.emoji ?? <Icon name={w.icon} size={24} strokeWidth={2.2} />}
          </span>
          <div className="min-w-0">
            <p className="font-bold font-display leading-snug">{w.title}</p>
            {w.text && <p className="text-sm text-white/75 mt-0.5 leading-snug">{w.text}</p>}
          </div>
          <button onClick={() => close(w.key)} aria-label="Hinweis schließen"
            className="absolute top-0 right-0 w-11 h-11 grid place-items-center text-white/60 active:scale-90 transition">
            <Icon name="x" size={18} />
          </button>
        </div>
      ))}
    </div>
  )
}

function Confetti() {
  const colors = [C.accent, C.primary, C.success, C.ink(0.7)]
  return (
    <span className="confetti" aria-hidden="true">
      {Array.from({ length: 22 }, (_, i) => (
        <i key={i} style={{
          left: `${(i * 37 + 11) % 100}%`,
          background: colors[i % colors.length],
          animationDelay: `${(i % 7) * 70}ms`,
          ['--dx' as string]: `${((i * 53) % 60) - 30}px`,
          ['--rot' as string]: `${((i * 97) % 540) + 180}deg`
        }} />
      ))}
    </span>
  )
}
