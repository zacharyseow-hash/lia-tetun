// On-phone learning from the user's own confirmed conversations. No model training
// happens here; Lia adapts immediately in three ways:
//  1. heard -> meant word corrections (what the recogniser hears vs what was confirmed)
//  2. word pairs from confirmed Tetun sentences (favours how these speakers actually talk)
//  3. a translation memory of confirmed sentence pairs ("Verified · your conversations")
// plus new words (not in the dictionary) with meanings the user supplies.
import { D } from './dict.js';
import { fkey, words, levenshtein } from './text.js';
import { getMeta, setMeta } from './voicedb.js';

export const L = { fixes: {}, pairs: {}, tm: [], words: {} };
const SRC = 'Your conversations';

export async function loadLearning() {
  try { Object.assign(L, await getMeta('learning', L)); } catch {}
  for (const [tet, en] of L.tm) addPair(tet, en);
  for (const [w, gloss] of Object.entries(L.words)) addWord(w, gloss);
}
async function save() { try { await setMeta('learning', { fixes: L.fixes, pairs: L.pairs, tm: L.tm, words: L.words }); } catch {} }

function addPair(tet, en) {
  const ex = [tet, en, SRC];
  D.examples.push(ex);
  D.exByTet.set(fkey(tet), ex);
  D.exByEn.set(en.toLowerCase().replace(/[^a-z0-9' ]/g, ' ').replace(/\s+/g, ' ').trim(), ex);
}
function addWord(w, gloss) {
  if (!D.tet[w]) D.tet[w] = [['', gloss, '', '']];
  const k = fkey(w);
  if (!D.tetFuzzy.has(k)) { D.tetFuzzy.set(k, [w]); if (!k.includes(' ')) D.words1.push(k); }
  D.tetExact.set(w.toLowerCase(), w);
}

/** What the recogniser heard -> what the speaker meant (learned). */
export function learnedFix(heardKey) {
  const f = L.fixes[heardKey];
  if (!f) return null;
  const best = Object.entries(f).sort((a, b) => b[1] - a[1])[0];
  return best && best[1] >= 1 ? best[0] : null;
}
export function learnedPair(a, b) { return L.pairs[a + ' ' + b] || 0; }

// Align two token lists (edit-distance DP) and return substituted pairs.
function align(a, b) {
  const n = a.length, m = b.length, d = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = 0; i <= n; i++) d[i][0] = i;
  for (let j = 0; j <= m; j++) d[0][j] = j;
  const sub = (x, y) => (x === y ? 0 : levenshtein(x, y, 9) / Math.max(x.length, y.length));
  for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + sub(a[i - 1], b[j - 1]));
  const out = []; let i = n, j = m;
  while (i > 0 && j > 0) {
    if (Math.abs(d[i][j] - (d[i - 1][j - 1] + sub(a[i - 1], b[j - 1]))) < 1e-9) { out.push([a[i - 1], b[j - 1]]); i--; j--; }
    else if (Math.abs(d[i][j] - (d[i - 1][j] + 1)) < 1e-9) i--; else j--;
  }
  return out.reverse();
}

/** A transcript was confirmed (possibly corrected) for a recording. */
export async function learnTranscript(raw, confirmed) {
  const c = words(confirmed).map(w => fkey(w)).filter(Boolean);
  for (let i = 0; i + 1 < c.length; i++) { const k = c[i] + ' ' + c[i + 1]; L.pairs[k] = (L.pairs[k] || 0) + 1; }
  if (raw) {
    const r = words(raw).map(w => fkey(w)).filter(Boolean);
    const cw = words(confirmed);
    const keyToWord = new Map(cw.map(w => [fkey(w), w.replace(/[.,!?]+$/, '')]));
    const sameLength = r.length === c.length; // word-for-word pairing is then reliable
    for (const [h, m] of align(r, c)) {
      if (h === m || (!sameLength && levenshtein(h, m, 9) > Math.max(2, Math.ceil(m.length / 2)))) continue;
      (L.fixes[h] ||= {})[keyToWord.get(m) || m] = ((L.fixes[h] || {})[keyToWord.get(m) || m] || 0) + 1;
    }
  }
  await save();
}

/** The user confirmed what a Tetun sentence means (or fixed a translation). */
export async function learnTranslation(tet, en) {
  tet = tet.trim(); en = en.trim();
  if (!tet || !en) return;
  L.tm = L.tm.filter(([t]) => fkey(t) !== fkey(tet));
  L.tm.push([tet, en]);
  addPair(tet, en);
  await save();
}

/** A Tetun word that isn't in the dictionary, with the meaning the user was told. */
export async function learnWord(w, gloss) {
  w = w.trim(); gloss = gloss.trim();
  if (!w || !gloss) return;
  L.words[w] = gloss;
  addWord(w, gloss);
  await save();
}

export function learningStats() {
  return { fixes: Object.keys(L.fixes).length, pairs: Object.keys(L.pairs).length, sentences: L.tm.length, words: Object.keys(L.words).length };
}
export function learningExport() { return { fixes: L.fixes, pairs: L.pairs, tm: L.tm, words: L.words }; }
export async function learningImport(obj) {
  for (const [h, m] of Object.entries(obj.fixes || {})) for (const [w, n] of Object.entries(m)) (L.fixes[h] ||= {})[w] = Math.max((L.fixes[h] || {})[w] || 0, n);
  for (const [k, n] of Object.entries(obj.pairs || {})) L.pairs[k] = Math.max(L.pairs[k] || 0, n);
  for (const [t, e] of obj.tm || []) if (!L.tm.some(([x]) => fkey(x) === fkey(t))) { L.tm.push([t, e]); addPair(t, e); }
  for (const [w, g] of Object.entries(obj.words || {})) if (!L.words[w]) { L.words[w] = g; addWord(w, g); }
  await save();
}
