import { ReactNode, useEffect, useState } from 'react'
import { NavLink, Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '../lib/auth'
import { getOpenSession } from '../lib/db'
import { loadLive, elapsedSec } from '../lib/liveSession'
import { openQuick } from '../lib/quick'
import { startSync, useOutboxCount } from '../lib/sync'
import { cls } from '../lib/utils'
import { Icon } from './icons'
import { toast } from './ui'
import QuickAdd from './QuickAdd'

// Eine Leiste unten: Heute · Training · ＋ · Essen · Körper.
// Unterbereiche liegen als Reiter oben auf der Seite, das Profil hinter dem
// Avatar auf „Heute".
const TRAINING_PATHS = ['/workout', '/plan', '/ausdauer', '/verlauf', '/stats']
const TRAINING_TABS = [
  { to: '/workout', label: 'Start' },
  { to: '/plan', label: 'Plan' },
  { to: '/ausdauer', label: 'Ausdauer' },
  { to: '/verlauf', label: 'Verlauf' },
  { to: '/stats', label: 'Statistik' }
]
const isTraining = (p: string) => TRAINING_PATHS.includes(p) || p.startsWith('/workout/')

// Offenes Krafttraining – eine Quelle für Navigation, Leiste und Seiten
export function useOpenSession() {
  const { profile } = useAuth()
  return useQuery({
    queryKey: ['open-session', profile?.id],
    enabled: !!profile,
    staleTime: 15_000,
    queryFn: () => getOpenSession(profile!.id)
  })
}

function useTick(active: boolean) {
  const [, setN] = useState(0)
  useEffect(() => {
    if (!active) return
    const id = window.setInterval(() => setN(n => n + 1), 1000)
    return () => clearInterval(id)
  }, [active])
}
const clock = (sec: number) => {
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`
}

// Schmale Leiste „Training läuft" auf allen Seiten – ein Tipp führt zurück
function RunningBar({ pathname }: { pathname: string }) {
  const { data: open } = useOpenSession()
  const nav = useNavigate()
  const live = pathname === '/ausdauer/live' ? null : loadLive()
  // Auf der Trainingsseite steht schon ein eigener Fortsetzen-Knopf – dort keine zweite Leiste
  const strength = open && !pathname.startsWith('/workout/run') && pathname !== '/workout' ? open : null
  useTick(!!strength || !!live)
  if (!strength && !live) return null
  const sec = strength ? Math.max(0, Math.floor((Date.now() - new Date(strength.started_at).getTime()) / 1000)) : elapsedSec(live!)
  // Vergessene Trainings (über 5 h) zeigen keine laufende Uhr – „Heute" fragt nach
  const stale = !!strength && sec > 5 * 3600
  return (
    <div className="fixed z-30 inset-x-0 above-nav px-3 pb-2 md:left-auto md:right-4 md:w-96 md:px-0 md:!pb-4 pointer-events-none">
      <button onClick={() => nav(strength ? `/workout/run/${strength.id}` : '/ausdauer/live')}
        className="pointer-events-auto w-full max-w-2xl mx-auto flex items-center gap-3 rounded-2xl bg-accent text-on-accent px-4 min-h-[48px] shadow-xl active:scale-[0.99] transition text-left">
        <Icon name={strength ? 'dumbbell' : 'heart'} size={20} />
        <span className="flex-1 min-w-0">
          <span className="block text-sm font-bold leading-tight truncate">
            {stale ? 'Training noch offen' : strength ? 'Training läuft' : live?.phase === 'paused' ? 'Ausdauer pausiert' : 'Ausdauer läuft'}
          </span>
          <span className="block text-xs opacity-80 truncate">{strength ? strength.day_title : live?.machine || 'Live-Training'}</span>
        </span>
        {!stale && <span className="num text-base">{clock(sec)}</span>}
        <Icon name="right" size={18} />
      </button>
    </div>
  )
}

function NavItem({ to, label, icon, active }: { to: string; label: string; icon: string; active: boolean }) {
  return (
    <NavLink to={to} aria-current={active ? 'page' : undefined}
      className={cls('flex flex-col items-center justify-center gap-1 h-full text-[11px] font-semibold transition',
        active ? 'text-primary' : 'text-white/60')}>
      <Icon name={icon} />
      {label}
    </NavLink>
  )
}

function MobileNav({ pathname, trainingTo, flat }: { pathname: string; trainingTo: string; flat?: boolean }) {
  return (
    <nav className="md:hidden fixed bottom-0 inset-x-0 z-40 bg-surface border-t border-white/10 pb-safe" aria-label="Hauptnavigation">
      <div className="grid grid-cols-5 items-center" style={{ height: 'calc(var(--nav-h) - 1px)' }}>
        <NavItem to="/" label="Heute" icon="home" active={pathname === '/'} />
        <NavItem to={trainingTo} label="Training" icon="dumbbell" active={isTraining(pathname)} />
        <button onClick={() => openQuick(pathname.startsWith('/gewicht') ? 'Gewicht' : pathname.startsWith('/kalorien') ? 'Kalorien' : null)}
          aria-label="Schnell eintragen"
          className={cls('justify-self-center rounded-full bg-primary text-on-primary grid place-items-center active:scale-90 transition',
            flat ? 'w-12 h-12' : 'w-14 h-14 -mt-6 shadow-lg shadow-black/30 ring-4 ring-bg')}>
          <Icon name="plus" size={26} strokeWidth={2.4} />
        </button>
        <NavItem to="/kalorien" label="Essen" icon="food" active={pathname.startsWith('/kalorien')} />
        <NavItem to="/gewicht" label="Körper" icon="scale" active={pathname.startsWith('/gewicht')} />
      </div>
    </nav>
  )
}

// Statuszeile: Einträge, die noch aufs Senden warten
function SyncNote() {
  const n = useOutboxCount()
  if (!n) return null
  return (
    <div className="flex items-center gap-2 text-xs text-accent bg-accent/10 border border-accent/25 rounded-xl px-3 py-2 mb-3" role="status">
      <Icon name="cloudOff" size={16} />
      {n === 1 ? '1 Eintrag wartet' : `${n} Einträge warten`} auf Verbindung – wird automatisch nachgesendet.
    </div>
  )
}

export default function Layout({ children }: { children: ReactNode }) {
  const { profile } = useAuth()
  const loc = useLocation()
  const qc = useQueryClient()
  const { data: open } = useOpenSession()
  const [params, setParams] = useSearchParams()

  // Warteschlange starten: nach dem Nachsenden die Ansichten auffrischen
  useEffect(() => {
    startSync(({ sent, dropped }) => {
      qc.invalidateQueries()
      if (sent) toast(sent === 1 ? 'Wartender Eintrag wurde nachgesendet' : `${sent} wartende Einträge wurden nachgesendet`)
      if (dropped) toast(`${dropped} Eintrag/Einträge konnten nicht gespeichert werden`, { kind: 'error' })
    })
  }, [qc])

  // Kurzbefehle vom Startbildschirm: /?neu=gewicht bzw. /?neu=kalorien
  useEffect(() => {
    const neu = params.get('neu')
    if (!neu) return
    openQuick(neu === 'gewicht' ? 'Gewicht' : 'Kalorien')
    params.delete('neu')
    setParams(params, { replace: true })
  }, [params, setParams])

  // Der Reiter „Training" führt bei laufendem Training direkt dorthin zurück
  const trainingTo = open ? `/workout/run/${open.id}` : '/workout'

  // Live-Ausdauer läuft fokussiert ohne Navigation drumherum
  if (loc.pathname === '/ausdauer/live') return <>{children}</>
  // Laufendes Krafttraining: eigene Seitenstruktur (Kopf, Pause-Leiste), Navigation bleibt
  if (loc.pathname.startsWith('/workout/run')) {
    return (
      <>
        {children}
        <MobileNav pathname={loc.pathname} trainingTo={trainingTo} flat />
        <QuickAdd />
      </>
    )
  }

  const showTrainingTabs = TRAINING_PATHS.includes(loc.pathname)
  const side = (to: string, label: string, icon: string, active: boolean) => (
    <NavLink key={to} to={to}
      className={cls('flex items-center gap-3 px-3 py-2.5 rounded-xl font-medium transition',
        active ? 'bg-primary/15 text-primary' : 'text-white/70 hover:bg-white/5')}>
      <Icon name={icon} /> {label}
    </NavLink>
  )

  return (
    <div className="min-h-full flex md:justify-center">
      {/* Desktop-Seitenleiste */}
      <aside className="hidden md:flex flex-col w-60 shrink-0 border-r border-white/5 p-4 gap-1 sticky top-0 h-screen">
        <div className="px-3 py-3 mb-2">
          <span className="font-bold font-display text-lg tracking-tight">Fitness</span>
        </div>
        {side('/', 'Heute', 'home', loc.pathname === '/')}
        {side(trainingTo, 'Training', 'dumbbell', isTraining(loc.pathname))}
        {isTraining(loc.pathname) && (
          <div className="ml-4 flex flex-col gap-0.5">
            {TRAINING_TABS.map(s => (
              <Link key={s.to} to={s.to}
                className={cls('px-3 py-1.5 rounded-lg text-sm', loc.pathname === s.to ? 'text-primary' : 'text-white/60 hover:text-white/80')}>
                {s.label}
              </Link>
            ))}
          </div>
        )}
        {side('/kalorien', 'Essen', 'food', loc.pathname.startsWith('/kalorien'))}
        {side('/gewicht', 'Körper', 'scale', loc.pathname.startsWith('/gewicht'))}
        {side('/profile', 'Profil', 'user', loc.pathname.startsWith('/profile'))}
        <button className="btn-primary mt-3" onClick={() => openQuick(null)}><Icon name="plus" size={18} /> Eintragen</button>
        <div className="mt-auto px-3 py-2 text-sm text-white/60">{profile?.display_name}</div>
      </aside>

      <div className="flex-1 max-w-2xl w-full page-pad">
        {showTrainingTabs && (
          <div className="md:hidden sticky top-0 z-20 bg-bg/95 backdrop-blur px-4 pt-safe">
            <div role="tablist" aria-label="Bereiche im Training" className="flex gap-1 py-2 overflow-x-auto">
              {TRAINING_TABS.map(s => (
                <Link key={s.to} to={s.to} role="tab" aria-selected={loc.pathname === s.to}
                  className={cls('flex-1 min-h-[40px] px-3 grid place-items-center rounded-xl text-sm font-semibold whitespace-nowrap transition',
                    loc.pathname === s.to ? 'bg-surface2 text-white' : 'text-white/60')}>
                  {s.label}
                </Link>
              ))}
            </div>
          </div>
        )}
        <main className={cls('px-4 md:pt-6', !showTrainingTabs && 'pt-safe')}>
          <SyncNote />
          {children}
        </main>
      </div>

      <RunningBar pathname={loc.pathname} />
      <MobileNav pathname={loc.pathname} trainingTo={trainingTo} />
      <QuickAdd />
    </div>
  )
}
