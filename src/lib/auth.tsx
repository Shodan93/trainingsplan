import { useNavigate } from 'react-router-dom'
import { createContext, useContext, useEffect, useState, ReactNode } from 'react'
import { Session } from '@supabase/supabase-js'
import { supabase } from './supabase'
import { Profile } from './types'

type AuthCtx = {
  session: Session | null
  profile: Profile | null
  loading: boolean
  authLink: AuthLink
  signIn: (email: string, password: string) => Promise<{ error: string | null }>
  signUp: (email: string, password: string, name: string) => Promise<{ error: string | null; needsConfirm: boolean }>
  resetPassword: (email: string) => Promise<{ error: string | null }>
  updatePassword: (password: string) => Promise<{ error: string | null }>
  signOut: () => Promise<void>
  refreshProfile: () => Promise<void>
}

const Ctx = createContext<AuthCtx>(null as unknown as AuthCtx)

export type AuthLink = { recovery: boolean; error: string | null }

// Links aus E-Mails (Passwort zurücksetzen, Registrierung bestätigen) selbst auswerten.
// Der Client liest die Adresse bewusst nicht automatisch (detectSessionInUrl: false) –
// ohne diesen Schritt meldete der Reset-Link deshalb nie an und galt immer als „abgelaufen".
let linkOnce: Promise<AuthLink> | null = null
function consumeAuthLink(): Promise<AuthLink> {
  linkOnce ??= (async () => {
    const hash = new URLSearchParams(location.hash.replace(/^#/, ''))
    const query = new URLSearchParams(location.search)
    const get = (k: string) => hash.get(k) ?? query.get(k)
    const type = get('type')
    const code = query.get('code')
    const tokenHash = get('token_hash')
    const access = hash.get('access_token')
    const refresh = hash.get('refresh_token')
    const failed = get('error_description') ?? get('error')
    if (!failed && !code && !tokenHash && !(access && refresh)) return { recovery: false, error: null }

    const recovery = type === 'recovery' || location.pathname === '/reset'
    let error: string | null = null
    try {
      if (failed) error = failed
      else if (access && refresh) error = (await supabase.auth.setSession({ access_token: access, refresh_token: refresh })).error?.message ?? null
      else if (tokenHash) error = (await supabase.auth.verifyOtp({ token_hash: tokenHash, type: (type ?? 'recovery') as 'recovery' | 'signup' | 'magiclink' | 'email' })).error?.message ?? null
      else if (code) error = (await supabase.auth.exchangeCodeForSession(code)).error?.message ?? null
    } catch (e) {
      error = e instanceof Error ? e.message : String(e)
    }
    // Tokens nicht in der Adresszeile stehen lassen
    history.replaceState(history.state, '', location.pathname)
    return { recovery, error }
  })()
  return linkOnce
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [profile, setProfile] = useState<Profile | null>(null)
  const [loading, setLoading] = useState(true)
  const [authLink, setAuthLink] = useState<AuthLink>({ recovery: false, error: null })
  const nav = useNavigate()

  // WICHTIG: Im onAuthStateChange-Callback NIEMALS Supabase-Queries awaiten –
  // der Client hält dabei einen internen Lock und die Query wartet ewig
  // darauf (Deadlock; genau das war der "Initial-Load hängt"-Bug).
  useEffect(() => {
    let mounted = true
    // Erst einen Link aus einer E-Mail auswerten (legt die Sitzung an), dann die Sitzung lesen
    consumeAuthLink().then(async link => {
      const { data } = await supabase.auth.getSession()
      if (!mounted) return
      setAuthLink(link)
      setSession(data.session)
      setLoading(false)
      // Reset-Link, der auf der Startseite statt auf /reset gelandet ist → dorthin weiterleiten
      if (link.recovery && location.pathname !== '/reset') nav('/reset', { replace: true })
    })
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => {
      setSession(s)
      setLoading(false)
    })
    return () => { mounted = false; sub.subscription.unsubscribe() }
  }, [])

  // Profil separat vom Auth-Callback laden. Kleiner Retry, weil der
  // handle_new_user-Trigger direkt nach der Registrierung noch schreiben kann.
  const uid = session?.user?.id ?? null
  useEffect(() => {
    if (!uid) { setProfile(null); return }
    let cancelled = false
    const load = async (attempt = 0) => {
      const { data } = await supabase.from('profiles').select('*').eq('id', uid).maybeSingle()
      if (cancelled) return
      if (data) setProfile(data as Profile)
      else if (attempt < 4) setTimeout(() => load(attempt + 1), 700)
    }
    load()
    return () => { cancelled = true }
  }, [uid])

  const signIn = async (email: string, password: string) => {
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password })
    return { error: error ? error.message : null }
  }

  const signUp = async (email: string, password: string, name: string) => {
    const { data, error } = await supabase.auth.signUp({
      email: email.trim(), password,
      options: { data: { display_name: name.trim() || email.trim().split('@')[0] } }
    })
    if (error) return { error: error.message, needsConfirm: false }
    // Ohne Session heißt: E-Mail-Bestätigung ist aktiv
    return { error: null, needsConfirm: !data.session }
  }

  const resetPassword = async (email: string) => {
    const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
      redirectTo: `${location.origin}/reset`
    })
    return { error: error ? error.message : null }
  }

  const updatePassword = async (password: string) => {
    const { error } = await supabase.auth.updateUser({ password })
    return { error: error ? error.message : null }
  }

  const signOut = async () => {
    await supabase.auth.signOut()
    setProfile(null)
  }

  const refreshProfile = async () => {
    if (!uid) return
    const { data } = await supabase.from('profiles').select('*').eq('id', uid).maybeSingle()
    if (data) setProfile(data as Profile)
  }

  return (
    <Ctx.Provider value={{ session, profile, loading, authLink, signIn, signUp, resetPassword, updatePassword, signOut, refreshProfile }}>
      {children}
    </Ctx.Provider>
  )
}

export const useAuth = () => useContext(Ctx)
