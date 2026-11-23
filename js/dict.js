// Offline dictionary: loads the JSON built by tools/build_data.py and indexes it.
import { fkey, exactKey, enNorm } from './text.js';

export const D = {
  ready: false,
  tet: {},          // headword -> [[pos, gloss, exTet, exEn], ...]
  eng: {},          // english -> [[tetun, note], ...]
  examples: [],     // [[tet, en, source], ...] verified sentence pairs
  freq: {},         // fuzzy key -> count in example corpus
  phrasebook: null, // {topics:[...]}
  casual: { indonesian: {}, particles: {} }, // everyday-speech data (casual.json)
  tetExact: new Map(), // exactKey(head) -> head
  tetFuzzy: new Map(), // fkey(head) -> [head, ...]
  maxTetN: 1,
  engKeys: new Map(),  // enNorm(word) -> original key
  maxEngN: 1,
  exByTet: new Map(),  // fkey(tet sentence) -> example
  exByEn: new Map(),   // enNorm(en sentence) -> example
  words1: [],          // single-word fuzzy keys for speech correction
};

const ver = 'v1';
async function getJSON(name) {
  const r = await fetch(new URL(`../data/${name}?${ver}`, import.meta.url));
  if (!r.ok) throw new Error(`Couldn't load ${name}`);
  return r.json();
}

export async function loadData() {
  const [tet, eng, examples, freq, phrasebook, casual] = await Promise.all([
    getJSON('tet.json'), getJSON('eng.json'), getJSON('examples.json'), getJSON('freq.json'),
    getJSON('phrasebook.json').catch(() => null), getJSON('casual.json').catch(() => null),
  ]);
  Object.assign(D, { tet, eng, freq, phrasebook });
  if (casual) D.casual = casual;
  D.examples = examples.map(([t, e]) => [t, e, 'tetun.org']);
  if (phrasebook) {
    // Only phrases found in a source count as verified; Lia-composed ones are translated by the rules.
    for (const topic of phrasebook.topics) for (const p of topic.phrases) if (p.src && !p.src.startsWith('Lia')) D.examples.push([p.tet, p.en, p.src]);
  }
  for (const head of Object.keys(tet)) {
    D.tetExact.set(exactKey(head), head);
    const k = fkey(head);
    if (!k) continue;
    if (!D.tetFuzzy.has(k)) D.tetFuzzy.set(k, []);
    D.tetFuzzy.get(k).push(head);
    D.maxTetN = Math.max(D.maxTetN, k.split(' ').length);
  }
  for (const k of Object.keys(eng)) {
    const n = enNorm(k);
    if (!D.engKeys.has(n)) D.engKeys.set(n, k);
    D.maxEngN = Math.max(D.maxEngN, n.split(' ').length);
  }
  D.maxTetN = Math.min(D.maxTetN, 5);
  D.maxEngN = Math.min(D.maxEngN, 5);
  for (const ex of D.examples) {
    D.exByTet.set(fkey(ex[0]), ex);
    D.exByEn.set(enNorm(ex[1]), ex);
  }
  D.words1 = [...D.tetFuzzy.keys()].filter(k => !k.includes(' '));
  D.ready = true;
}

/** Headwords for a Tetun key: exact spelling first, then spelling-tolerant matches. */
export function tetHeads(surface) {
  const ex = D.tetExact.get(exactKey(surface));
  const fz = D.tetFuzzy.get(fkey(surface)) || [];
  return ex ? [ex, ...fz.filter(h => h !== ex)] : fz;
}

export function engEntry(phrase) {
  const k = D.engKeys.get(enNorm(phrase));
  return k ? D.eng[k] : null;
}

/** Dictionary search for the Dictionary tab. Returns {tet:[...], eng:[...]} */
export function search(q, limit = 40) {
  q = q.trim();
  if (!q) return { tet: [], eng: [] };
  const fk = fkey(q), en = enNorm(q);
  const tetRes = [], engRes = [];
  const seen = new Set();
  for (const h of tetHeads(q)) { seen.add(h); tetRes.push(h); }
  if (fk.length >= 2) {
    for (const [k, heads] of D.tetFuzzy) {
      if (tetRes.length >= limit) break;
      if (k.startsWith(fk)) for (const h of heads) if (!seen.has(h)) { seen.add(h); tetRes.push(h); }
    }
  }
  const eSeen = new Set();
  const direct = D.engKeys.get(en);
  if (direct) { eSeen.add(direct); engRes.push(direct); }
  if (en.length >= 2) {
    for (const [k, orig] of D.engKeys) {
      if (engRes.length >= limit) break;
      if (!eSeen.has(orig) && (k.startsWith(en + ' ') || (k.startsWith(en) && k.length <= en.length + 3))) { eSeen.add(orig); engRes.push(orig); }
    }
  }
  return { tet: tetRes.slice(0, limit), eng: engRes.slice(0, limit) };
}

/** Verified example sentences that contain a Tetun headword. */
export function examplesFor(head, max = 4) {
  const k = ' ' + fkey(head) + ' ';
  const out = [];
  for (const ex of D.examples) {
    if ((' ' + fkey(ex[0]) + ' ').includes(k)) { out.push(ex); if (out.length >= max) break; }
  }
  return out;
}
