// Offline summary of a long Tetun conversation. No AI text generator runs on the phone,
// so this is extractive: it picks out what was actually said and translates it.
//  - main message and main points: the most informative sentences (rare, repeated content
//    words score highest), kept in the order they were said
//  - topics: the content words mentioned most, with their English meaning
//  - requests and needs, questions, and numbers / times / names
import { D, tetHeads } from './dict.js';
import { translate } from './translate.js';
import { fkey, words } from './text.js';
import { wordCount, lmTotal } from './speech.js';

// grammar words that carry no topic
const STOP = new Set(("hau ita o imi ami nia sira ida ne neba nebe iha la lae ka no ho ba mai mak ona sei atu bele tenke de'it deit mos tan " +
  "be ke se sa saida hira oinsa tansa bainhira se katak hanesan nune entaun maibe tanba karik loos tebes liu ladun uitoan barak hotu " +
  "deit lai kedas agora ohin aban horiseik sin obrigadu obrigada favor diak hakarak hatene halo dehan hatete bele iha").split(' ').map(fkey));
const NEED = new Set(['presiza', 'hakarak', 'tenke', 'favor', 'ajuda', 'tulun', 'problema', 'moras', 'laiha', 'falta', 'husu', 'lakohi', 'keta'].map(fkey));
const QWORD = new Set(['saida', 'sa', 'nebe', 'se', 'hira', 'bainhira', 'tansa', 'oinsa', 'nusa'].map(fkey));
const NUMW = new Set(['rua', 'tolu', 'haat', 'lima', 'neen', 'hitu', 'ualu', 'sia', 'sanulu', 'ruanulu', 'atus', 'rihun', 'dolar', 'sentavu', 'tuku', 'oras', 'loron', 'semana', 'fulan', 'tinan', 'aban', 'ohin', 'horiseik', 'agora', 'segunda', 'tersa', 'kuarta', 'kinta', 'sesta', 'sabadu', 'domingu'].map(fkey));

function gloss(key) {
  const h = (D.tetFuzzy.get(key) || [])[0];
  if (!h || !D.tet[h]) return '';
  return D.tet[h][0][1].replace(/\([^)]*\)/g, '').split(/[;,]/)[0].trim();
}
function contentKeys(text) {
  return words(text).map(fkey).filter(k => k && k.length > 2 && !STOP.has(k) && !/^\d+$/.test(k) && D.tetFuzzy.has(k));
}

// Speech recognition returns long stretches without full stops. Break them into
// sentence-sized pieces: at punctuation, then before clause words and subject pronouns.
const CLAUSE = new Set(['maibe', 'tanba', 'bainhira', 'depois', 'hafoin', 'entaun', 'tapi', 'se', 'karik'].map(fkey));
const SUBJ = new Set(['hau', 'ita', 'nia', 'sira', 'ami', 'imi', 'o'].map(fkey));
export function splitUtterance(text) {
  const out = [];
  for (const part of (text.match(/[^.!?]+[.!?]?/g) || []).map(x => x.trim()).filter(Boolean)) {
    const ws = part.split(/\s+/);
    if (ws.length <= 12) { out.push(part); continue; }
    let cur = [];
    for (let i = 0; i < ws.length; i++) {
      const k = fkey(ws[i]), prev = i ? fkey(ws[i - 1]) : '';
      const breakHere = cur.length >= 5 && (CLAUSE.has(k) || (SUBJ.has(k) && !['ho', 'ba', 'mai', 'no', 'hosi', 'husi', 'ka'].includes(prev) && fkey(ws[i + 1] || '') !== 'nia'));
      if ((breakHere || cur.length >= 14) && cur.length) { out.push(cur.join(' ')); cur = []; }
      cur.push(ws[i]);
    }
    if (cur.length) out.push(cur.join(' '));
  }
  return out;
}

