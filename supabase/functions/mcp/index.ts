// MCP-Server für die Fitness-App: Claude kann per Chat den Trainingsplan,
// Kalorien, Mahlzeiten und Gewicht für David & Svenja steuern.
// Transport: Streamable HTTP (JSON-Antworten). Auth: ?key=<mcp_key aus app_secrets>.
import { createClient } from 'jsr:@supabase/supabase-js@2'

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)

type Json = Record<string, unknown>
const respond = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const rpcResult = (id: unknown, result: unknown) => ({ jsonrpc: '2.0', id, result })
const rpcError = (id: unknown, code: number, message: string) => ({ jsonrpc: '2.0', id, error: { code, message } })

// ---------- Helpers ----------
const berlinDate = (d = new Date()) =>
  new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin' }).format(d)

function resolveDay(day?: string): string {
  if (!day || /^heute$|^today$/i.test(day)) return berlinDate()
  if (/^gestern$/i.test(day)) return berlinDate(new Date(Date.now() - 86400000))
  if (/^morgen$/i.test(day)) return berlinDate(new Date(Date.now() + 86400000))
  if (/^\d{4}-\d{2}-\d{2}$/.test(day)) return day
  throw new Error(`Ungültiges Datum "${day}" – nutze YYYY-MM-DD, "heute", "gestern" oder "morgen".`)
}

async function resolveUser(name: unknown): Promise<{ id: string; display_name: string }> {
  const { data } = await admin.from('profiles').select('id, display_name')
  const all = data ?? []
  const q = String(name ?? '').trim().toLowerCase()
  const hit = all.find(p => p.display_name.toLowerCase().startsWith(q))
  if (!q || !hit) throw new Error(`Nutzer unklar – verfügbar: ${all.map(p => p.display_name).join(', ')}. Bitte "user" angeben.`)
  return hit
}

async function getActivePlan(uid: string) {
  const { data } = await admin.from('plans').select('id, name').eq('owner_id', uid).eq('is_active', true).limit(1)
  if (!data?.length) throw new Error('Kein aktiver Plan gefunden.')
  return data[0]
}

type Ex = {
  id: string; plan_day_id: string; name: string; muscle_group: string | null
  sets: number; rep_min: number | null; rep_max: number | null
  target_weight: number | null; technique: string | null; sort_order: number
}
type Day = { id: string; weekday: string; title: string; sort_order: number }

async function loadPlan(uid: string) {
  const plan = await getActivePlan(uid)
  const { data: days } = await admin.from('plan_days')
    .select('id, weekday, title, sort_order').eq('plan_id', plan.id).order('sort_order')
  const dayIds = (days ?? []).map(d => d.id)
  const { data: exs } = await admin.from('plan_exercises')
    .select('id, plan_day_id, name, muscle_group, sets, rep_min, rep_max, target_weight, technique, sort_order')
    .in('plan_day_id', dayIds).order('sort_order')
  return { plan, days: (days ?? []) as Day[], exs: (exs ?? []) as Ex[] }
}

function matchDay(days: Day[], q: string): Day {
  const s = q.trim().toLowerCase()
  const hits = days.filter(d => d.weekday.toLowerCase() === s || d.title.toLowerCase().includes(s) || `${d.weekday} ${d.title}`.toLowerCase().includes(s))
  if (hits.length === 1) return hits[0]
  throw new Error(`Tag "${q}" nicht eindeutig – verfügbar: ${days.map(d => `${d.weekday} (${d.title})`).join(', ')}`)
}

// Übungen fuzzy nach Name (+ optional Tag) finden. Mehrere Treffer mit
// identischem Namen (gleiche Übung an mehreren Tagen) sind OK → alle.
function matchExercises(exs: Ex[], days: Day[], exercise: string, day?: string): Ex[] {
  let pool = exs
  if (day) { const d = matchDay(days, day); pool = exs.filter(e => e.plan_day_id === d.id) }
  const q = exercise.trim().toLowerCase()
  let hits = pool.filter(e => e.name.toLowerCase() === q)
  if (!hits.length) hits = pool.filter(e => e.name.toLowerCase().includes(q))
  if (!hits.length) throw new Error(`Übung "${exercise}" nicht gefunden. Vorhanden: ${[...new Set(pool.map(e => e.name))].join(', ')}`)
  const names = new Set(hits.map(h => h.name))
  if (names.size > 1) throw new Error(`"${exercise}" ist mehrdeutig: ${[...names].join(' | ')} – bitte genauer benennen.`)
  return hits
}

const dayLabel = (days: Day[], id: string) => {
  const d = days.find(x => x.id === id)
  return d ? `${d.weekday} · ${d.title}` : '?'
}
const repRange = (e: Ex) => e.rep_min != null && e.rep_max != null ? `${e.rep_min}–${e.rep_max}` : '–'
const num = (v: unknown): number | null => {
  if (v == null || v === '') return null
  const n = Number(String(v).replace(',', '.'))
  return Number.isFinite(n) ? n : null
}
const sum = (xs: (number | null | undefined)[]) => xs.reduce((a: number, b) => a + (Number(b) || 0), 0)

// Kalorienziel wie in der App (Mifflin-St-Jeor + NEAT + echte Trainingslast + Ziel-Rate)
async function calorieTargetFor(uid: string): Promise<number | null> {
  const { data: st } = await admin.from('settings').select('*').eq('user_id', uid).single()
  if (!st) return null
  if (st.calorie_override != null) return st.calorie_override
  const { data: w } = await admin.from('weight_logs').select('weight').eq('user_id', uid).order('measured_at', { ascending: false }).limit(1)
  const weight = w?.[0] ? Number(w[0].weight) : null
  if (!st.birth_year || !st.height_cm || !weight) return null
  const age = new Date().getFullYear() - st.birth_year
  const bmr = Math.round(10 * weight + 6.25 * Number(st.height_cm) - 5 * age + (st.sex === 'f' ? -161 : 5))
  const since = new Date(Date.now() - 28 * 86400000).toISOString()
  const { data: ss } = await admin.from('workout_sessions').select('duration_seconds,total_volume')
    .eq('user_id', uid).not('completed_at', 'is', null).gte('completed_at', since)
  const durs = (ss ?? []).map(s => (s.duration_seconds ?? 0) / 60).filter(v => v >= 15 && v <= 240)
  const tons = (ss ?? []).map(s => Number(s.total_volume) || 0).filter(v => v > 0)
  const avg = (xs: number[]) => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null
  let wpw = st.planned_workouts
  if (wpw == null) {
    const plan = await admin.from('plans').select('id').eq('owner_id', uid).eq('is_active', true).limit(1)
    if (plan.data?.length) {
      const { count } = await admin.from('plan_days').select('id', { count: 'exact', head: true }).eq('plan_id', plan.data[0].id)
      wpw = count ?? 0
    } else wpw = Math.round((ss?.length ?? 0) / 4)
  }
  const link = st.calorie_training_link ? Math.min(wpw ?? 0, 7) : 0
  const dur = avg(durs) ?? 60, ton = avg(tons) ?? 0
  const perSession = link > 0 ? Math.round((dur * 0.0613 * weight + ton * 0.008) * 1.07) : 0
  const tdee = bmr + Math.round(bmr * 0.35) + Math.round(perSession * link / 7)
  const rate: Record<string, number> = { cut: -0.5, lose: -0.75, maintain: 0, lean_bulk: 0.2 }
  const adjust = Math.round(weight * (rate[st.goal_type ?? 'maintain'] ?? 0) / 100 * 7700 / 7)
  return Math.max(bmr, tdee + adjust)
}

// ---------- Kurz-IDs ----------
const sid = (id: string) => `[${String(id).slice(0, 8)}]`
function matchId<T extends { id: string }>(rows: T[], q: unknown, what: string): T {
  const s = String(q ?? '').trim().toLowerCase().replace(/[[\]]/g, '')
  if (s.length < 6) throw new Error(`ID zu kurz – mindestens 6 Zeichen angeben (${what}).`)
  const hits = rows.filter(r => String(r.id).toLowerCase().startsWith(s))
  if (!hits.length) throw new Error(`${what} mit ID "${s}" nicht gefunden.`)
  if (hits.length > 1) throw new Error(`ID "${s}" ist mehrdeutig (${hits.length} Treffer) – mehr Zeichen angeben.`)
  return hits[0]
}
const r1 = (v: number) => Math.round(v * 10) / 10
const berlinDay = (iso: string) => berlinDate(new Date(iso))
const deDate = (iso: string) => new Date(iso).toLocaleDateString('de-DE', { timeZone: 'Europe/Berlin' })

// Kraft-Sessions + Sätze eines Nutzers (set_logs hängen nur an der Session)
type SessRow = { id: string; day_title: string | null; started_at: string; completed_at: string | null; duration_seconds: number | null; total_volume: number; notes: string | null; mood: number | null; is_deload: boolean }
async function userSessions(uid: string, limit = 50): Promise<SessRow[]> {
  const { data } = await admin.from('workout_sessions')
    .select('id, day_title, started_at, completed_at, duration_seconds, total_volume, notes, mood, is_deload')
    .eq('user_id', uid).order('started_at', { ascending: false }).limit(limit)
  return (data ?? []) as SessRow[]
}
function matchSession(sessions: SessRow[], q?: unknown): SessRow {
  if (!sessions.length) throw new Error('Keine Trainings vorhanden.')
  const s = String(q ?? '').trim()
  if (!s) return sessions[0]
  if (/^(heute|gestern|morgen|\d{4}-\d{2}-\d{2})$/i.test(s)) {
    const day = resolveDay(s)
    const hits = sessions.filter(x => berlinDay(x.started_at) === day)
    if (!hits.length) throw new Error(`Kein Training am ${day} gefunden.`)
    if (hits.length > 1) throw new Error(`Mehrere Trainings am ${day}: ${hits.map(h => `${sid(h.id)} ${h.day_title ?? '?'}`).join(', ')} – bitte Kurz-ID angeben.`)
    return hits[0]
  }
  return matchId(sessions, s, 'Training')
}
async function sessionLogs(sessionIds: string[]) {
  if (!sessionIds.length) return []
  const { data } = await admin.from('set_logs').select('*').in('session_id', sessionIds).order('set_number')
  return data ?? []
}
// Volumen einer Session nach Satz-Änderungen neu berechnen
async function recalcVolume(sessionId: string): Promise<number> {
  const { data } = await admin.from('set_logs').select('weight, reps, completed').eq('session_id', sessionId)
  const vol = (data ?? []).filter(l => l.completed).reduce((a, l) => a + (Number(l.weight) || 0) * (Number(l.reps) || 0), 0)
  await admin.from('workout_sessions').update({ total_volume: vol }).eq('id', sessionId)
  return vol
}
// Kalorien-Eintrag per Kurz-ID/UUID finden (letzte ~500 Einträge)
async function findCalorieLog(uid: string, q: unknown) {
  const { data } = await admin.from('calorie_logs').select('*').eq('user_id', uid).order('logged_at', { ascending: false }).limit(500)
  return matchId(data ?? [], q, 'Kalorien-Eintrag')
}
async function findMeal(uid: string, q: unknown) {
  const { data } = await admin.from('meals').select('*').eq('user_id', uid)
  const all = data ?? []
  const s = String(q ?? '').trim().toLowerCase()
  const byName = all.filter(m => m.name.toLowerCase().includes(s))
  if (byName.length === 1) return byName[0]
  if (byName.length > 1) throw new Error(`Mehrdeutig: ${byName.map(m => `${m.name} ${sid(m.id)}`).join(' | ')}`)
  return matchId(all, q, 'Mahlzeit')
}
const mapItems = (ing: Json[]) => ing.map(i => ({
  name: String(i.name), amount_g: num(i.amount_g), kcal: Math.round(Number(i.kcal)),
  protein_g: num(i.protein_g), carbs_g: num(i.carbs_g), fat_g: num(i.fat_g)
}))
const mondayISO = () => { const d = new Date(); const day = (d.getDay() + 6) % 7; d.setDate(d.getDate() - day); return berlinDate(d) }

