// Keyword search: the backup that always works, even with no meaning-search model.
//
// Unlike the old name matching, it looks at the WHOLE memory (its description and
// notes too), and it treats different forms of a word as the same word
// ("swords", "sword"; "burning", "burned", "burn").
//
// It uses BM25, the classic way search engines rank documents:
//   * a word that appears in a memory counts for more if it is RARE across the
//     world (every memory says "the", few say "katana");
//   * saying a word many times helps, but less and less each time;
//   * long memories don't win just because they contain more words.

/** Common words that say nothing about what a memory is about. */
const STOP_WORDS = new Set(
  (
    'a about above after again against all also am an and any are as at be because been before being below between both but by ' +
    'can could did do does doing down during each few for from further had has have having he her here hers herself him ' +
    'himself his how i if in into is it its itself just let me more most my myself no nor not now of off on once only or ' +
    'other our ours ourselves out over own same she should so some such than that the their theirs them themselves then ' +
    'there these they this those through to too under until up very was we were what when where which while who whom why ' +
    'will with would you your yours yourself yourselves one two get got like back still even much many well say said says ' +
    'look looks looked go goes went come came see saw know knew think thought into onto upon yes yeah okay ok oh'
  ).split(' ')
)

/**
 * Cuts a word down to a rough root so different forms match: "swords" → "sword",
 * "burning"/"burned" → "burn", "cities" → "city". It is deliberately simple; it only
 * has to give the same root for the same word, not a correct dictionary form.
 */
export function stem(word: string): string {
  let w = word
  if (w.length > 4 && w.endsWith('ies')) w = w.slice(0, -3) + 'y'
  else if (w.length > 4 && w.endsWith('sses')) w = w.slice(0, -2)
  else if (w.length > 3 && w.endsWith('s') && !/(ss|us|is)$/.test(w)) w = w.slice(0, -1)
  if (w.length > 5 && w.endsWith('ing')) w = w.slice(0, -3)
  else if (w.length > 4 && w.endsWith('ed')) w = w.slice(0, -2)
  if (w.length > 4 && w.endsWith('e')) w = w.slice(0, -1)
  // "running" → "runn" → "run"
  if (w.length > 3 && w[w.length - 1] === w[w.length - 2] && !/[aeiouls]/.test(w[w.length - 1])) w = w.slice(0, -1)
  return w
}

/** The meaningful words of a text, as roots. */
export function words(text: string): string[] {
  const out: string[] = []
  for (const raw of text.toLowerCase().split(/[^\p{L}\p{N}']+/u)) {
    const w = raw.replace(/'s$/, '').replace(/'/g, '')
    if (w.length < 3 || STOP_WORDS.has(w) || /^\d+$/.test(w)) continue
    out.push(stem(w))
  }
  return out
}

export interface KeywordDoc {
  key: string
  text: string
}

const K1 = 1.2
const B = 0.75

/**
 * Scores each document against the query texts. `queries` are the recent messages,
 * newest LAST; words from newer messages count a little more. Returns a score from
 * 0 to 1 for every document that shares at least one word with the scene.
 */
export function keywordScores(docs: KeywordDoc[], queries: string[]): Map<string, number> {
  const result = new Map<string, number>()
  if (docs.length === 0) return result

  // How much each query word counts: newer messages weigh more, up to 1.
  const queryWeight = new Map<string, number>()
  queries.forEach((q, i) => {
    const weight = 0.5 + (0.5 * (i + 1)) / queries.length
    for (const w of new Set(words(q))) queryWeight.set(w, Math.max(queryWeight.get(w) ?? 0, weight))
  })
  if (queryWeight.size === 0) return result

  const tokenised = docs.map((d) => words(d.text))
  const avgLength = tokenised.reduce((s, t) => s + t.length, 0) / docs.length || 1
  const docFreq = new Map<string, number>()
  for (const t of tokenised) for (const w of new Set(t)) docFreq.set(w, (docFreq.get(w) ?? 0) + 1)

  const n = docs.length
  docs.forEach((doc, i) => {
    const tokens = tokenised[i]
    if (tokens.length === 0) return
    const counts = new Map<string, number>()
    for (const w of tokens) counts.set(w, (counts.get(w) ?? 0) + 1)
    let score = 0
    for (const [w, qw] of queryWeight) {
      const tf = counts.get(w)
      if (!tf) continue
      const df = docFreq.get(w) ?? 0
      const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5))
      score += qw * idf * ((tf * (K1 + 1)) / (tf + K1 * (1 - B + (B * tokens.length) / avgLength)))
    }
    // Squash into 0..1: one shared word gives about 0.3 (not quite enough on its
    // own), two or three rare ones give 0.5 to 0.8.
    if (score > 0) result.set(doc.key, 1 - Math.exp(-score / 6))
  })
  return result
}
