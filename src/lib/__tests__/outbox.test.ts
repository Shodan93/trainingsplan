import { describe, it, expect } from 'vitest'
import { createOutbox, OutboxOp, ExecResult } from '../outbox'

function setup(results: ExecResult[] | ((op: OutboxOp) => ExecResult | Promise<ExecResult>)) {
  let saved: OutboxOp[] = []
  const calls: OutboxOp[] = []
  const queue = Array.isArray(results) ? [...results] : null
  const box = createOutbox(
    { load: () => saved, save: (ops) => { saved = JSON.parse(JSON.stringify(ops)) } },
    async (op) => { calls.push(op); return queue ? (queue.shift() ?? 'ok') : (results as (op: OutboxOp) => ExecResult)(op) }
  )
  return { box, calls, stored: () => saved }
}
const op = (key: string, row: Record<string, unknown> = {}) => ({ key, table: 't', onConflict: 'id', row })

describe('Warteschlange', () => {
  it('sendet Einträge der Reihe nach und leert sich', async () => {
    const { box, calls, stored } = setup(['ok', 'ok'])
    box.enqueue(op('a')); box.enqueue(op('b'))
    expect(stored()).toHaveLength(2)
    const r = await box.flush()
    expect(r).toEqual({ sent: 2, dropped: 0, left: 0 })
    expect(calls.map(c => c.key)).toEqual(['a', 'b'])
    expect(stored()).toHaveLength(0)
  })

  it('behält Einträge bei Netzfehler und sendet sie später nach', async () => {
    const { box, stored } = setup(['retry', 'ok', 'ok'])
    box.enqueue(op('a')); box.enqueue(op('b'))
    const first = await box.flush()
    expect(first).toEqual({ sent: 0, dropped: 0, left: 2 })
    expect(stored()[0].tries).toBe(1)
    const second = await box.flush()
    expect(second).toEqual({ sent: 2, dropped: 0, left: 0 })
  })

  it('gleicher Datensatz: der neueste Stand gewinnt, es bleibt ein Eintrag', async () => {
    const { box, calls } = setup(['ok'])
    box.enqueue(op('set|1', { reps: 8 }))
    box.enqueue(op('set|1', { reps: 10 }))
    expect(box.count()).toBe(1)
    await box.flush()
    expect(calls).toHaveLength(1)
    expect(calls[0].row.reps).toBe(10)
  })

  it('verwirft Einträge, die der Server endgültig ablehnt, und macht weiter', async () => {
    const { box } = setup(['drop', 'ok'])
    box.enqueue(op('a')); box.enqueue(op('b'))
    expect(await box.flush()).toEqual({ sent: 1, dropped: 1, left: 0 })
  })

  it('wertet einen Absturz beim Senden als „später erneut"', async () => {
    const { box } = setup(() => { throw new Error('Failed to fetch') })
    box.enqueue(op('a'))
    expect((await box.flush()).left).toBe(1)
  })

  it('während des Sendens neu eingereihter Stand bleibt erhalten', async () => {
    let box!: ReturnType<typeof createOutbox>
    let n = 0
    const s = setup((o) => { if (n++ === 0) box.enqueue(op(o.key, { reps: 12 })); return 'ok' })
    box = s.box
    box.enqueue(op('set|1', { reps: 8 }))
    await box.flush()
    expect(s.calls.map(c => c.row.reps)).toEqual([8, 12])
    expect(box.count()).toBe(0)
  })

  it('discard entfernt passende wartende Einträge', () => {
    const { box } = setup([])
    box.enqueue(op('set|s1|e1|1', { session_id: 's1' })); box.enqueue(op('set|s2|e1|1', { session_id: 's2' }))
    box.discard(o => o.row.session_id === 's1')
    expect(box.pending().map(o => o.key)).toEqual(['set|s2|e1|1'])
  })

  it('lädt wartende Einträge beim Start aus dem Speicher', () => {
    let saved: OutboxOp[] = [{ key: 'a', table: 't', onConflict: 'id', row: {}, ts: 1, tries: 0 }]
    const box = createOutbox({ load: () => saved, save: (o) => { saved = o } }, async () => 'ok')
    expect(box.count()).toBe(1)
  })
})