const CARDIO_FIELDS = ['calories', 'distance_km', 'floors', 'level', 'avg_watts', 'avg_hr', 'max_hr', 'cadence', 'speed_kmh', 'incline_pct', 'rpe'] as const
const CARDIO_LABEL: Record<string, string> = {
  calories: 'kcal', distance_km: 'km', floors: 'Etagen', level: 'Level', avg_watts: 'W',
  avg_hr: 'Ø bpm', max_hr: 'max bpm', cadence: 'Kadenz', speed_kmh: 'km/h', incline_pct: '% Steigung', rpe: 'RPE'
}
const fmtCardio = (c: Record<string, unknown>) =>
  CARDIO_FIELDS.filter(f => c[f] != null).map(f => `${c[f]} ${CARDIO_LABEL[f]}`).join(' · ')

// ---------- Tools ----------
const USER = { type: 'string', description: 'Für wen? "david" oder "svenja". Im Zweifel nachfragen.' }
const DAY = { type: 'string', description: 'Datum YYYY-MM-DD oder "heute"/"gestern"/"morgen" (Standard: heute)' }

const TOOLS = [
  {
    name: 'get_overview',
    description: 'Überblick für einen Nutzer: Gewicht & Trend, Kalorien heute vs. Ziel, Trainings diese Woche, aktiver Plan.',
    inputSchema: { type: 'object', properties: { user: USER }, required: ['user'] }
  },
  {
    name: 'get_plan',
    description: 'Den aktiven Trainingsplan mit allen Tagen und Übungen anzeigen (Sätze, Wiederholungsbereich, Gewicht, Technik).',
    inputSchema: { type: 'object', properties: { user: USER }, required: ['user'] }
  },
  {
    name: 'update_exercise',
    description: 'Übung im aktiven Plan ändern oder austauschen. Zum Austauschen new_name setzen (z. B. Hip Thrust → Glute Drive); ohne Tag-Angabe wird die Übung an ALLEN Tagen mit gleichem Namen geändert.',
    inputSchema: {
      type: 'object',
      properties: {
        user: USER,
        exercise: { type: 'string', description: 'Aktueller Übungsname (Teilstring reicht)' },
        day: { type: 'string', description: 'Optional: Wochentag (Mo/Mi/Fr/So) oder Titel-Teil, um nur einen Tag zu ändern' },
        new_name: { type: 'string', description: 'Neuer Name (Übung austauschen)' },
        sets: { type: 'integer' },
        rep_min: { type: 'integer' },
        rep_max: { type: 'integer' },
        target_weight: { type: 'number', description: 'Arbeitsgewicht in kg' },
        technique: { type: 'string', description: 'Technik-/Ausführungshinweis' },
        muscle_group: { type: 'string', description: 'z. B. push, pull, legs, glutes, core, arms, shoulders, calves, cardio' }
      },
      required: ['user', 'exercise']
    }
  },
  {
    name: 'add_exercise',
    description: 'Neue Übung zu einem Plan-Tag hinzufügen.',
    inputSchema: {
      type: 'object',
      properties: {
        user: USER,
        day: { type: 'string', description: 'Wochentag (Mo/Mi/Fr/So) oder Titel-Teil' },
        name: { type: 'string' },
        sets: { type: 'integer' },
        rep_min: { type: 'integer' },
        rep_max: { type: 'integer' },
        target_weight: { type: 'number' },
        muscle_group: { type: 'string' },
        technique: { type: 'string' }
      },
      required: ['user', 'day', 'name', 'sets', 'rep_min', 'rep_max']
    }
  },
  {
    name: 'remove_exercise',
    description: 'Übung aus dem aktiven Plan entfernen (ohne Tag-Angabe: an allen Tagen mit diesem Namen).',
    inputSchema: {
      type: 'object',
      properties: { user: USER, exercise: { type: 'string' }, day: { type: 'string' } },
      required: ['user', 'exercise']
    }
  },
  {
    name: 'log_calories',
    description: 'Kalorien direkt eintragen (eine Position, Makros optional).',
    inputSchema: {
      type: 'object',
      properties: {
        user: USER, kcal: { type: 'number' },
        label: { type: 'string', description: 'Bezeichnung, z. B. "Mittagessen"' },
        protein_g: { type: 'number' }, carbs_g: { type: 'number' }, fat_g: { type: 'number' },
        day: DAY
      },
      required: ['user', 'kcal']
    }
  },
  {
    name: 'log_ingredients',
    description: 'Mehrere Zutaten/Positionen als EINEN Kalorien-Eintrag loggen (z. B. beim Kochen: 500 ml Sahne + 400 g Hähnchen). Kalorien & Makros pro Zutat selbst recherchieren/schätzen und mitgeben. Optional als Mahlzeit speichern.',
    inputSchema: {
      type: 'object',
      properties: {
        user: USER,
        ingredients: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string', description: 'Zutat inkl. Menge, z. B. "Sahne (500 ml)"' },
              kcal: { type: 'number' },
              protein_g: { type: 'number' }, carbs_g: { type: 'number' }, fat_g: { type: 'number' },
              amount_g: { type: 'number' }
            },
            required: ['name', 'kcal']
          }
        },
        label: { type: 'string', description: 'Name des Gerichts, z. B. "Hähnchen-Sahne-Pfanne"' },
        portion: { type: 'number', description: 'Gegessener Anteil 0–1 (z. B. 0.5 wenn nur die Hälfte gegessen wurde). Standard 1.' },
        day: DAY,
        save_as_meal: { type: 'boolean', description: 'true = zusätzlich als wiederverwendbare Mahlzeit speichern' }
      },
      required: ['user', 'ingredients']
    }
  },
  {
    name: 'save_meal',
    description: 'Mahlzeit NUR speichern (ohne Kalorien-Eintrag) – z. B. ein Mealie-Rezept übernehmen. Zutaten mit recherchierten/geschätzten kcal & Makros mitgeben; Summen werden berechnet. Später über log_saved_meal (auch anteilig) eintragbar.',
    inputSchema: {
      type: 'object',
      properties: {
        user: USER,
        name: { type: 'string', description: 'Name der Mahlzeit, z. B. "Kokos-Curry-Hähnchen (4 Portionen)"' },
        ingredients: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              kcal: { type: 'number' },
              protein_g: { type: 'number' }, carbs_g: { type: 'number' }, fat_g: { type: 'number' },
              amount_g: { type: 'number' }
            },
            required: ['name', 'kcal']
          }
        }
      },
      required: ['user', 'name', 'ingredients']
    }
  },
  {
    name: 'get_calories',
    description: 'Kalorien-Einträge eines Tages mit Summe, Makros und Ziel anzeigen.',
    inputSchema: { type: 'object', properties: { user: USER, day: DAY }, required: ['user'] }
  },
  {
    name: 'list_meals',
    description: 'Gespeicherte Mahlzeiten des Nutzers auflisten.',
    inputSchema: { type: 'object', properties: { user: USER }, required: ['user'] }
  },
  {
    name: 'log_saved_meal',
    description: 'Eine gespeicherte Mahlzeit als Kalorien-Eintrag loggen (optional nur einen Anteil, z. B. ein Viertel).',
    inputSchema: {
      type: 'object',
      properties: {
        user: USER,
        meal: { type: 'string', description: 'Name der Mahlzeit (Teilstring reicht)' },
        portion: { type: 'number', description: 'Gegessener Anteil 0–1, z. B. 0.25 für ein Viertel (Standard 1)' },
        day: DAY
      },
      required: ['user', 'meal']
    }
  },
  {
    name: 'log_weight',
    description: 'Körpergewicht eintragen.',
    inputSchema: {
      type: 'object',
      properties: { user: USER, kg: { type: 'number' }, day: DAY },
      required: ['user', 'kg']
    }
  },
  {
    name: 'get_weight',
    description: 'Aktuelles Gewicht, Trend und letzte Einträge anzeigen.',
    inputSchema: { type: 'object', properties: { user: USER }, required: ['user'] }
  },
  {
    name: 'list_workouts',
    description: 'Letzte Trainings anzeigen (Titel, Datum, Dauer, Volumen) – mit Kurz-IDs für get_workout/update_workout/delete_workout.',
    inputSchema: { type: 'object', properties: { user: USER, limit: { type: 'integer', description: 'Standard 10' } }, required: ['user'] }
  },

  // ---- Kalorien verwalten ----
  {
    name: 'list_calorie_logs',
    description: 'Kalorien-Einträge über einen Zeitraum mit Kurz-IDs und Tagessummen auflisten, optional nach Bezeichnung gefiltert (z. B. alle "Proteinshake" der letzten 2 Wochen finden).',
    inputSchema: {
      type: 'object',
      properties: {
        user: USER,
        from: { type: 'string', description: 'Startdatum YYYY-MM-DD/"gestern" (Standard: vor 6 Tagen)' },
        to: { type: 'string', description: 'Enddatum YYYY-MM-DD/"heute" (Standard: heute)' },
        query: { type: 'string', description: 'Optional: Teilstring in Bezeichnung/Produktname' }
      },
      required: ['user']
    }
  },
  {
    name: 'update_calorie_log',
    description: 'Einen bestehenden Kalorien-Eintrag ändern: kcal, Bezeichnung, Makros, Menge oder Datum (verschieben). Nur angegebene Felder werden geändert; Makro/Menge auf null setzen löscht den Wert. ID aus get_calories/list_calorie_logs.',
    inputSchema: {
      type: 'object',
      properties: {
        user: USER,
        id: { type: 'string', description: 'Kurz-ID (≥ 6 Zeichen) oder volle UUID' },
        kcal: { type: 'number' },
        label: { type: 'string' },
        product_name: { type: ['string', 'null'], description: 'Produktname (überdeckt in der Anzeige die Bezeichnung); null entfernt ihn' },
        protein_g: { type: ['number', 'null'] },
        carbs_g: { type: ['number', 'null'] },
        fat_g: { type: ['number', 'null'] },
        amount_g: { type: ['number', 'null'] },
        scale: { type: 'number', description: 'Optional: kcal, Makros und Menge mit Faktor multiplizieren (z. B. 0.5 = halbe Portion). Wird vor expliziten Werten angewandt.' },
        day: { type: 'string', description: 'Eintrag auf ein anderes Datum verschieben' }
      },
      required: ['user', 'id']
    }
  },
  {
    name: 'delete_calorie_logs',
    description: 'Einen oder mehrere Kalorien-Einträge endgültig löschen. IDs aus get_calories/list_calorie_logs.',
    inputSchema: {
      type: 'object',
      properties: { user: USER, ids: { type: 'array', items: { type: 'string' }, description: 'Kurz-IDs (≥ 6 Zeichen) oder volle UUIDs' } },
      required: ['user', 'ids']
    }
  },
  {
    name: 'update_meal',
    description: 'Gespeicherte Mahlzeit ändern: umbenennen und/oder Zutatenliste komplett ersetzen (Summen werden neu berechnet). Ohne Zutaten können kcal/Makros direkt gesetzt werden. Bereits geloggte Einträge bleiben unverändert.',
    inputSchema: {
      type: 'object',
      properties: {
        user: USER,
        meal: { type: 'string', description: 'Name (Teilstring) oder Kurz-ID' },
        new_name: { type: 'string' },
        ingredients: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string', description: 'Zutat inkl. Menge, z. B. "Sahne (500 ml)"' },
              kcal: { type: 'number' },
              protein_g: { type: 'number' }, carbs_g: { type: 'number' }, fat_g: { type: 'number' },
              amount_g: { type: 'number' }
            },
            required: ['name', 'kcal']
          }
        },
        kcal: { type: 'number' },
        protein_g: { type: ['number', 'null'] },
        carbs_g: { type: ['number', 'null'] },
        fat_g: { type: ['number', 'null'] }
      },
      required: ['user', 'meal']
    }
  },
  {
    name: 'delete_meal',
    description: 'Gespeicherte Mahlzeit löschen (bereits geloggte Kalorien-Einträge bleiben erhalten).',
    inputSchema: {
      type: 'object',
      properties: { user: USER, meal: { type: 'string', description: 'Name (Teilstring) oder Kurz-ID' } },
      required: ['user', 'meal']
    }
  },
  {
    name: 'get_calorie_settings',
    description: 'Kalorienziel-Einstellungen anzeigen: festes Ziel (Override), Zielart, Trainingskopplung, geplante Trainings, Körperdaten und das daraus berechnete Ziel.',
    inputSchema: { type: 'object', properties: { user: USER }, required: ['user'] }
  },
  {
    name: 'set_calorie_target',
    description: 'Kalorienziel steuern. kcal = festes Tagesziel (0 oder null = wieder automatisch berechnen). goal_type ändert die Ziel-Rate der Automatik. Nur angegebene Felder werden geändert.',
    inputSchema: {
      type: 'object',
      properties: {
        user: USER,
        kcal: { type: ['integer', 'null'], description: 'Festes Ziel in kcal; 0/null = Automatik' },
        goal_type: { type: 'string', enum: ['cut', 'lose', 'maintain', 'lean_bulk'], description: 'cut −0,5 %/Woche, lose −0,75 %/Woche, maintain, lean_bulk +0,2 %/Woche' },
        calorie_training_link: { type: 'boolean', description: 'Trainingslast ins Ziel einrechnen' },
        planned_workouts: { type: ['integer', 'null'], description: 'Geplante Trainings pro Woche (0–14), null = aus Plan ableiten' },
        goal_weight: { type: ['number', 'null'] }
      },
      required: ['user']
    }
  },

  // ---- Krafttraining im Detail ----
  {
    name: 'get_workout',
    description: 'Ein Training im Detail anzeigen: alle Übungen und Sätze mit Kurz-IDs (für update_set/delete_sets), Dauer, Volumen, Notiz & Stimmung. Ohne Angabe: das letzte Training.',
    inputSchema: {
      type: 'object',
      properties: { user: USER, workout: { type: 'string', description: 'Datum (YYYY-MM-DD/"heute"/"gestern") oder Kurz-ID aus list_workouts' } },
      required: ['user']
    }
  },
  {
    name: 'update_workout',
    description: 'Training nachbearbeiten: Notiz, Stimmung (1–5) oder Titel ändern.',
    inputSchema: {
      type: 'object',
      properties: {
        user: USER,
        workout: { type: 'string', description: 'Datum oder Kurz-ID (Standard: letztes Training)' },
        notes: { type: ['string', 'null'] },
        mood: { type: ['integer', 'null'], description: '1–5' },
        day_title: { type: 'string' }
      },
      required: ['user']
    }
  },
  {
    name: 'delete_workout',
    description: 'Ein Training samt allen Sätzen endgültig löschen (z. B. Duplikat oder Fehlstart). Statistiken werden neu berechnet.',
    inputSchema: {
      type: 'object',
      properties: { user: USER, workout: { type: 'string', description: 'Datum oder Kurz-ID' } },
      required: ['user', 'workout']
    }
  },
  {
    name: 'update_set',
    description: 'Einen einzelnen Satz eines Trainings korrigieren (Gewicht, Wiederholungen, abgehakt, Failure). Satz-ID aus get_workout. Session-Volumen wird neu berechnet.',
    inputSchema: {
      type: 'object',
      properties: {
        user: USER,
        id: { type: 'string', description: 'Satz-Kurz-ID aus get_workout' },
        weight: { type: ['number', 'null'] },
        reps: { type: ['integer', 'null'] },
        completed: { type: 'boolean' },
        is_failure: { type: 'boolean' }
      },
      required: ['user', 'id']
    }
  },
  {
    name: 'delete_sets',
    description: 'Einen oder mehrere Sätze eines Trainings löschen. Satz-IDs aus get_workout. Session-Volumen wird neu berechnet.',
    inputSchema: {
      type: 'object',
      properties: { user: USER, ids: { type: 'array', items: { type: 'string' } } },
      required: ['user', 'ids']
    }
  },
  {
    name: 'exercise_history',
    description: 'Verlauf einer Übung über die letzten Trainings: bester Satz pro Training, geschätztes 1RM (Epley) und Allzeit-PR.',
    inputSchema: {
      type: 'object',
      properties: { user: USER, exercise: { type: 'string', description: 'Übungsname (Teilstring reicht)' }, limit: { type: 'integer', description: 'Max. Trainings (Standard 10)' } },
      required: ['user', 'exercise']
    }
  },
  {
    name: 'get_stats',
    description: 'Statistiken anzeigen: XP, Level, Streak, Gesamt-Trainings, Wochenziel dieser Woche und verdiente Abzeichen.',
    inputSchema: { type: 'object', properties: { user: USER }, required: ['user'] }
  },
  {
    name: 'set_weekly_target',
    description: 'Wochenziel (Anzahl Trainings) für die aktuelle Woche setzen.',
    inputSchema: {
      type: 'object',
      properties: { user: USER, workouts: { type: 'integer', description: 'Ziel-Trainings diese Woche (1–14)' } },
      required: ['user', 'workouts']
    }
  },

  // ---- Plan-Struktur ----
  {
    name: 'add_plan_day',
    description: 'Neuen Trainingstag zum aktiven Plan hinzufügen (ans Ende).',
    inputSchema: {
      type: 'object',
      properties: {
        user: USER,
        weekday: { type: 'string', description: 'z. B. "Mo", "Di", …' },
        title: { type: 'string', description: 'z. B. "Push", "Unterkörper + Core"' },
        effort: { type: 'string', description: 'Optional: Belastungs-Hinweis des Tages' }
      },
      required: ['user', 'weekday', 'title']
    }
  },
  {
    name: 'update_plan_day',
    description: 'Trainingstag ändern: Wochentag, Titel, Belastungs-Hinweis oder Position (1 = erster Tag).',
    inputSchema: {
      type: 'object',
      properties: {
        user: USER,
        day: { type: 'string', description: 'Wochentag oder Titel-Teil des Tages' },
        weekday: { type: 'string' },
        title: { type: 'string' },
        effort: { type: ['string', 'null'] },
        position: { type: 'integer', description: 'Neue Position im Plan (1-basiert)' }
      },
      required: ['user', 'day']
    }
  },
  {
    name: 'remove_plan_day',
    description: 'Trainingstag samt allen Übungen aus dem aktiven Plan löschen.',
    inputSchema: {
      type: 'object',
      properties: { user: USER, day: { type: 'string', description: 'Wochentag oder Titel-Teil' } },
      required: ['user', 'day']
    }
  },
  {
    name: 'move_exercise',
    description: 'Übung innerhalb eines Tages umsortieren oder auf einen anderen Tag verschieben.',
    inputSchema: {
      type: 'object',
      properties: {
        user: USER,
        exercise: { type: 'string', description: 'Übungsname (Teilstring reicht)' },
        day: { type: 'string', description: 'Tag, an dem die Übung aktuell liegt (nötig bei gleichem Namen an mehreren Tagen)' },
        to_day: { type: 'string', description: 'Zieltag (weglassen = gleicher Tag)' },
        position: { type: 'integer', description: 'Neue Position im Tag (1-basiert); weglassen = ans Ende' }
      },
      required: ['user', 'exercise']
    }
  },

  // ---- Ausdauer / Cardio ----
  {
    name: 'list_cardio',
    description: 'Ausdauer-Einheiten auflisten (mit Kurz-IDs), optional nach Gerät gefiltert.',
    inputSchema: {
      type: 'object',
      properties: {
        user: USER,
        machine: { type: 'string', description: 'Optional: z. B. Treppensteiger, Laufband, Ergometer, Rudergerät, Crosstrainer' },
        limit: { type: 'integer', description: 'Standard 10' }
      },
      required: ['user']
    }
  },
  {
    name: 'log_cardio',
    description: 'Ausdauer-Einheit eintragen (Gerät + Dauer, Messwerte optional).',
    inputSchema: {
      type: 'object',
      properties: {
        user: USER,
        machine: { type: 'string', description: 'z. B. Treppensteiger, Laufband, Ergometer, Rudergerät, Crosstrainer' },
        duration_minutes: { type: 'number' },
        day: DAY,
        calories: { type: 'number' }, distance_km: { type: 'number' }, floors: { type: 'number' },
        level: { type: 'number' }, avg_watts: { type: 'number' }, avg_hr: { type: 'number' },
        max_hr: { type: 'number' }, cadence: { type: 'number' }, speed_kmh: { type: 'number' },
        incline_pct: { type: 'number' }, rpe: { type: 'number', description: 'Anstrengung 1–10' },
        notes: { type: 'string' }
      },
      required: ['user', 'machine', 'duration_minutes']
    }
  },
  {
    name: 'update_cardio',
    description: 'Ausdauer-Einheit korrigieren (nur angegebene Felder; Messwert auf null = löschen). ID aus list_cardio.',
    inputSchema: {
      type: 'object',
      properties: {
        user: USER,
        id: { type: 'string', description: 'Kurz-ID aus list_cardio' },
        machine: { type: 'string' }, duration_minutes: { type: 'number' }, day: DAY,
        calories: { type: ['number', 'null'] }, distance_km: { type: ['number', 'null'] }, floors: { type: ['number', 'null'] },
        level: { type: ['number', 'null'] }, avg_watts: { type: ['number', 'null'] }, avg_hr: { type: ['number', 'null'] },
        max_hr: { type: ['number', 'null'] }, cadence: { type: ['number', 'null'] }, speed_kmh: { type: ['number', 'null'] },
        incline_pct: { type: ['number', 'null'] }, rpe: { type: ['number', 'null'] }, notes: { type: ['string', 'null'] }
      },
      required: ['user', 'id']
    }
  },
  {
    name: 'delete_cardio',
    description: 'Ausdauer-Einheit endgültig löschen. ID aus list_cardio.',
    inputSchema: {
      type: 'object',
      properties: { user: USER, id: { type: 'string' } },
      required: ['user', 'id']
    }
  },

  // ---- Gewicht & Körpermaße ----
  {
    name: 'update_weight',
    description: 'Gewichtseintrag korrigieren oder auf ein anderes Datum verschieben. ID aus get_weight.',
    inputSchema: {
      type: 'object',
      properties: { user: USER, id: { type: 'string', description: 'Kurz-ID aus get_weight' }, kg: { type: 'number' }, day: DAY },
      required: ['user', 'id']
    }
  },
  {
    name: 'delete_weight',
    description: 'Gewichtseintrag endgültig löschen. ID aus get_weight.',
    inputSchema: {
      type: 'object',
      properties: { user: USER, id: { type: 'string' } },
      required: ['user', 'id']
    }
  },
  {
    name: 'log_measurement',
    description: 'Körpermaß eintragen (z. B. Taille, Brust, Oberarm, Körperfett).',
    inputSchema: {
      type: 'object',
      properties: {
        user: USER,
        metric: { type: 'string', description: 'z. B. "Taille", "Brust", "Oberarm", "Körperfett"' },
        value: { type: 'number' },
        unit: { type: 'string', description: 'Standard "cm" (bei Körperfett "%" angeben)' },
        day: DAY,
        note: { type: 'string' }
      },
      required: ['user', 'metric', 'value']
    }
  },
  {
    name: 'list_measurements',
    description: 'Körpermaße auflisten (mit Kurz-IDs), optional nach Messgröße gefiltert.',
    inputSchema: {
      type: 'object',
      properties: { user: USER, metric: { type: 'string' }, limit: { type: 'integer', description: 'Standard 20' } },
      required: ['user']
    }
  },
  {
    name: 'delete_measurement',
    description: 'Körpermaß-Eintrag löschen. ID aus list_measurements.',
    inputSchema: {
      type: 'object',
      properties: { user: USER, id: { type: 'string' } },
      required: ['user', 'id']
    }
  },

  // ---- Tagebuch, Ziele, Einstellungen ----
  {
    name: 'list_diary',
    description: 'Tagebuch-Einträge anzeigen (neueste zuerst), inkl. Trainings-Notizen.',
    inputSchema: {
      type: 'object',
      properties: { user: USER, limit: { type: 'integer', description: 'Standard 10' } },
      required: ['user']
    }
  },
  {
    name: 'write_diary',
    description: 'Tagebuch-Eintrag für einen Tag schreiben oder überschreiben (ein Eintrag pro Tag).',
    inputSchema: {
      type: 'object',
      properties: {
        user: USER, text: { type: 'string' }, day: DAY,
        mood: { type: ['integer', 'null'], description: 'Stimmung 1–5' }
      },
      required: ['user', 'text']
    }
  },
  {
    name: 'delete_diary',
    description: 'Tagebuch-Eintrag eines Tages löschen.',
    inputSchema: {
      type: 'object',
      properties: { user: USER, day: DAY },
      required: ['user', 'day']
    }
  },
  {
    name: 'list_goals',
    description: 'Persönliche Ziele anzeigen (mit Status).',
    inputSchema: { type: 'object', properties: { user: USER }, required: ['user'] }
  },
  {
    name: 'set_goal',
    description: 'Ziel anlegen oder aktualisieren (Match über Titel-Teilstring). achieved=true hakt es ab.',
    inputSchema: {
      type: 'object',
      properties: {
        user: USER,
        title: { type: 'string' },
        target_value: { type: ['number', 'null'] },
        current_value: { type: ['number', 'null'] },
        unit: { type: 'string', description: 'z. B. "kg", "Wdh.", "km"' },
        due_date: { type: ['string', 'null'], description: 'YYYY-MM-DD' },
        achieved: { type: 'boolean' }
      },
      required: ['user', 'title']
    }
  },
  {
    name: 'delete_goal',
    description: 'Ziel löschen (Match über Titel-Teilstring).',
    inputSchema: {
      type: 'object',
      properties: { user: USER, title: { type: 'string' } },
      required: ['user', 'title']
    }
  },
  {
    name: 'get_settings',
    description: 'Alle App-Einstellungen des Nutzers anzeigen (Training, Körperdaten, Benachrichtigungen).',
    inputSchema: { type: 'object', properties: { user: USER }, required: ['user'] }
  },
  {
    name: 'update_settings',
    description: 'App-Einstellungen ändern (nur angegebene Felder): Pausenzeit, Sound/Vibration/Benachrichtigungen, Körperdaten.',
    inputSchema: {
      type: 'object',
      properties: {
        user: USER,
        default_rest_seconds: { type: 'integer', description: 'Standard-Pause in Sekunden (15–600)' },
        sound_enabled: { type: 'boolean' },
        vibration_enabled: { type: 'boolean' },
        notifications_enabled: { type: 'boolean' },
        birth_year: { type: 'integer' },
        height_cm: { type: 'number' },
        sex: { type: 'string', enum: ['m', 'f'] }
      },
      required: ['user']
    }
  }
]

