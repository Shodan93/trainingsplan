import { useSyncExternalStore } from 'react'
import { supabase } from './supabase'
import { createOutbox, OutboxOp } from './outbox'
import { isNetworkError } from './utils'

// Anbindung der Warteschlange an Supabase + localStorage (siehe outbox.ts)
const KEY = 'outbox-v1'

export const outbox = createOutbox(
  {
    load() { try { return JSON.parse(localStorage.getItem(KEY) ?? '[]') as OutboxOp[] } catch { return [] } },
    save(ops) { try { localStorage.setItem(KEY, JSON.stringify(ops)) } catch { /* Speicher voll/gesperrt */ } }
  },
  async (op) => {
    const { error, status } = await supabase.from(op.table).upsert(op.row, { onConflict: op.onConflict })
    if (!error) return 'ok'
    // Netz weg, Sitzung wird gerade erneuert oder Server kurz überlastet → später erneut
    if (isNetworkError(error) || !status || status === 401 || status === 408 || status === 429 || status >= 500) return 'retry'
    console.error('Eintrag konnte nicht gespeichert werden und wurde verworfen:', op, error)
    return 'drop'
  }
)

let started = false
// Einmal beim App-Start: nachsenden, sobald wieder Netz da ist / die App nach vorn kommt
export function startSync(onChange: (report: { sent: number; dropped: number }) => void) {
  if (started) return
  started = true
  const kick = async () => {
    if (!outbox.count()) return
    const r = await outbox.flush()
    if (r.sent || r.dropped) onChange(r)
  }
  window.addEventListener('online', kick)
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') kick() })
  window.setInterval(kick, 20_000)
  kick()
}

const subscribe = (fn: () => void) => outbox.subscribe(fn)
// Anzahl noch nicht gesendeter Einträge (für die Statusanzeige)
export function useOutboxCount(): number {
  return useSyncExternalStore(subscribe, () => outbox.count())
}
// Wartende Zeilen einer Tabelle – damit Listen sie schon anzeigen können
let cache: { ops: OutboxOp[]; byTable: Record<string, Record<string, unknown>[]> } = { ops: [], byTable: {} }
export function usePendingRows<T>(table: string): T[] {
  return useSyncExternalStore(subscribe, () => {
    const ops = outbox.pending()
    if (cache.ops !== ops) cache = { ops, byTable: {} }
    return (cache.byTable[table] ??= ops.filter(o => o.table === table).map(o => o.row)) as T[]
  })
}