/** segments: [{tet, en}] -> summary object */
export function summarise(segments) {
  // sentences across all segments
  const items = [];
  segments.forEach((s, si) => {
    for (const sent of splitUtterance(s.tet)) if (words(sent).length >= 2) items.push({ tet: sent, seg: si });
  });
  if (!items.length) return { empty: true, mainMessage: '', points: [], topics: [], needs: [], questions: [], facts: [], words: 0 };
  // topic weights: frequency here x rarity in everyday Tetun
  const tf = new Map();
  for (const it of items) for (const k of contentKeys(it.tet)) tf.set(k, (tf.get(k) || 0) + 1);
  const N = lmTotal();
  const weight = (k) => (tf.get(k) || 0) * Math.log(1 + N / (1 + wordCount(k)));
  for (const it of items) {
    const ks = contentKeys(it.tet);
    const uniq = [...new Set(ks)];
    let sc = uniq.reduce((a, k) => a + weight(k), 0) / Math.sqrt(Math.max(4, words(it.tet).length));
    const all = words(it.tet).map(fkey);
    it.need = all.some(k => NEED.has(k));
    it.question = /\?$/.test(it.tet) || all.some(k => QWORD.has(k)) || /\bka lae\b/i.test(it.tet);
    it.fact = all.some(k => NUMW.has(k) || /^\d+$/.test(k)) || /(^|\s)\p{Lu}\p{Ll}+/u.test(it.tet.slice(1));
    if (it.need) sc *= 1.3;
    it.score = sc;
  }
  const tr = (t) => translate(t, 'tet-en');
  const pick = (arr, n) => arr.slice().sort((a, b) => b.score - a.score).slice(0, n).sort((a, b) => items.indexOf(a) - items.indexOf(b));
  const withEn = (it) => { if (!it.en) { const r = tr(it.tet); it.en = r.text; it.verified = r.verified; it.unknown = r.unknown; } return it; };
  const nPoints = Math.min(6, Math.max(2, Math.round(items.length / 4)));
  const points = pick(items, nPoints).map(withEn);
  const top = items.slice().sort((a, b) => b.score - a.score)[0];
  const topics = [...tf.keys()].map(k => ({ key: k, tet: (D.tetFuzzy.get(k) || [k])[0], en: gloss(k), count: tf.get(k), w: weight(k) }))
    .filter(t => t.en).sort((a, b) => b.w - a.w).slice(0, 8);
  return {
    mainMessage: withEn(top).en, mainMessageTet: top.tet,
    points: points.map(p => ({ tet: p.tet, en: p.en, seg: p.seg, verified: p.verified })),
    topics,
    needs: items.filter(i => i.need).slice(0, 6).map(withEn).map(p => ({ tet: p.tet, en: p.en, seg: p.seg })),
    questions: items.filter(i => i.question).slice(0, 6).map(withEn).map(p => ({ tet: p.tet, en: p.en, seg: p.seg })),
    facts: items.filter(i => i.fact).slice(0, 6).map(withEn).map(p => ({ tet: p.tet, en: p.en, seg: p.seg })),
    words: items.reduce((a, i) => a + words(i.tet).length, 0),
  };
}

/** Plain-text version for sharing. */
export function summaryText(conv) {
  const s = conv.summary || {};
  const line = (p) => `- ${p.en}\n  (${p.tet})`;
  const parts = [`Conversation ${new Date(conv.startedAt).toLocaleString()} · ${Math.round(conv.duration / 60)} min`, '',
    `Main message: ${s.mainMessage || '—'}`, '', 'Main points:', ...(s.points || []).map(line)];
  if (s.topics && s.topics.length) parts.push('', 'Topics: ' + s.topics.map(t => `${t.en} (${t.tet}) ×${t.count}`).join(', '));
  if (s.needs && s.needs.length) parts.push('', 'Requests and needs:', ...s.needs.map(line));
  if (s.questions && s.questions.length) parts.push('', 'Questions asked:', ...s.questions.map(line));
  if (s.facts && s.facts.length) parts.push('', 'Numbers, times and names:', ...s.facts.map(line));
  parts.push('', 'Full transcript:', ...conv.segments.map(g => `[${fmt(g.t0)}] ${g.tet}\n         ${g.en}`));
  parts.push('', 'Machine transcript and translation from Lia (Tetun speech recognition is in beta). Check important details with the speaker.');
  return parts.join('\n');
}
export function fmt(sec) { const m = Math.floor(sec / 60), s = Math.floor(sec % 60); return `${m}:${String(s).padStart(2, '0')}`; }
export { tetHeads };
