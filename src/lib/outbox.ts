// Warteschlange für Schreibzugriffe: Einträge (Sätze, Kalorien, Gewicht) werden
// zuerst im Gerät gesichert und dann gesendet. Scheitert das Senden am Netz,
// bleibt der Eintrag liegen und wird später automatisch nachgesendet – im
// Studio mit schlechtem Empfang geht so nichts mehr verloren.
//
// Der Kern ist bewusst frei von Supabase/DOM (testbar): Speicher und
// Ausführung werden von außen hineingereicht.

export type OutboxOp = {
  key: string                      // gleiche key = gleicher Datensatz → neuester Stand gewinnt
  table: string
  onConflict: string
  row: Record<string, unknown>
  ts: number
  tries: number
}
export type ExecResult = 'ok' | 'retry' | 'drop'
export type Executor = (op: OutboxOp) => Promise<ExecResult>
export type OutboxStore = { load(): OutboxOp[]; save(ops: OutboxOp[]): void }

export function createOutbox(store: OutboxStore, exec: Executor) {
  let ops: OutboxOp[] = store.load()
  let flushing: Promise<FlushReport> | null = null
  const subs = new Set<() => void>()
  const emit = () => subs.forEach(fn => fn())
  const persist = () => { store.save(ops); emit() }

  type FlushReport = { sent: number; dropped: number; left: number }

  function enqueue(op: Omit<OutboxOp, 'ts' | 'tries'>) {
    ops = [...ops.filter(o => o.key !== op.key), { ...op, ts: Date.now(), tries: 0 }]
    persist()
  }

  // Wartende Einträge verwerfen (z. B. wenn der Satz/das Training gelöscht wurde)
  function discard(match: (op: OutboxOp) => boolean) {
    const before = ops.length
    ops = ops.filter(o => !match(o))
    if (ops.length !== before) persist()
  }

  async function run(): Promise<FlushReport> {
    let sent = 0, dropped = 0
    // Reihenfolge wahren; beim ersten Netzfehler abbrechen (später erneut)
    while (ops.length) {
      const op = ops[0]
      let res: ExecResult
      try { res = await exec(op) } catch { res = 'retry' }
      // Wurde derselbe Datensatz währenddessen neu eingereiht, gilt der neue
      // Stand: dann steht unter dem Schlüssel ein ANDERES Objekt in der Liste
      // (Vergleich per Identität – Zeitstempel können in derselben Millisekunde gleich sein).
      const unchanged = ops.find(o => o.key === op.key) === op
      if (res === 'retry') {
        if (unchanged) { op.tries++; store.save(ops) }
        break
      }
      if (unchanged) ops = ops.filter(o => o !== op)
      if (res === 'ok') sent++; else dropped++
      persist()
    }
    return { sent, dropped, left: ops.length }
  }

  function flush(): Promise<FlushReport> {
    if (!flushing) flushing = run().finally(() => { flushing = null })
    return flushing
  }

  return {
    enqueue, discard, flush,
    pending: () => ops,
    count: () => ops.length,
    subscribe(fn: () => void) { subs.add(fn); return () => { subs.delete(fn) } }
  }
}

export type Outbox = ReturnType<typeof createOutbox>
