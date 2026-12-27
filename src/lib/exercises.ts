// Kleine Übungsbibliothek für Vorschläge beim Anlegen (Name → Muskelgruppe).
// Eigene, bereits verwendete Übungen werden zur Laufzeit ergänzt und zuerst gezeigt.
export type ExerciseHint = { name: string; muscle_group: string }

const L = (group: string, names: string[]): ExerciseHint[] => names.map(name => ({ name, muscle_group: group }))

export const EXERCISE_LIBRARY: ExerciseHint[] = [
  ...L('push', ['Bankdrücken', 'Schrägbankdrücken', 'Kurzhantel-Bankdrücken', 'Schrägbank Kurzhantel', 'Brustpresse Maschine',
    'Butterfly', 'Kabelzug Flys', 'Dips', 'Liegestütze', 'Schulterdrücken Kurzhantel', 'Schulterdrücken Maschine',
    'Military Press', 'Seitheben Kurzhantel', 'Seitheben Kabel', 'Frontheben']),
  ...L('pull', ['Klimmzüge', 'Latzug weit', 'Latzug eng', 'Rudern Kabel', 'Rudern Maschine', 'Langhantelrudern',
    'Kurzhantelrudern einarmig', 'T-Bar Rudern', 'Face Pulls', 'Reverse Butterfly', 'Überzüge Kabel', 'Shrugs']),
  ...L('arms', ['Bizeps Curl Kurzhantel', 'Bizeps Curl SZ-Stange', 'Hammer Curls', 'Kabel-Curls', 'Preacher Curl',
    'Trizeps Pushdown', 'Trizeps Überkopf Kabel', 'French Press', 'Trizeps Dips Bank', 'Unterarm-Curls']),
  ...L('legs', ['Kniebeuge', 'Frontkniebeuge', 'Beinpresse', 'Hackenschmidt', 'Bulgarian Split Squat', 'Ausfallschritte',
    'Beinstrecker', 'Beinbeuger liegend', 'Beinbeuger sitzend', 'Wadenheben stehend', 'Wadenheben sitzend', 'Goblet Squat']),
  ...L('glutes', ['Hip Thrust', 'Glute Drive Maschine', 'Glute Bridge', 'Abduktoren Maschine', 'Kickbacks Kabel', 'Step-ups']),
  ...L('posterior', ['Kreuzheben', 'Rumänisches Kreuzheben', 'Good Mornings', 'Hyperextensions', 'Rückenstrecker Maschine']),
  ...L('core', ['Plank', 'Seitstütz', 'Cable Crunch', 'Beinheben hängend', 'Ab Wheel', 'Russian Twist', 'Pallof Press', 'Dead Bug']),
  ...L('prehab', ['Außenrotation Kabel', 'Band Pull-Aparts', 'Scapula Push-ups', 'YTW', 'Cat-Cow', 'Hüftmobilisation']),
  ...L('home', ['Liegestütze erhöht', 'Bird Dog', 'Glute Bridge einbeinig', 'Wandsitz', 'Superman'])
]

// Vorschläge zu einer Eingabe: eigene Übungen zuerst, dann Bibliothek; Treffer
// am Wortanfang vor Treffern mitten im Wort.
export function suggestExercises(query: string, own: ExerciseHint[], max = 6): ExerciseHint[] {
  const q = query.trim().toLowerCase()
  if (q.length < 2) return []
  const seen = new Set<string>()
  const pool = [...own, ...EXERCISE_LIBRARY].filter(e => {
    const k = e.name.toLowerCase()
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
  const rank = (e: ExerciseHint) => {
    const n = e.name.toLowerCase()
    if (n === q) return -1                                     // exakt getippt → kein Vorschlag nötig
    if (n.startsWith(q)) return 0
    if (n.split(/[\s-]+/).some(w => w.startsWith(q))) return 1
    if (n.includes(q)) return 2
    return -1
  }
  return pool.map((e, i) => ({ e, r: rank(e), i })).filter(x => x.r >= 0)
    .sort((a, b) => a.r - b.r || a.i - b.i).slice(0, max).map(x => x.e)
}