// ---------- Tool-Implementierungen ----------
async function callTool(name: string, args: Json): Promise<string> {
  const u = await resolveUser(args.user)

  switch (name) {
    case 'get_overview': {
      const today = berlinDate()
      const [{ data: wl }, { data: cl }, target] = await Promise.all([
        admin.from('weight_logs').select('weight, measured_at').eq('user_id', u.id).order('measured_at', { ascending: false }).limit(10),
        admin.from('calorie_logs').select('kcal').eq('user_id', u.id).eq('day', today),
        calorieTargetFor(u.id)
      ])
      const monday = (() => { const d = new Date(); const day = (d.getDay() + 6) % 7; d.setDate(d.getDate() - day); return berlinDate(d) })()
      const { count: week } = await admin.from('workout_sessions').select('id', { count: 'exact', head: true })
        .eq('user_id', u.id).not('completed_at', 'is', null).gte('completed_at', monday + 'T00:00:00+02:00')
      const { plan, days } = await loadPlan(u.id)
      const eaten = Math.round(sum((cl ?? []).map(c => c.kcal)))
      return [
        `Überblick ${u.display_name}:`,
        wl?.length ? `• Gewicht: ${Number(wl[0].weight).toFixed(1)} kg (${new Date(wl[0].measured_at).toLocaleDateString('de-DE')})` : '• Gewicht: keine Einträge',
        `• Kalorien heute: ${eaten}${target ? ` / ${target} kcal (übrig ${target - eaten})` : ' kcal (kein Ziel berechenbar)'}`,
        `• Trainings diese Woche: ${week ?? 0}`,
        `• Aktiver Plan: ${plan.name} (${days.map(d => d.weekday).join(', ')})`
      ].join('\n')
    }

    case 'get_plan': {
      const { plan, days, exs } = await loadPlan(u.id)
      const lines = [`Plan "${plan.name}" von ${u.display_name}:`]
      for (const d of days) {
        lines.push(`\n${d.weekday} · ${d.title}`)
        exs.filter(e => e.plan_day_id === d.id).forEach(e => {
          lines.push(`  – ${e.name}: ${e.sets}×${repRange(e)}${e.target_weight != null ? ` @ ${e.target_weight} kg` : ''}${e.muscle_group ? ` [${e.muscle_group}]` : ''}${e.technique ? ` · ${e.technique}` : ''}`)
        })
      }
      return lines.join('\n')
    }

    case 'update_exercise': {
      const { days, exs } = await loadPlan(u.id)
      const hits = matchExercises(exs, days, String(args.exercise), args.day as string | undefined)
      const patch: Json = {}
      if (args.new_name) patch.name = String(args.new_name)
      if (args.sets != null) patch.sets = Math.round(Number(args.sets))
      if (args.rep_min != null) patch.rep_min = Math.round(Number(args.rep_min))
      if (args.rep_max != null) patch.rep_max = Math.round(Number(args.rep_max))
      if (args.target_weight != null) patch.target_weight = num(args.target_weight)
      if (args.technique != null) patch.technique = String(args.technique)
      if (args.muscle_group != null) patch.muscle_group = String(args.muscle_group)
      if (!Object.keys(patch).length) throw new Error('Nichts zu ändern angegeben.')
      const { error } = await admin.from('plan_exercises').update(patch).in('id', hits.map(h => h.id))
      if (error) throw new Error(error.message)
      const where = hits.map(h => dayLabel(days, h.plan_day_id)).join(', ')
      return `✓ "${hits[0].name}"${args.new_name ? ` → "${args.new_name}"` : ''} geändert (${Object.keys(patch).join(', ')}) an: ${where}`
    }

    case 'add_exercise': {
      const { days, exs } = await loadPlan(u.id)
      const d = matchDay(days, String(args.day))
      const maxSort = Math.max(0, ...exs.filter(e => e.plan_day_id === d.id).map(e => e.sort_order))
      const { error } = await admin.from('plan_exercises').insert({
        plan_day_id: d.id, name: String(args.name),
        sets: Math.round(Number(args.sets)), rep_min: Math.round(Number(args.rep_min)), rep_max: Math.round(Number(args.rep_max)),
        target_weight: num(args.target_weight), muscle_group: args.muscle_group ? String(args.muscle_group) : null,
        technique: args.technique ? String(args.technique) : null, sort_order: maxSort + 1
      })
      if (error) throw new Error(error.message)
      return `✓ "${args.name}" (${args.sets}×${args.rep_min}–${args.rep_max}) zu ${d.weekday} · ${d.title} hinzugefügt.`
    }

    case 'remove_exercise': {
      const { days, exs } = await loadPlan(u.id)
      const hits = matchExercises(exs, days, String(args.exercise), args.day as string | undefined)
      const { error } = await admin.from('plan_exercises').delete().in('id', hits.map(h => h.id))
      if (error) throw new Error(error.message)
      return `✓ "${hits[0].name}" entfernt von: ${hits.map(h => dayLabel(days, h.plan_day_id)).join(', ')}`
    }

    case 'log_calories': {
      const day = resolveDay(args.day as string | undefined)
      const kcal = Math.round(Number(args.kcal))
      if (!Number.isFinite(kcal) || kcal <= 0) throw new Error('kcal muss > 0 sein.')
      const { error } = await admin.from('calorie_logs').insert({
        user_id: u.id, day, kcal, label: args.label ? String(args.label) : null, source: 'ai',
        protein_g: num(args.protein_g), carbs_g: num(args.carbs_g), fat_g: num(args.fat_g)
      })
      if (error) throw new Error(error.message)
      const target = await calorieTargetFor(u.id)
      const { data: cl } = await admin.from('calorie_logs').select('kcal').eq('user_id', u.id).eq('day', day)
      const total = Math.round(sum((cl ?? []).map(c => c.kcal)))
      return `✓ ${kcal} kcal für ${u.display_name} am ${day} eingetragen. Tagesstand: ${total}${target ? ` / ${target} kcal` : ' kcal'}.`
    }

    case 'log_ingredients': {
      const day = resolveDay(args.day as string | undefined)
      const ing = (args.ingredients as Json[] | undefined) ?? []
      if (!ing.length) throw new Error('Keine Zutaten angegeben.')
      const portion = args.portion != null ? Number(args.portion) : 1
      if (!(portion > 0 && portion <= 1)) throw new Error('portion muss zwischen 0 und 1 liegen.')
      const items = ing.map(i => ({
        name: String(i.name), amount_g: num(i.amount_g),
        kcal: Math.round(Number(i.kcal)),
        protein_g: num(i.protein_g), carbs_g: num(i.carbs_g), fat_g: num(i.fat_g)
      }))
      const tot = {
        kcal: Math.round(sum(items.map(i => i.kcal)) * portion),
        p: Math.round(sum(items.map(i => i.protein_g)) * portion * 10) / 10,
        c: Math.round(sum(items.map(i => i.carbs_g)) * portion * 10) / 10,
        f: Math.round(sum(items.map(i => i.fat_g)) * portion * 10) / 10
      }
      const label = args.label ? String(args.label) : items.map(i => i.name).join(', ').slice(0, 120)
      const { error } = await admin.from('calorie_logs').insert({
        user_id: u.id, day, kcal: tot.kcal, label: portion < 1 ? `${label} (${Math.round(portion * 100)} %)` : label,
        source: 'ai', protein_g: tot.p || null, carbs_g: tot.c || null, fat_g: tot.f || null
      })
      if (error) throw new Error(error.message)
      let mealNote = ''
      if (args.save_as_meal) {
        const fullKcal = Math.round(sum(items.map(i => i.kcal)))
        const { error: me } = await admin.from('meals').insert({
          user_id: u.id, name: args.label ? String(args.label) : label.slice(0, 60), kcal: fullKcal,
          protein_g: Math.round(sum(items.map(i => i.protein_g)) * 10) / 10 || null,
          carbs_g: Math.round(sum(items.map(i => i.carbs_g)) * 10) / 10 || null,
          fat_g: Math.round(sum(items.map(i => i.fat_g)) * 10) / 10 || null,
          items
        })
        mealNote = me ? ` (Mahlzeit speichern fehlgeschlagen: ${me.message})` : ' Zusätzlich als Mahlzeit gespeichert.'
      }
      return `✓ "${label}" mit ${tot.kcal} kcal (P ${tot.p} · KH ${tot.c} · F ${tot.f} g) für ${u.display_name} am ${day} eingetragen.${mealNote}`
    }

    case 'save_meal': {
      const ing = (args.ingredients as Json[] | undefined) ?? []
      if (!ing.length) throw new Error('Keine Zutaten angegeben.')
      if (!String(args.name ?? '').trim()) throw new Error('Name fehlt.')
      const items = ing.map(i => ({
        name: String(i.name), amount_g: num(i.amount_g),
        kcal: Math.round(Number(i.kcal)),
        protein_g: num(i.protein_g), carbs_g: num(i.carbs_g), fat_g: num(i.fat_g)
      }))
      const kcal = Math.round(sum(items.map(i => i.kcal)))
      const { error } = await admin.from('meals').insert({
        user_id: u.id, name: String(args.name).trim(), kcal,
        protein_g: Math.round(sum(items.map(i => i.protein_g)) * 10) / 10 || null,
        carbs_g: Math.round(sum(items.map(i => i.carbs_g)) * 10) / 10 || null,
        fat_g: Math.round(sum(items.map(i => i.fat_g)) * 10) / 10 || null,
        items
      })
      if (error) throw new Error(error.message)
      return `✓ Mahlzeit "${args.name}" (${kcal} kcal, ${items.length} Zutaten) für ${u.display_name} gespeichert – noch NICHT geloggt. Eintragen per log_saved_meal, auch anteilig (portion 0.25 = 1 von 4 Portionen).`
    }

    case 'get_calories': {
      const day = resolveDay(args.day as string | undefined)
      const [{ data: cl }, target] = await Promise.all([
        admin.from('calorie_logs').select('id, kcal, label, product_name, protein_g, carbs_g, fat_g, logged_at').eq('user_id', u.id).eq('day', day).order('logged_at'),
        calorieTargetFor(u.id)
      ])
      const logs = cl ?? []
      if (!logs.length) return `${u.display_name} hat am ${day} noch nichts eingetragen.${target ? ` Ziel: ${target} kcal.` : ''}`
      const total = Math.round(sum(logs.map(l => l.kcal)))
      const lines = logs.map(l => `  – ${sid(l.id)} ${l.product_name ?? l.label ?? 'Eintrag'}: ${Math.round(Number(l.kcal))} kcal`)
      return [
        `Kalorien ${u.display_name} am ${day}:`, ...lines,
        `Gesamt: ${total}${target ? ` / ${target} kcal (übrig ${target - total})` : ' kcal'}`,
        `Makros: P ${Math.round(sum(logs.map(l => l.protein_g)))} · KH ${Math.round(sum(logs.map(l => l.carbs_g)))} · F ${Math.round(sum(logs.map(l => l.fat_g)))} g`
      ].join('\n')
    }

    case 'list_meals': {
      const { data } = await admin.from('meals').select('name, kcal, items').eq('user_id', u.id).order('created_at', { ascending: false })
      if (!data?.length) return `${u.display_name} hat noch keine gespeicherten Mahlzeiten.`
      return `Mahlzeiten von ${u.display_name}:\n` + data.map(m => `  – ${m.name}: ${Math.round(Number(m.kcal))} kcal (${(m.items as Json[]).length} Zutaten)`).join('\n')
    }

    case 'log_saved_meal': {
      const day = resolveDay(args.day as string | undefined)
      const { data } = await admin.from('meals').select('*').eq('user_id', u.id)
      const q = String(args.meal ?? '').toLowerCase()
      const hits = (data ?? []).filter(m => m.name.toLowerCase().includes(q))
      if (!hits.length) throw new Error(`Mahlzeit "${args.meal}" nicht gefunden. Vorhanden: ${(data ?? []).map(m => m.name).join(', ') || 'keine'}`)
      if (hits.length > 1) throw new Error(`Mehrdeutig: ${hits.map(m => m.name).join(' | ')}`)
      const m = hits[0]
      const portion = args.portion != null ? Number(args.portion) : 1
      if (!(portion > 0 && portion <= 1)) throw new Error('portion muss zwischen 0 und 1 liegen.')
      const pct = Math.round(portion * 100)
      const kcal = Math.round(Number(m.kcal) * portion)
      const scale = (v: unknown) => v != null ? Math.round(Number(v) * portion * 10) / 10 : null
      const { error } = await admin.from('calorie_logs').insert({
        user_id: u.id, day, kcal, label: pct < 100 ? `${m.name} (${pct} %)` : m.name, source: 'meal',
        protein_g: scale(m.protein_g), carbs_g: scale(m.carbs_g), fat_g: scale(m.fat_g), image_url: m.image_url
      })
      if (error) throw new Error(error.message)
      return `✓ ${pct < 100 ? `${pct} % von ` : ''}Mahlzeit "${m.name}" (${kcal} kcal) für ${u.display_name} am ${day} eingetragen.`
    }

    case 'log_weight': {
      const kg = num(args.kg)
      if (kg == null || kg < 20 || kg > 400) throw new Error('kg muss zwischen 20 und 400 liegen.')
      const day = resolveDay(args.day as string | undefined)
      const measured_at = day === berlinDate() ? new Date().toISOString() : `${day}T08:00:00+02:00`
      const { error } = await admin.from('weight_logs').insert({ user_id: u.id, weight: kg, measured_at })
      if (error) throw new Error(error.message)
      return `✓ ${kg.toFixed(1)} kg für ${u.display_name} am ${day} eingetragen.`
    }

    case 'get_weight': {
      const { data } = await admin.from('weight_logs').select('id, weight, measured_at').eq('user_id', u.id).order('measured_at', { ascending: false }).limit(30)
      if (!data?.length) return `${u.display_name} hat noch keine Gewichtseinträge.`
      // einfacher EMA-Trend über die letzten Einträge (chronologisch)
      let ema: number | null = null
      const chrono = [...data].reverse()
      chrono.forEach(l => { ema = ema == null ? Number(l.weight) : 0.25 * Number(l.weight) + 0.75 * ema })
      const last = data.slice(0, 7).map(l => `  – ${sid(l.id)} ${deDate(l.measured_at)}: ${Number(l.weight).toFixed(1)} kg`)
      return `Gewicht ${u.display_name}: aktuell ${Number(data[0].weight).toFixed(1)} kg, Trend ${ema!.toFixed(1)} kg\nLetzte Einträge (ändern/löschen per update_weight/delete_weight):\n${last.join('\n')}`
    }

    case 'list_workouts': {
      const limit = Math.min(Math.max(Math.round(Number(args.limit ?? 10)), 1), 50)
      const data = (await userSessions(u.id, limit + 5)).slice(0, limit)
      if (!data.length) return `${u.display_name} hat noch keine Trainings.`
      return `Letzte Trainings von ${u.display_name} (Details per get_workout):\n` + data.map(s =>
        `  – ${sid(s.id)} ${deDate(s.started_at)}: ${s.day_title ?? '?'}${s.completed_at ? ` · ${Math.round((s.duration_seconds ?? 0) / 60)} min · ${Math.round(Number(s.total_volume)).toLocaleString('de-DE')} kg` : ' · ⏳ läuft noch'}`
      ).join('\n')
    }

    // ---- Kalorien verwalten ----
    case 'list_calorie_logs': {
      const from = args.from ? resolveDay(String(args.from)) : berlinDate(new Date(Date.now() - 6 * 86400000))
      const to = args.to ? resolveDay(String(args.to)) : berlinDate()
      const { data } = await admin.from('calorie_logs').select('id, day, kcal, label, product_name, logged_at')
        .eq('user_id', u.id).gte('day', from).lte('day', to).order('day', { ascending: false }).order('logged_at')
      let logs = data ?? []
      const q = String(args.query ?? '').trim().toLowerCase()
      if (q) logs = logs.filter(l => (l.label ?? '').toLowerCase().includes(q) || (l.product_name ?? '').toLowerCase().includes(q))
      if (!logs.length) return `Keine Kalorien-Einträge von ${u.display_name} im Zeitraum ${from} – ${to}${q ? ` mit "${args.query}"` : ''}.`
      const lines = [`Kalorien-Einträge ${u.display_name} (${from} – ${to}${q ? `, Filter "${args.query}"` : ''}):`]
      for (const d of [...new Set(logs.map(l => l.day))]) {
        const dayLogs = logs.filter(l => l.day === d)
        lines.push(`\n${d} · gesamt ${Math.round(sum(dayLogs.map(l => l.kcal)))} kcal`)
        dayLogs.forEach(l => lines.push(`  – ${sid(l.id)} ${l.product_name ?? l.label ?? 'Eintrag'}: ${Math.round(Number(l.kcal))} kcal`))
      }
      return lines.join('\n')
    }

    case 'update_calorie_log': {
      const row = await findCalorieLog(u.id, args.id)
      const patch: Json = {}
      if (args.scale != null) {
        const f = Number(args.scale)
        if (!(f > 0 && f <= 20)) throw new Error('scale muss zwischen 0 und 20 liegen.')
        patch.kcal = Math.round(Number(row.kcal) * f)
        for (const k of ['protein_g', 'carbs_g', 'fat_g', 'amount_g']) {
          if (row[k] != null) patch[k] = r1(Number(row[k]) * f)
        }
      }
      if (args.kcal != null) patch.kcal = Math.round(Number(args.kcal))
      if ('label' in args) patch.label = args.label == null ? null : String(args.label)
      if ('product_name' in args) patch.product_name = args.product_name == null ? null : String(args.product_name)
      for (const k of ['protein_g', 'carbs_g', 'fat_g', 'amount_g']) {
        if (k in args) patch[k] = args[k] == null ? null : num(args[k])
      }
      if (args.day) patch.day = resolveDay(String(args.day))
      if (!Object.keys(patch).length) throw new Error('Nichts zu ändern angegeben.')
      const { error } = await admin.from('calorie_logs').update(patch).eq('id', row.id)
      if (error) throw new Error(error.message)
      return `✓ Eintrag ${sid(row.id)} "${row.product_name ?? row.label ?? 'Eintrag'}" geändert (${Object.keys(patch).join(', ')}).`
    }

    case 'delete_calorie_logs': {
      const ids = (args.ids as unknown[] | undefined) ?? []
      if (!ids.length) throw new Error('Keine IDs angegeben.')
      const { data } = await admin.from('calorie_logs').select('*').eq('user_id', u.id).order('logged_at', { ascending: false }).limit(500)
      const rows = ids.map(x => matchId(data ?? [], x, 'Kalorien-Eintrag'))
      const { error } = await admin.from('calorie_logs').delete().in('id', rows.map(r => r.id))
      if (error) throw new Error(error.message)
      return `✓ Gelöscht: ${rows.map(r => `"${r.product_name ?? r.label ?? 'Eintrag'}" (${Math.round(Number(r.kcal))} kcal, ${r.day})`).join(', ')}`
    }

    case 'update_meal': {
      const m = await findMeal(u.id, args.meal)
      const patch: Json = {}
      if (args.new_name) patch.name = String(args.new_name).trim()
      const ing = args.ingredients as Json[] | undefined
      if (ing?.length) {
        const items = mapItems(ing)
        patch.items = items
        patch.kcal = Math.round(sum(items.map(i => i.kcal)))
        patch.protein_g = r1(sum(items.map(i => i.protein_g))) || null
        patch.carbs_g = r1(sum(items.map(i => i.carbs_g))) || null
        patch.fat_g = r1(sum(items.map(i => i.fat_g))) || null
      } else {
        if (args.kcal != null) patch.kcal = Math.round(Number(args.kcal))
        for (const k of ['protein_g', 'carbs_g', 'fat_g']) {
          if (k in args) patch[k] = args[k] == null ? null : num(args[k])
        }
      }
      if (!Object.keys(patch).length) throw new Error('Nichts zu ändern angegeben.')
      const { error } = await admin.from('meals').update(patch).eq('id', m.id)
      if (error) throw new Error(error.message)
      return `✓ Mahlzeit "${m.name}"${patch.name ? ` → "${patch.name}"` : ''} geändert (${Object.keys(patch).join(', ')}).`
    }

    case 'delete_meal': {
      const m = await findMeal(u.id, args.meal)
      const { error } = await admin.from('meals').delete().eq('id', m.id)
      if (error) throw new Error(error.message)
      return `✓ Mahlzeit "${m.name}" (${Math.round(Number(m.kcal))} kcal) gelöscht. Bereits geloggte Einträge bleiben erhalten.`
    }

    case 'get_calorie_settings': {
      const { data: st } = await admin.from('settings').select('*').eq('user_id', u.id).single()
      if (!st) return `Keine Einstellungen für ${u.display_name} gefunden.`
      const target = await calorieTargetFor(u.id)
      const goalTxt: Record<string, string> = { cut: 'Cut (−0,5 %/Woche)', lose: 'Abnehmen (−0,75 %/Woche)', maintain: 'Halten', lean_bulk: 'Lean Bulk (+0,2 %/Woche)' }
      return [
        `Kalorienziel-Einstellungen ${u.display_name}:`,
        `• Festes Ziel (Override): ${st.calorie_override != null ? `${st.calorie_override} kcal` : 'aus (automatische Berechnung)'}`,
        `• Zielart: ${goalTxt[st.goal_type ?? 'maintain'] ?? st.goal_type}`,
        `• Trainingskopplung: ${st.calorie_training_link ? 'an' : 'aus'}`,
        `• Geplante Trainings/Woche: ${st.planned_workouts ?? 'aus Plan abgeleitet'}`,
        `• Körperdaten: ${st.birth_year ? `Jahrgang ${st.birth_year}` : 'Jahrgang fehlt'}, ${st.height_cm ? `${st.height_cm} cm` : 'Größe fehlt'}, ${st.sex === 'f' ? 'weiblich' : 'männlich'}${st.goal_weight != null ? `, Zielgewicht ${st.goal_weight} kg` : ''}`,
        `→ Aktuelles Tagesziel: ${target != null ? `${target} kcal` : 'nicht berechenbar (Körperdaten/Gewicht fehlen)'}`
      ].join('\n')
    }

    case 'set_calorie_target': {
      const patch: Json = {}
      if ('kcal' in args) {
        const v = args.kcal == null ? null : Math.round(Number(args.kcal))
        patch.calorie_override = v && v > 0 ? v : null
      }
      if (args.goal_type != null) {
        if (!['cut', 'lose', 'maintain', 'lean_bulk'].includes(String(args.goal_type))) throw new Error('goal_type muss cut, lose, maintain oder lean_bulk sein.')
        patch.goal_type = String(args.goal_type)
      }
      if (args.calorie_training_link != null) patch.calorie_training_link = Boolean(args.calorie_training_link)
      if ('planned_workouts' in args) {
        const v = args.planned_workouts == null ? null : Math.round(Number(args.planned_workouts))
        if (v != null && (v < 0 || v > 14)) throw new Error('planned_workouts muss 0–14 sein.')
        patch.planned_workouts = v
      }
      if ('goal_weight' in args) patch.goal_weight = args.goal_weight == null ? null : num(args.goal_weight)
      if (!Object.keys(patch).length) throw new Error('Nichts zu ändern angegeben.')
      const { error } = await admin.from('settings').update(patch).eq('user_id', u.id)
      if (error) throw new Error(error.message)
      const target = await calorieTargetFor(u.id)
      return `✓ Einstellungen geändert (${Object.keys(patch).join(', ')}). Neues Tagesziel: ${target != null ? `${target} kcal` : 'nicht berechenbar'}.`
    }

    // ---- Krafttraining im Detail ----
    case 'get_workout': {
      const s = matchSession(await userSessions(u.id), args.workout)
      const logs = await sessionLogs([s.id])
      const lines = [
        `Training ${sid(s.id)} ${s.day_title ?? '?'} am ${deDate(s.started_at)}${s.completed_at ? '' : ' · ⏳ läuft noch'}${s.is_deload ? ' · Deload' : ''}:`,
        `• ${s.completed_at ? `Dauer ${Math.round((s.duration_seconds ?? 0) / 60)} min · ` : ''}Volumen ${Math.round(Number(s.total_volume)).toLocaleString('de-DE')} kg${s.mood ? ` · Stimmung ${s.mood}/5` : ''}`
      ]
      if (s.notes) lines.push(`• Notiz: ${s.notes}`)
      const byEx = new Map<string, typeof logs>()
      logs.forEach(l => { const k = l.exercise_name; if (!byEx.has(k)) byEx.set(k, []); byEx.get(k)!.push(l) })
      if (!byEx.size) lines.push('(keine Sätze geloggt)')
      for (const [exName, sets] of byEx) {
        lines.push(`\n${exName}:`)
        sets.sort((a, b) => a.set_number - b.set_number).forEach(l =>
          lines.push(`  ${l.set_number}. ${sid(l.id)} ${l.weight != null ? `${Number(l.weight)} kg` : '–'} × ${l.reps ?? '–'} ${l.completed ? '✓' : '○'}${l.is_failure ? ' · Failure' : ''}`))
      }
      lines.push('\nSätze korrigieren: update_set / delete_sets mit den Kurz-IDs.')
      return lines.join('\n')
    }

    case 'update_workout': {
      const s = matchSession(await userSessions(u.id), args.workout)
      const patch: Json = {}
      if ('notes' in args) patch.notes = args.notes == null ? null : String(args.notes)
      if ('mood' in args) {
        const m = args.mood == null ? null : Math.round(Number(args.mood))
        if (m != null && (m < 1 || m > 5)) throw new Error('mood muss 1–5 sein.')
        patch.mood = m
      }
      if (args.day_title) patch.day_title = String(args.day_title)
      if (!Object.keys(patch).length) throw new Error('Nichts zu ändern angegeben.')
      const { error } = await admin.from('workout_sessions').update(patch).eq('id', s.id)
      if (error) throw new Error(error.message)
      return `✓ Training ${sid(s.id)} vom ${deDate(s.started_at)} geändert (${Object.keys(patch).join(', ')}).`
    }

    case 'delete_workout': {
      const s = matchSession(await userSessions(u.id), args.workout)
      await admin.from('set_logs').delete().eq('session_id', s.id)
      const { error } = await admin.from('workout_sessions').delete().eq('id', s.id)
      if (error) throw new Error(error.message)
      await admin.rpc('recompute_user_stats', { p_uid: u.id })
      return `✓ Training "${s.day_title ?? '?'}" vom ${deDate(s.started_at)} samt Sätzen gelöscht, Statistiken neu berechnet.`
    }

    case 'update_set': {
      const sessions = await userSessions(u.id)
      const logs = await sessionLogs(sessions.map(x => x.id))
      const row = matchId(logs, args.id, 'Satz')
      const patch: Json = {}
      if ('weight' in args) patch.weight = args.weight == null ? null : num(args.weight)
      if ('reps' in args) patch.reps = args.reps == null ? null : Math.round(Number(args.reps))
      if (args.completed != null) patch.completed = Boolean(args.completed)
      if (args.is_failure != null) patch.is_failure = Boolean(args.is_failure)
      if (!Object.keys(patch).length) throw new Error('Nichts zu ändern angegeben.')
      const { error } = await admin.from('set_logs').update(patch).eq('id', row.id)
      if (error) throw new Error(error.message)
      const vol = await recalcVolume(row.session_id)
      return `✓ Satz ${row.set_number} von "${row.exercise_name}" geändert (${Object.keys(patch).join(', ')}). Neues Session-Volumen: ${Math.round(vol).toLocaleString('de-DE')} kg.`
    }

    case 'delete_sets': {
      const ids = (args.ids as unknown[] | undefined) ?? []
      if (!ids.length) throw new Error('Keine IDs angegeben.')
      const sessions = await userSessions(u.id)
      const logs = await sessionLogs(sessions.map(x => x.id))
      const rows = ids.map(x => matchId(logs, x, 'Satz'))
      const { error } = await admin.from('set_logs').delete().in('id', rows.map(r => r.id))
      if (error) throw new Error(error.message)
      for (const sidd of [...new Set(rows.map(r => r.session_id))]) await recalcVolume(sidd)
      return `✓ ${rows.length} Satz/Sätze gelöscht: ${rows.map(r => `${r.exercise_name} #${r.set_number}`).join(', ')}. Volumen neu berechnet.`
    }

    case 'exercise_history': {
      const sessions = (await userSessions(u.id, 100)).filter(s => s.completed_at)
      const logs = await sessionLogs(sessions.map(s => s.id))
      const q = String(args.exercise ?? '').trim().toLowerCase()
      const hits = logs.filter(l => l.completed && l.weight != null && l.reps != null && l.exercise_name.toLowerCase().includes(q))
      if (!hits.length) throw new Error(`Keine abgeschlossenen Sätze zu "${args.exercise}" gefunden.`)
      const names = [...new Set(hits.map(h => h.exercise_name))]
      if (names.length > 1) throw new Error(`"${args.exercise}" ist mehrdeutig: ${names.join(' | ')} – bitte genauer benennen.`)
      const e1rm = (w: number, r: number) => w * (1 + r / 30)
      const bySession = new Map<string, typeof hits>()
      hits.forEach(h => { if (!bySession.has(h.session_id)) bySession.set(h.session_id, []); bySession.get(h.session_id)!.push(h) })
      const limit = Math.min(Math.max(Math.round(Number(args.limit ?? 10)), 1), 50)
      const rows = sessions.filter(s => bySession.has(s.id)).slice(0, limit).map(s => {
        const best = bySession.get(s.id)!.reduce((a, b) => e1rm(Number(b.weight), Number(b.reps)) > e1rm(Number(a.weight), Number(a.reps)) ? b : a)
        return { date: deDate(s.completed_at!), sets: bySession.get(s.id)!.length, best, e: e1rm(Number(best.weight), Number(best.reps)) }
      })
      const pr = hits.reduce((a, b) => e1rm(Number(b.weight), Number(b.reps)) > e1rm(Number(a.weight), Number(a.reps)) ? b : a)
      return [
        `Verlauf "${names[0]}" (${u.display_name}, neueste zuerst):`,
        ...rows.map(r => `  – ${r.date}: Bester Satz ${Number(r.best.weight)} kg × ${r.best.reps} (${r.sets} Sätze, e1RM ~${Math.round(r.e)} kg)`),
        `🏆 Allzeit-PR: ${Number(pr.weight)} kg × ${pr.reps} (e1RM ~${Math.round(e1rm(Number(pr.weight), Number(pr.reps)))} kg)`
      ].join('\n')
    }

    case 'get_stats': {
      const [{ data: st }, { data: ub }, { data: bd }, { data: wt }] = await Promise.all([
        admin.from('user_stats').select('*').eq('user_id', u.id).limit(1),
        admin.from('user_badges').select('badge_code, earned_at').eq('user_id', u.id).order('earned_at', { ascending: false }),
        admin.from('badges').select('code, name, icon'),
        admin.from('weekly_targets').select('*').eq('user_id', u.id).eq('week_start', mondayISO()).limit(1)
      ])
      const s = st?.[0]
      if (!s) return `Noch keine Statistiken für ${u.display_name}.`
      const badgeName = (code: string) => { const b = (bd ?? []).find(x => x.code === code); return b ? `${b.icon} ${b.name}` : code }
      const w = wt?.[0]
      return [
        `Statistiken ${u.display_name}:`,
        `• Level ${s.level} · ${s.xp} XP`,
        `• Streak: ${s.current_streak} Tage (Rekord ${s.longest_streak})`,
        `• Trainings gesamt: ${s.total_workouts}${s.last_workout_date ? ` · zuletzt ${s.last_workout_date}` : ''}`,
        w ? `• Wochenziel: ${w.completed_workouts}/${w.target_workouts} Trainings${w.achieved ? ' ✅' : ''}` : '• Wochenziel: keins gesetzt (set_weekly_target)',
        (ub?.length ? `• Abzeichen (${ub.length}): ${ub.slice(0, 10).map(x => badgeName(x.badge_code)).join(', ')}${ub.length > 10 ? ' …' : ''}` : '• Noch keine Abzeichen')
      ].join('\n')
    }

    case 'set_weekly_target': {
      const n = Math.round(Number(args.workouts))
      if (!(n >= 1 && n <= 14)) throw new Error('workouts muss 1–14 sein.')
      const week = mondayISO()
      const { data: ex } = await admin.from('weekly_targets').select('id').eq('user_id', u.id).eq('week_start', week).limit(1)
      if (ex?.length) {
        const { error } = await admin.from('weekly_targets').update({ target_workouts: n }).eq('id', ex[0].id)
        if (error) throw new Error(error.message)
      } else {
        const { error } = await admin.from('weekly_targets').insert({ user_id: u.id, week_start: week, target_workouts: n })
        if (error) throw new Error(error.message)
      }
      return `✓ Wochenziel für die Woche ab ${week}: ${n} Trainings.`
    }

    // ---- Plan-Struktur ----
    case 'add_plan_day': {
      const { plan, days } = await loadPlan(u.id)
      const maxSort = Math.max(0, ...days.map(d => d.sort_order))
      const { error } = await admin.from('plan_days').insert({
        plan_id: plan.id, weekday: String(args.weekday), title: String(args.title),
        effort: args.effort ? String(args.effort) : null, sort_order: maxSort + 1
      })
      if (error) throw new Error(error.message)
      return `✓ Tag "${args.weekday} · ${args.title}" zum Plan "${plan.name}" hinzugefügt. Übungen per add_exercise ergänzen.`
    }

    case 'update_plan_day': {
      const { days } = await loadPlan(u.id)
      const d = matchDay(days, String(args.day))
      const patch: Json = {}
      if (args.weekday) patch.weekday = String(args.weekday)
      if (args.title) patch.title = String(args.title)
      if ('effort' in args) patch.effort = args.effort == null ? null : String(args.effort)
      if (Object.keys(patch).length) {
        const { error } = await admin.from('plan_days').update(patch).eq('id', d.id)
        if (error) throw new Error(error.message)
      }
      if (args.position != null) {
        const pos = Math.min(Math.max(Math.round(Number(args.position)), 1), days.length)
        const rest = days.filter(x => x.id !== d.id)
        rest.splice(pos - 1, 0, d)
        for (let i = 0; i < rest.length; i++) await admin.from('plan_days').update({ sort_order: i + 1 }).eq('id', rest[i].id)
        patch.position = pos
      }
      if (!Object.keys(patch).length) throw new Error('Nichts zu ändern angegeben.')
      return `✓ Tag "${d.weekday} · ${d.title}" geändert (${Object.keys(patch).join(', ')}).`
    }

    case 'remove_plan_day': {
      const { days, exs } = await loadPlan(u.id)
      const d = matchDay(days, String(args.day))
      const count = exs.filter(e => e.plan_day_id === d.id).length
      await admin.from('plan_exercises').delete().eq('plan_day_id', d.id)
      const { error } = await admin.from('plan_days').delete().eq('id', d.id)
      if (error) throw new Error(error.message)
      return `✓ Tag "${d.weekday} · ${d.title}" mit ${count} Übungen gelöscht.`
    }

    case 'move_exercise': {
      const { days, exs } = await loadPlan(u.id)
      const hits = matchExercises(exs, days, String(args.exercise), args.day as string | undefined)
      if (hits.length > 1) throw new Error(`"${args.exercise}" liegt an mehreren Tagen (${hits.map(h => dayLabel(days, h.plan_day_id)).join(', ')}) – bitte "day" angeben.`)
      const ex = hits[0]
      const target = args.to_day ? matchDay(days, String(args.to_day)) : days.find(d => d.id === ex.plan_day_id)!
      const list = exs.filter(e => e.plan_day_id === target.id && e.id !== ex.id).sort((a, b) => a.sort_order - b.sort_order)
      const pos = args.position != null ? Math.min(Math.max(Math.round(Number(args.position)), 1), list.length + 1) : list.length + 1
      list.splice(pos - 1, 0, ex)
      for (let i = 0; i < list.length; i++) {
        const patch: Json = { sort_order: i + 1 }
        if (list[i].id === ex.id) patch.plan_day_id = target.id
        await admin.from('plan_exercises').update(patch).eq('id', list[i].id)
      }
      return `✓ "${ex.name}" → ${target.weekday} · ${target.title}, Position ${pos}.`
    }

    // ---- Ausdauer / Cardio ----
    case 'list_cardio': {
      const limit = Math.min(Math.max(Math.round(Number(args.limit ?? 10)), 1), 50)
      let qy = admin.from('cardio_sessions').select('*').eq('user_id', u.id).order('performed_at', { ascending: false }).limit(limit)
      if (args.machine) qy = qy.ilike('machine', `%${String(args.machine)}%`)
      const { data } = await qy
      if (!data?.length) return `${u.display_name} hat noch keine Ausdauer-Einheiten${args.machine ? ` auf "${args.machine}"` : ''}.`
      return `Ausdauer ${u.display_name}${args.machine ? ` · ${args.machine}` : ''}:\n` + data.map(c =>
        `  – ${sid(c.id)} ${deDate(c.performed_at)}: ${c.machine} · ${Math.round(c.duration_seconds / 60)} min${fmtCardio(c) ? ` · ${fmtCardio(c)}` : ''}${c.notes ? ` · ${c.notes}` : ''}`
      ).join('\n')
    }

    case 'log_cardio': {
      const mins = Number(args.duration_minutes)
      if (!(mins > 0 && mins <= 600)) throw new Error('duration_minutes muss zwischen 0 und 600 liegen.')
      const day = resolveDay(args.day as string | undefined)
      const performed_at = day === berlinDate() ? new Date().toISOString() : `${day}T12:00:00Z`
      const row: Json = { user_id: u.id, machine: String(args.machine), duration_seconds: Math.round(mins * 60), performed_at, source: 'manual' }
      for (const k of CARDIO_FIELDS) if (args[k] != null) row[k] = num(args[k])
      if (args.notes) row.notes = String(args.notes)
      const { error } = await admin.from('cardio_sessions').insert(row)
      if (error) throw new Error(error.message)
      return `✓ ${args.machine} ${Math.round(mins)} min für ${u.display_name} am ${day} eingetragen${fmtCardio(row) ? ` (${fmtCardio(row)})` : ''}.`
    }

    case 'update_cardio': {
      const { data } = await admin.from('cardio_sessions').select('*').eq('user_id', u.id).order('performed_at', { ascending: false }).limit(200)
      const row = matchId(data ?? [], args.id, 'Ausdauer-Einheit')
      const patch: Json = {}
      if (args.machine) patch.machine = String(args.machine)
      if (args.duration_minutes != null) {
        const mins = Number(args.duration_minutes)
        if (!(mins > 0 && mins <= 600)) throw new Error('duration_minutes muss zwischen 0 und 600 liegen.')
        patch.duration_seconds = Math.round(mins * 60)
      }
      if (args.day) patch.performed_at = `${resolveDay(String(args.day))}T12:00:00Z`
      for (const k of CARDIO_FIELDS) if (k in args) patch[k] = args[k] == null ? null : num(args[k])
      if ('notes' in args) patch.notes = args.notes == null ? null : String(args.notes)
      if (!Object.keys(patch).length) throw new Error('Nichts zu ändern angegeben.')
      const { error } = await admin.from('cardio_sessions').update(patch).eq('id', row.id)
      if (error) throw new Error(error.message)
      return `✓ Ausdauer-Einheit ${sid(row.id)} (${row.machine}, ${deDate(row.performed_at)}) geändert (${Object.keys(patch).join(', ')}).`
    }

    case 'delete_cardio': {
      const { data } = await admin.from('cardio_sessions').select('*').eq('user_id', u.id).order('performed_at', { ascending: false }).limit(200)
      const row = matchId(data ?? [], args.id, 'Ausdauer-Einheit')
      const { error } = await admin.from('cardio_sessions').delete().eq('id', row.id)
      if (error) throw new Error(error.message)
      return `✓ ${row.machine} vom ${deDate(row.performed_at)} (${Math.round(row.duration_seconds / 60)} min) gelöscht.`
    }

    // ---- Gewicht & Körpermaße ----
    case 'update_weight': {
      const { data } = await admin.from('weight_logs').select('*').eq('user_id', u.id).order('measured_at', { ascending: false }).limit(200)
      const row = matchId(data ?? [], args.id, 'Gewichtseintrag')
      const patch: Json = {}
      if (args.kg != null) {
        const kg = num(args.kg)
        if (kg == null || kg < 20 || kg > 400) throw new Error('kg muss zwischen 20 und 400 liegen.')
        patch.weight = kg
      }
      if (args.day) {
        const day = resolveDay(String(args.day))
        patch.measured_at = day === berlinDate() ? new Date().toISOString() : `${day}T08:00:00Z`
      }
      if (!Object.keys(patch).length) throw new Error('Nichts zu ändern angegeben.')
      const { error } = await admin.from('weight_logs').update(patch).eq('id', row.id)
      if (error) throw new Error(error.message)
      return `✓ Gewichtseintrag vom ${deDate(row.measured_at)} geändert (${Object.keys(patch).join(', ')}).`
    }

    case 'delete_weight': {
      const { data } = await admin.from('weight_logs').select('*').eq('user_id', u.id).order('measured_at', { ascending: false }).limit(200)
      const row = matchId(data ?? [], args.id, 'Gewichtseintrag')
      const { error } = await admin.from('weight_logs').delete().eq('id', row.id)
      if (error) throw new Error(error.message)
      return `✓ Gewichtseintrag ${Number(row.weight).toFixed(1)} kg vom ${deDate(row.measured_at)} gelöscht.`
    }

    case 'log_measurement': {
      const v = num(args.value)
      if (v == null || v <= 0) throw new Error('value muss > 0 sein.')
      const day = resolveDay(args.day as string | undefined)
      const measured_at = day === berlinDate() ? new Date().toISOString() : `${day}T08:00:00Z`
      const { error } = await admin.from('body_measurements').insert({
        user_id: u.id, metric: String(args.metric), value: v,
        unit: args.unit ? String(args.unit) : 'cm', measured_at, note: args.note ? String(args.note) : null
      })
      if (error) throw new Error(error.message)
      return `✓ ${args.metric}: ${v} ${args.unit ?? 'cm'} für ${u.display_name} am ${day} eingetragen.`
    }

    case 'list_measurements': {
      const limit = Math.min(Math.max(Math.round(Number(args.limit ?? 20)), 1), 100)
      let qy = admin.from('body_measurements').select('*').eq('user_id', u.id).order('measured_at', { ascending: false }).limit(limit)
      if (args.metric) qy = qy.ilike('metric', `%${String(args.metric)}%`)
      const { data } = await qy
      if (!data?.length) return `${u.display_name} hat noch keine Körpermaße${args.metric ? ` für "${args.metric}"` : ''}.`
      return `Körpermaße ${u.display_name}:\n` + data.map(m =>
        `  – ${sid(m.id)} ${deDate(m.measured_at)}: ${m.metric} ${Number(m.value)} ${m.unit}${m.note ? ` · ${m.note}` : ''}`
      ).join('\n')
    }

    case 'delete_measurement': {
      const { data } = await admin.from('body_measurements').select('*').eq('user_id', u.id).order('measured_at', { ascending: false }).limit(200)
      const row = matchId(data ?? [], args.id, 'Körpermaß')
      const { error } = await admin.from('body_measurements').delete().eq('id', row.id)
      if (error) throw new Error(error.message)
      return `✓ ${row.metric} (${Number(row.value)} ${row.unit}) vom ${deDate(row.measured_at)} gelöscht.`
    }

    // ---- Tagebuch, Ziele, Einstellungen ----
    case 'list_diary': {
      const limit = Math.min(Math.max(Math.round(Number(args.limit ?? 10)), 1), 50)
      const { data } = await admin.from('diary_entries').select('*').eq('user_id', u.id).order('entry_date', { ascending: false }).limit(limit)
      if (!data?.length) return `${u.display_name} hat noch keine Tagebuch-Einträge.`
      return `Tagebuch ${u.display_name}:\n` + data.map(d =>
        `  – ${d.entry_date}${d.mood ? ` (Stimmung ${d.mood}/5)` : ''}: ${d.content}`
      ).join('\n')
    }

    case 'write_diary': {
      const day = resolveDay(args.day as string | undefined)
      const text = String(args.text ?? '').trim()
      if (!text) throw new Error('text fehlt.')
      const mood = args.mood == null ? null : Math.round(Number(args.mood))
      if (mood != null && (mood < 1 || mood > 5)) throw new Error('mood muss 1–5 sein.')
      const { data: ex } = await admin.from('diary_entries').select('id').eq('user_id', u.id).eq('entry_date', day).limit(1)
      if (ex?.length) {
        const { error } = await admin.from('diary_entries').update({ content: text, mood }).eq('id', ex[0].id)
        if (error) throw new Error(error.message)
        return `✓ Tagebuch-Eintrag für ${day} überschrieben.`
      }
      const { error } = await admin.from('diary_entries').insert({ user_id: u.id, entry_date: day, content: text, mood })
      if (error) throw new Error(error.message)
      return `✓ Tagebuch-Eintrag für ${day} angelegt.`
    }

    case 'delete_diary': {
      const day = resolveDay(String(args.day))
      const { data: ex } = await admin.from('diary_entries').select('id').eq('user_id', u.id).eq('entry_date', day).limit(1)
      if (!ex?.length) throw new Error(`Kein Tagebuch-Eintrag am ${day}.`)
      const { error } = await admin.from('diary_entries').delete().eq('id', ex[0].id)
      if (error) throw new Error(error.message)
      return `✓ Tagebuch-Eintrag vom ${day} gelöscht.`
    }

    case 'list_goals': {
      const { data } = await admin.from('goals').select('*').eq('user_id', u.id)
      if (!data?.length) return `${u.display_name} hat noch keine Ziele. Anlegen per set_goal.`
      return `Ziele ${u.display_name}:\n` + data.map(g =>
        `  – ${g.title}: ${g.current_value ?? '–'}${g.target_value != null ? ` / ${g.target_value}` : ''}${g.unit ? ` ${g.unit}` : ''}${g.due_date ? ` · bis ${g.due_date}` : ''}${g.achieved ? ' ✅' : ''}`
      ).join('\n')
    }

    case 'set_goal': {
      const title = String(args.title ?? '').trim()
      if (!title) throw new Error('title fehlt.')
      const { data } = await admin.from('goals').select('*').eq('user_id', u.id)
      const hits = (data ?? []).filter(g => g.title.toLowerCase().includes(title.toLowerCase()))
      const patch: Json = {}
      if ('target_value' in args) patch.target_value = args.target_value == null ? null : num(args.target_value)
      if ('current_value' in args) patch.current_value = args.current_value == null ? null : num(args.current_value)
      if (args.unit != null) patch.unit = String(args.unit)
      if ('due_date' in args) patch.due_date = args.due_date == null ? null : resolveDay(String(args.due_date))
      if (args.achieved != null) patch.achieved = Boolean(args.achieved)
      if (hits.length > 1) throw new Error(`Mehrdeutig: ${hits.map(g => g.title).join(' | ')}`)
      if (hits.length === 1) {
        if (!Object.keys(patch).length) throw new Error('Nichts zu ändern angegeben.')
        const { error } = await admin.from('goals').update(patch).eq('id', hits[0].id)
        if (error) throw new Error(error.message)
        return `✓ Ziel "${hits[0].title}" aktualisiert (${Object.keys(patch).join(', ')}).`
      }
      const { error } = await admin.from('goals').insert({ user_id: u.id, title, achieved: false, ...patch })
      if (error) throw new Error(error.message)
      return `✓ Neues Ziel "${title}" angelegt.`
    }

    case 'delete_goal': {
      const title = String(args.title ?? '').trim().toLowerCase()
      const { data } = await admin.from('goals').select('*').eq('user_id', u.id)
      const hits = (data ?? []).filter(g => g.title.toLowerCase().includes(title))
      if (!hits.length) throw new Error(`Ziel "${args.title}" nicht gefunden.`)
      if (hits.length > 1) throw new Error(`Mehrdeutig: ${hits.map(g => g.title).join(' | ')}`)
      const { error } = await admin.from('goals').delete().eq('id', hits[0].id)
      if (error) throw new Error(error.message)
      return `✓ Ziel "${hits[0].title}" gelöscht.`
    }

    case 'get_settings': {
      const { data: st } = await admin.from('settings').select('*').eq('user_id', u.id).single()
      if (!st) return `Keine Einstellungen für ${u.display_name} gefunden.`
      return [
        `Einstellungen ${u.display_name}:`,
        `• Pause: ${st.default_rest_seconds} s · Sound ${st.sound_enabled ? 'an' : 'aus'} · Vibration ${st.vibration_enabled ? 'an' : 'aus'} · Benachrichtigungen ${st.notifications_enabled ? 'an' : 'aus'}`,
        `• Körperdaten: ${st.birth_year ? `Jahrgang ${st.birth_year}` : 'Jahrgang fehlt'}, ${st.height_cm ? `${st.height_cm} cm` : 'Größe fehlt'}, ${st.sex === 'f' ? 'weiblich' : 'männlich'}`,
        `• Kalorien: ${st.calorie_override != null ? `festes Ziel ${st.calorie_override} kcal` : `automatisch (${st.goal_type ?? 'maintain'})`} – Details per get_calorie_settings`
      ].join('\n')
    }

    case 'update_settings': {
      const patch: Json = {}
      if (args.default_rest_seconds != null) {
        const v = Math.round(Number(args.default_rest_seconds))
        if (v < 15 || v > 600) throw new Error('default_rest_seconds muss 15–600 sein.')
        patch.default_rest_seconds = v
      }
      for (const k of ['sound_enabled', 'vibration_enabled', 'notifications_enabled']) {
        if (args[k] != null) patch[k] = Boolean(args[k])
      }
      if (args.birth_year != null) {
        const v = Math.round(Number(args.birth_year))
        if (v < 1920 || v > 2020) throw new Error('birth_year unplausibel.')
        patch.birth_year = v
      }
      if (args.height_cm != null) {
        const v = num(args.height_cm)
        if (v == null || v < 100 || v > 250) throw new Error('height_cm muss 100–250 sein.')
        patch.height_cm = v
      }
      if (args.sex != null) {
        if (!['m', 'f'].includes(String(args.sex))) throw new Error('sex muss "m" oder "f" sein.')
        patch.sex = String(args.sex)
      }
      if (!Object.keys(patch).length) throw new Error('Nichts zu ändern angegeben.')
      const { error } = await admin.from('settings').update(patch).eq('user_id', u.id)
      if (error) throw new Error(error.message)
      return `✓ Einstellungen geändert: ${Object.keys(patch).join(', ')}.`
    }

    default:
      throw new Error(`Unbekanntes Tool: ${name}`)
  }
}

// ---------- MCP über Streamable HTTP ----------
Deno.serve(async (req) => {
  const url = new URL(req.url)
  // Auth: geheimer Key als Query-Parameter (liegt in app_secrets, nicht im Code)
  const { data: secret } = await admin.from('app_secrets').select('value').eq('name', 'mcp_key').single()
  if (!secret?.value || url.searchParams.get('key') !== secret.value) {
    return respond({ error: 'Unauthorized' }, 401)
  }
  if (req.method === 'GET') return new Response(null, { status: 405 })
  if (req.method === 'DELETE') return new Response(null, { status: 200 })
  if (req.method !== 'POST') return respond({ error: 'Nur POST' }, 405)

  let msg: Json
  try { msg = await req.json() } catch { return respond(rpcError(null, -32700, 'Parse error'), 400) }

  const id = (msg as Json).id
  const method = String((msg as Json).method ?? '')
  const params = ((msg as Json).params ?? {}) as Json

  // Notifications (ohne id) → 202 ohne Body
  if (id === undefined && method.startsWith('notifications/')) return new Response(null, { status: 202 })

  try {
    switch (method) {
      case 'initialize':
        return respond(rpcResult(id, {
          protocolVersion: (params.protocolVersion as string) || '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'fitness-app', title: 'Fitness-App (David & Svenja)', version: '2.0.0' },
          instructions: 'Voller Zugriff auf die Fitness-App von David & Svenja. Jedes Tool braucht user="david" oder "svenja" – im Zweifel nachfragen. Bereiche: Trainingsplan (Tage & Übungen anlegen/ändern/verschieben/löschen), Krafttrainings (get_workout zeigt Sätze mit Kurz-IDs → update_set/delete_sets korrigieren, update_workout/delete_workout, exercise_history für PRs), Ausdauer (list/log/update/delete_cardio), Kalorien (loggen, get_calories/list_calorie_logs zeigen Kurz-IDs [xxxxxxxx] → update_calorie_log/delete_calorie_logs; Ziel per get_calorie_settings/set_calorie_target), Mahlzeiten (save/update/delete_meal, log_saved_meal auch anteilig: portion 0.25), Gewicht & Körpermaße (log/update/delete), Tagebuch, Ziele, Wochenziel, Statistiken, Einstellungen. Bei Zutaten Kalorien/Makros selbst recherchieren und mitgeben; Mealie-Rezepte: Nährwerte aus Mealie holen, dann save_meal oder log_ingredients. Falsche oder doppelte Einträge direkt korrigieren statt einen Gegeneintrag zu loggen.'
        }))
      case 'ping':
        return respond(rpcResult(id, {}))
      case 'tools/list':
        return respond(rpcResult(id, { tools: TOOLS }))
      case 'tools/call': {
        try {
          const text = await callTool(String(params.name), (params.arguments ?? {}) as Json)
          return respond(rpcResult(id, { content: [{ type: 'text', text }] }))
        } catch (e) {
          return respond(rpcResult(id, { content: [{ type: 'text', text: `Fehler: ${(e as Error).message}` }], isError: true }))
        }
      }
      default:
        return respond(rpcError(id, -32601, `Method not found: ${method}`))
    }
  } catch (e) {
    console.error(e)
    return respond(rpcError(id, -32603, 'Internal error'), 500)
  }
})
