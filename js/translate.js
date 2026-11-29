// Offline Tetun <-> English translator.
// Order of trust: 1) verified sentence (tetun.org examples / phrasebook)
//                 2) dictionary + Tetun grammar rules (every word traceable)
//                 3) unknown words are passed through and flagged, never guessed.
import { D, tetHeads, engEntry } from './dict.js';
import { fkey, enNorm, words, capFirst, similarity } from './text.js';

export const settings = { gender: 'm', youForm: 'ita', useVerified: true };

// ---------------------------------------------------------------- shared
const POS = { n: 'n', v: 'v', vt: 'v', vi: 'v', vti: 'v', aux: 'v', adj: 'adj', adv: 'adv', advq: 'adv', num: 'num',
  excl: 'excl', prep: 'prep', cnj: 'conj', conj: 'conj', con: 'conj', pro: 'pron', pron: 'pron', title: 'n', abbrev: 'n', body: 'n' };

function firstGloss(gloss) {
  // drop leading grammar abbreviations some entries carry ("vti vloc. ...")
  gloss = gloss.replace(/^(\s*\b(?:v|vt|vi|vti|vloc|n|adj|adv|advq|prep|cnj|conj|pro|pron|num|excl|aux)\b\.?)+\.?\s+(?=\S)/i, '');
  let g = gloss.replace(/\([^)]*\)/g, '').replace(/"[^"]*"/g, '').split(/[;,]/)[0].trim();
  g = g.replace(/^to\s+/, '').replace(/\s+/g, ' ');
  return g || gloss.trim();
}
function sensePos(head) {
  const s = D.tet[head];
  if (!s) return '';
  for (const r of s) {
    if (!r[0]) continue;
    // Tetun stative verbs ("moras" = be sick) behave like English adjectives.
    if (r[0] === 'vi' && statesLikeAdj(r)) return 'adj';
    return POS[r[0]] || '';
  }
  return '';
}
function statesLikeAdj([, gloss, , exEn]) {
  const g = firstGloss(gloss).toLowerCase();
  if (exEn && new RegExp(`\\b(am|is|are|was|were|be|feel|feels)\\s+(very\\s+|so\\s+|not\\s+)?${g.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(exEn)) return true;
  return /(ed|y|ful|ous|ive|ic|al|less|ish|ent|ant|ble|ick|ill|ired|ot|old|ad|ig|ry|ull|ong|ort|ow)$/.test(g) && !/\s/.test(g) && !/^(cry|try|fly|marry|carry|study|worry|hurry|bury|reply|apply|deny|copy|pray|stay|play|say|pay|lay|obey|travel|pedal|deal|steal|seal|heal|boil|toil|ent|vent)$/.test(g);
}

// ------------------------------------------------- English morphology helpers
const IRREG_3SG = { have: 'has', be: 'is', do: 'does', go: 'goes' };
function thirdSg(v) {
  const [w, ...rest] = v.split(' ');
  let f = IRREG_3SG[w];
  if (!f) {
    if (/(s|sh|ch|x|z|o)$/.test(w)) f = w + 'es';
    else if (/[^aeiou]y$/.test(w)) f = w.slice(0, -1) + 'ies';
    else f = w + 's';
  }
  return [f, ...rest].join(' ');
}
function ingForm(v) {
  const [w, ...rest] = v.split(' ');
  let f;
  if (w === 'be') f = 'being';
  else if (/ie$/.test(w)) f = w.slice(0, -2) + 'ying';
  else if (/[^aeiou]e$/.test(w) && w !== 'be') f = w.slice(0, -1) + 'ing';
  else if (/^(sit|run|get|put|swim|stop|shop|cut|hit|set|begin|plan)$/.test(w)) f = w + w.slice(-1) + 'ing';
  else f = w + 'ing';
  return [f, ...rest].join(' ');
}
const IRREG_PL = { child: 'children', person: 'people', man: 'men', woman: 'women', foot: 'feet', tooth: 'teeth', fish: 'fish', mouse: 'mice' };
function plural(n) {
  const ws = n.split(' '); const w = ws[ws.length - 1];
  let p = IRREG_PL[w];
  if (!p) {
    if (/(s|sh|ch|x|z)$/.test(w)) p = w + 'es';
    else if (/[^aeiou]y$/.test(w)) p = w.slice(0, -1) + 'ies';
    else p = w + 's';
  }
  ws[ws.length - 1] = p; return ws.join(' ');
}
const article = w => (/^[aeiou]/i.test(w) ? 'an' : 'a');

// ===================================================== TETUN -> ENGLISH
// Curated function words (keyed by spelling-tolerant fkey).
const T = {
  'hau': { en: 'I', obj: 'me', role: 'pron', per: 1 },
  'ita': { en: 'you', role: 'pron', per: 2 },
  'o': { en: 'you', role: 'pron', per: 2 },
  'ita bot': { en: 'you', role: 'pron', per: 2 },
  'imi': { en: 'you', role: 'pron', per: 2 },
  'ami': { en: 'we', obj: 'us', role: 'pron', per: 4 },
  'nia': { en: 'he/she', obj: 'him/her', role: 'pron', per: 3 },
  'sira': { en: 'they', obj: 'them', role: 'pron', per: 4 },
  'hau nia': { en: 'my', role: 'poss' }, 'ita nia': { en: 'your', role: 'poss' }, 'o nia': { en: 'your', role: 'poss' },
  'imi nia': { en: 'your', role: 'poss' }, 'ami nia': { en: 'our', role: 'poss' }, 'sira nia': { en: 'their', role: 'poss' },
  'ninia': { en: 'his/her', role: 'poss' }, 'nia nia': { en: 'his/her', role: 'poss' },
  'la': { en: 'not', role: 'neg' }, 'lae': { en: 'no', role: 'no' }, 'seidauk': { en: 'not yet', role: 'notyet' },
  'lakohi': { en: "don't want", role: 'nowant' }, 'labele': { en: 'cannot', role: 'modal', modal: "can't" },
  'ka': { en: 'or', role: 'ka' }, 'no': { en: 'and', role: 'conj' }, 'ho': { en: 'with', role: 'prep' },
  'hosi': { en: 'from', role: 'prep' }, 'husi': { en: 'from', role: 'prep' },
  'ba': { en: 'to', role: 'ba' }, 'mai': { en: 'come', role: 'mai' },
  'iha': { en: 'in', role: 'iha' },
  'ne': { en: 'this', role: 'dem' }, 'neba': { en: 'that', role: 'dem' }, 'ida ne': { en: 'this one', role: 'dem1' },
  'nebe': { en: 'where', role: 'wh', which: 'which' }, 'iha nebe': { en: 'where', role: 'wh' },
  'iha ne': { en: 'here', role: 'adv', pos: 'adv' }, 'iha neba': { en: 'over there', role: 'adv', pos: 'adv' },
  'saida': { en: 'what', role: 'wh' }, 'sa': { en: 'what', role: 'wh' }, 'se': { en: 'who', role: 'se' },
  'hira': { en: 'how many', role: 'wh' }, 'bainhira': { en: 'when', role: 'whf' }, 'tansa': { en: 'why', role: 'whf' },
  'tanba sa': { en: 'why', role: 'whf' }, 'oinsa': { en: 'how', role: 'whf' },
  'ona': { en: 'already', role: 'ona' }, 'sei': { en: 'will', role: 'modal', modal: 'will' },
  'atu': { en: 'going to', role: 'atu' }, 'bele': { en: 'can', role: 'modal', modal: 'can' },
  'tenke': { en: 'must', role: 'modal', modal: 'must' }, 'hakarak': { en: 'want', role: 'want' },
  'mos': { en: 'also', role: 'mos' }, 'deit': { en: 'only', role: 'adv' }, 'tebes': { en: 'very', role: 'intens' },
  'mak': { en: '', role: 'mak' }, 'ida': { en: 'a', role: 'ida' }, 'naran': { en: 'name', pos: 'n' },
  'obrigadu': { en: 'thank you', role: 'excl' }, 'obrigada': { en: 'thank you', role: 'excl' },
  'obrigadu barak': { en: 'thank you very much', role: 'excl' }, 'obrigada barak': { en: 'thank you very much', role: 'excl' },
  'favor ida': { en: 'please', role: 'excl' }, 'favor': { en: 'please', role: 'excl' }, 'deskulpa': { en: 'sorry', role: 'excl' },
  'kolisensa': { en: 'excuse me', role: 'excl' }, 'lisensa': { en: 'excuse me', role: 'excl' },
  'bondia': { en: 'good morning', role: 'excl' }, 'botarde': { en: 'good afternoon', role: 'excl' }, 'botardi': { en: 'good afternoon', role: 'excl' },
  'bonoite': { en: 'good evening', role: 'excl' }, 'bonoiti': { en: 'good evening', role: 'excl' }, 'adeus': { en: 'goodbye', role: 'excl' },
  'ate logu': { en: 'see you later', role: 'excl' }, 'ate amana': { en: 'see you tomorrow', role: 'excl' }, 'sin': { en: 'yes', role: 'excl' },
  'ola': { en: 'hello', role: 'excl' }, 'diak': { en: 'well', pos: 'adj' },
  'barak': { en: 'a lot', pos: 'adv' }, 'uitoan': { en: 'a little', pos: 'adv' }, 'hotu': { en: 'all', pos: 'adv' },
  'agora': { en: 'now', pos: 'adv' }, 'ohin': { en: 'today', pos: 'adv' }, 'aban': { en: 'tomorrow', pos: 'adv' },
  'horiseik': { en: 'yesterday', pos: 'adv' }, 'han': { en: 'eat', pos: 'v' }, 'hemu': { en: 'drink', pos: 'v' },
  'folin': { en: 'price', pos: 'n' }, 'mai ita': { en: "let's", role: 'lets' },
  // everyday spoken particles
  'lai': { en: '', role: 'mak' }, 'keta': { en: "don't", role: 'neg' }, 'lalika': { en: "don't", role: 'neg' },
  'karik': { en: 'maybe', pos: 'adv' }, 'entaun': { en: 'so', role: 'excl' }, 'kedas': { en: 'right away', pos: 'adv' },
  'ladun': { en: 'not very', pos: 'adv' }, 'la os': { en: 'not', role: 'neg' }, 'laos': { en: 'not', role: 'neg' },
  'laiha': { en: 'there is no', role: 'iha' }, 'mai tama': { en: 'come in', role: 'excl' }, 'mai iha ne': { en: 'come here', role: 'excl' },
};

export function tetChunks(sentence) {
  const parts = [];
  for (const w of words(sentence)) {
    const sub = w.split('-');
    sub.forEach((s, j) => { const k = fkey(s); if (k) parts.push({ surf: s, key: k, hy: j < sub.length - 1, cap: /^\p{Lu}/u.test(s) }); });
  }
  const out = [];
  let i = 0;
  while (i < parts.length) {
    let hit = null;
    for (let n = Math.min(D.maxTetN, parts.length - i); n >= 1 && !hit; n--) {
      const seg = parts.slice(i, i + n);
      const key = seg.map(p => p.key).join(' ');
      const surf = seg.map((p, j) => p.surf + (j < n - 1 ? (p.hy ? '-' : ' ') : '')).join('');
      const fn = T[key];
      const heads = tetHeads(surf);
      if (fn) hit = { n, c: { src: surf, key, ...fn, pos: fn.pos || '', status: 'fn', heads } };
      else if (heads.length && !(n === 1 && key.length === 1)) { // a lone letter is never a word to translate
        const head = heads[0];
        const pos = sensePos(head);
        hit = { n, c: { src: surf, key, en: firstGloss(D.tet[head][0][1]), pos, role: '', status: 'dict', heads } };
      }
    }
    if (hit) { out.push(hit.c); i += hit.n; continue; }
    const p = parts[i];
    const indo = (D.casual && D.casual.indonesian) ? D.casual.indonesian[p.surf.toLowerCase()] : null;
    if (indo) { out.push({ src: p.surf, key: p.key, en: indo, pos: /^(go|eat|drink|buy|sell|pay|see|know|take|bring|come|wait|try|say|understand|receive|give|want)$/.test(indo) ? 'v' : /^(house|market|money|doctor|medicine|person|child|friend|school|road|car|week|month|year|sir|older sibling|younger sibling|work)$/.test(indo) ? 'n' : '', role: '', status: 'indo', heads: [] }); i++; continue; }
    if (/^\d+$/.test(p.key)) out.push({ src: p.surf, key: p.key, en: p.surf, pos: 'num', role: '', status: 'num', heads: [] });
    else if (p.cap && i > 0) out.push({ src: p.surf, key: p.key, en: p.surf, pos: 'name', role: '', status: 'name', heads: [] });
    else out.push({ src: p.surf, key: p.key, en: p.surf, pos: p.cap ? 'name' : '', role: '', status: p.cap ? 'name' : 'unknown', heads: [] });
    i++;
  }
  // capitalised first word that is unknown is most likely a name too
  return out;
}

const DAYS = new Set(['segunda', 'tersa', 'kuarta', 'kinta', 'sesta', 'sabadu', 'domingu', 'segunda feira', 'tersa feira', 'kuarta feira', 'kinta feira', 'sesta feira']);
// Words that start a new clause in running speech.
const CLAUSE_JOIN = { maibe: 'but', tapi: 'but', tanba: 'because', tamba: 'because', entaun: 'so', bainhira: 'when', kuandu: 'when' };
// Places: "iha X" means "be in/at X" rather than "have X".
const LOC = new Set(['uma', 'eskola', 'merkadu', 'basar', 'ospital', 'igreja', 'klinika', 'servisu', 'kampu', 'tasi', 'dalan', 'kuartu', 'sentina', 'farmasia', 'loja', 'banku', 'aldeia', 'suku', 'rai', 'foho', 'kidun', 'laran', 'liur', 'leten', 'okos', 'oin', 'kotuk', 'sorin']);
const isNounish = c => c && (c.pos === 'n' || c.pos === 'name' || c.pos === 'np' || c.pos === 'num');

// Resolve words whose meaning depends on neighbours.
function disambiguate(c) {
  for (let i = 0; i < c.length; i++) {
    const x = c[i], prev = c[i - 1], next = c[i + 1];
    const afterSubj = i > 0 && (prev.role === 'pron' || isNounish(prev) || ['neg', 'modal', 'want', 'atu', 'nowant', 'notyet', 'mos', 'lets'].includes(prev.role));
    if (x.role === 'ba') {
      const accented = /á/.test(x.src);
      if (accented || (afterSubj && !(prev && prev.pos === 'v')) || i === 0) Object.assign(x, { en: 'go', pos: 'v', role: '' });
      else Object.assign(x, { en: 'to', pos: 'prep', role: 'prep' });
    } else if (x.role === 'mai') {
      if (prev && prev.pos === 'v') Object.assign(x, { en: 'to', pos: 'prep', role: 'prep' });
      else Object.assign(x, { en: 'come', pos: 'v', role: '' });
    } else if (x.role === 'se') {
      const isWho = !next || i === 0 || (next && next.role === 'mak');
      Object.assign(x, isWho ? { en: 'who', role: 'wh' } : { en: 'if', role: 'conj' });
    } else if (x.role === 'mos') {
      if (/oo/.test(x.src) || (prev && isNounish(prev) && x.src.indexOf('ó') < 0)) Object.assign(x, { en: 'clean', pos: 'adj', role: '' });
    } else if (x.role === 'pron' && x.key === 'nia' && i > 0 && isNounish(prev) && next && (isNounish(next) || next.pos === '')) {
      Object.assign(x, { role: 'possmark', en: "'s" });
    } else if (x.role === 'pron' && x.key === 'sira' && i > 0 && isNounish(prev)) {
      Object.assign(x, { role: 'pl', en: '' });
    } else if (x.key === 'los' && prev && prev.pos === 'adj' && x.role !== 'intens') {
      Object.assign(x, { en: 'very', role: 'intens', pos: 'adv' }); // baratu loos = very cheap
    } else if (x.role === 'wh' && x.key === 'nebe' && i > 0 && isNounish(prev) && next) {
      Object.assign(x, { role: 'rel', en: 'which' });
    }
  }
  return c;
}

// Merge noun + adjectives + determiners into noun phrases (Tetun: N ADJ DET, English: DET ADJ N).
function nounPhrases(c) {
  const out = [];
  for (let i = 0; i < c.length; i++) {
    let x = c[i];
    if (x.role === 'poss' && c[i + 1] && (isNounish(c[i + 1]) || c[i + 1].pos === '')) {
      const n = c[i + 1];
      const pl = c[i + 2] && c[i + 2].role === 'pl'; // "ha'u-nia oan sira" = my children
      out.push({ ...n, src: x.src + ' ' + n.src + (pl ? ' sira' : ''), en: x.en + ' ' + (pl ? plural(n.en) : n.en), pos: 'np', role: 'np', per: pl ? 4 : 3, parts: [x, n] });
      i += pl ? 2 : 1; continue;
    }
    if (isNounish(x) && x.role !== 'pron') {
      let j = i + 1; const adjs = [];
      while (c[j] && c[j].pos === 'adj' && c[j].role !== 'pron') { adjs.push(c[j]); j++; }
      let det = null;
      if (c[j] && ['dem', 'pl', 'ida', 'dem1'].includes(c[j].role)) { det = c[j]; j++; }
      if (c[j] && det && det.role === 'pl' && c[j].role === 'dem') { det = { ...det, role: 'pldem', en: c[j].en }; j++; }
      const prev = out[out.length - 1];
      const objPos = prev && (prev.pos === 'v' || prev.pos === 'prep' || ['want', 'iha', 'prep', 'modal'].includes(prev.role));
      const attributive = adjs.length && (det || objPos || (c[j] && (c[j].pos === 'v' || c[j].role === 'iha')));
      const useAdj = attributive ? adjs : [];
      let head = x.en;
      let core = [...useAdj.map(a => a.en), head].join(' ');
      let per = 3;
      if (det) {
        if (det.role === 'dem') core = `${det.en} ${core}`;
        else if (det.role === 'dem1') core = `this ${core}`;
        else if (det.role === 'ida') core = `${article(core)} ${core}`;
        else if (det.role === 'pl') { core = `the ${plural(core)}`; per = 4; }
        else if (det.role === 'pldem') { core = `${det.en === 'that' ? 'those' : 'these'} ${plural(core)}`; per = 4; }
      }
      const members = [x, ...useAdj, ...(det ? [det] : [])];
      if (!det && !useAdj.length) out.push(x);
      else out.push({ src: members.map(m => m.src).join(' '), en: core, pos: 'np', role: 'np', per, status: x.status, parts: members });
      if (!attributive) { for (const a of adjs) out.push(a); }
      i = j - 1;
      continue;
    }
    if (x.role === 'possmark' && out.length && c[i + 1]) {
      const owner = out.pop(); const n = c[i + 1];
      out.push({ src: `${owner.src} nia ${n.src}`, en: `${owner.en}'s ${n.en}`, pos: 'np', role: 'np', per: 3, parts: [owner, x, n] });
      i++; continue;
    }
    out.push(x);
  }
  return out;
}

const beFor = per => (per === 1 ? 'am' : per === 3 ? 'is' : 'are');
const doFor = per => (per === 3 ? 'does' : 'do');

function realiseTetToEn(chunks, isQ) {
  // casual contraction: "laiha" = la iha (there isn't / don't have)
  chunks = chunks.flatMap(x => (x.key === 'laiha' ? [{ ...x, ...T.la, key: 'la', src: 'la' }, { ...x, ...T.iha, key: 'iha', src: 'iha' }] : [x]));
  let c = disambiguate(chunks.filter(x => x.role !== 'mak'));
  // "Ita naran saida" / "Ha'u naran Maria": pronoun + naran = possessive + name
  for (let k = 0; k < c.length - 1; k++) {
    if (c[k].role === 'pron' && c[k + 1].key === 'naran') {
      const poss = { hau: 'my', ita: 'your', o: 'your', imi: 'your', ami: 'our', nia: 'his/her', sira: 'their' }[c[k].key] || c[k].en;
      c.splice(k, 2, { src: c[k].src + ' naran', key: 'naran', en: `${poss} name`, pos: 'np', role: 'np', per: 3, status: 'fn' });
      if (c[k + 1] && (isNounish(c[k + 1]) || c[k + 1].status === 'unknown')) c.splice(k + 1, 0, { src: '', en: 'is', role: 'be', pos: 'v' });
    }
  }
  let i0 = 0;
  while (c[i0] && ['excl', 'whf', 'lets', 'conj'].includes(c[i0].role)) i0++;
  // "X folin hira" -> How much is X
  const fol = c.findIndex(x => x.key === 'folin');
  if (fol >= 0 && c[fol + 1] && c[fol + 1].key === 'hira') {
    const np = nounPhrases(c.slice(i0, fol));
    const subj = np.map(x => (isNounish(x) && x.pos === 'n' ? 'the ' + x.en : x.en)).join(' ') || 'it';
    return { text: [...c.slice(0, i0).map(p => p.en), `how much is ${subj}`].join(', '), q: true };
  }
  c = nounPhrases(c);
  const pre = [];
  let i = 0;
  while (c[i] && (c[i].role === 'excl' || c[i].role === 'whf' || c[i].role === 'lets' || c[i].role === 'conj')) pre.push(c[i++]);
  if (isQ && pre.length && pre[pre.length - 1].role === 'whf') c.splice(i, 0, { ...pre.pop(), role: 'wh' });
  if (isQ && c.length > i + 1 && c[c.length - 1].role === 'whf') c[c.length - 1] = { ...c[c.length - 1], role: 'wh' };
  if (c[i] && c[i].role === 'wh' && isQ) { c.push(c.splice(i, 1)[0]); }
  let subj = null;
  if (c[i] && (c[i].role === 'pron' || isNounish(c[i]) || c[i].role === 'dem' || c[i].role === 'dem1')) subj = c[i++];
  else if (c[i] && c[i].role === 'iha') { /* existential */ }
  const per = subj ? (subj.role === 'pron' ? subj.per : subj.per || 3) : 2;
  let neg = false, modal = null, want = false, atu = false, nowant = false, notyet = false, also = false, verb = null, ona = false, ynq = false;
  let wh = null, beOverride = null, yet = false;
  const rest = [];
  for (; i < c.length; i++) {
    const x = c[i];
    if (x.role === 'neg' && !verb) { neg = true; continue; }
    if (x.role === 'notyet' && !verb) { notyet = true; continue; }
    if (x.role === 'modal' && !verb) { modal = x.modal; continue; }
    if (x.role === 'want' && !verb) { want = true; continue; }
    if (x.role === 'nowant' && !verb) { nowant = true; continue; }
    if (x.role === 'atu' && !verb) { atu = true; continue; }
    if (x.role === 'mos' && !verb) { also = true; continue; }
    if (x.role === 'be') { beOverride = 'is'; continue; }
    if (x.role === 'ona') { ona = true; continue; }
    if (x.role === 'ka' && (!c[i + 1] || c[i + 1].role === 'no')) { ynq = true; i++; continue; }
    if (x.role === 'ka' && c[i + 1] && c[i + 1].role === 'notyet' && !c[i + 2]) { ynq = true; yet = true; i++; continue; }
    if (x.role === 'wh' && !wh && isQ) { wh = x; continue; }
    if (x.role === 'iha' && !verb) {
      const nx = c[i + 1];
      if (!subj) { verb = { en: 'there is', pos: 'v', exist: true }; continue; }
      if (nx && nx.key === 'uma') { verb = { en: 'be', pos: 'v', loc: true }; rest.push({ en: 'at home' }); i++; continue; }
      if (nx && (nx.pos === 'name' || nx.role === 'wh' || nx.role === 'adv' || LOC.has(nx.key) || (nx.parts && (nx.parts[0].pos === 'name' || LOC.has(nx.parts[0].key))))) {
        verb = { en: 'be', pos: 'v', loc: true }; rest.push({ en: nx.role === 'wh' || nx.role === 'adv' ? '' : 'in' }); continue;
      }
      if (!nx) { verb = { en: 'be here', pos: 'v', loc: true }; continue; }
      verb = { en: 'have', pos: 'v' }; continue;
    }
    if (x.pos === 'v' && !verb && x.role !== 'pron') {
      verb = x;
      // go/come + place: "bá merkadu" -> go to the market, "bá uma" -> go home
      const nx = c[i + 1];
      if (/^(go|come|return|walk|run)$/.test(x.en) && nx && nx.key === 'uma' && !nx.parts) { rest.push({ en: 'home' }); i++; }
      else if (/^(go|come|return|walk|run)$/.test(x.en) && nx && isNounish(nx) && nx.role !== 'pron') rest.push({ en: 'to' });
      continue;
    }
    if (x.role === 'pron') { rest.push({ ...x, en: x.obj || x.en }); continue; }
    if (x.role === 'atu') { rest.push({ ...x, en: 'to' }); continue; }
    if (x.role === 'iha' && c[i + 1] && DAYS.has(c[i + 1].key)) { rest.push({ ...x, en: 'on' }); continue; } // iha domingu = on Sunday // purpose: "bá merkadu atu sosa" = go to the market to buy
    if (x.pos === 'n' && !x.parts && rest.length && rest[rest.length - 1].en === 'to' && x.status !== 'name') { rest.push({ ...x, en: 'the ' + x.en }); continue; }
    if (x.pos === 'n' && !x.parts && rest.length && rest[rest.length - 1].pos === 'prep') { rest.push({ ...x, en: 'the ' + x.en }); continue; }
    if (x.pos === 'n' && !x.parts && verb && verb.loc) { rest.push({ ...x, en: 'the ' + x.en }); continue; }
    rest.push(x);
  }
  if (!verb && want) { verb = { en: 'want', pos: 'v' }; want = false; }
  if (isQ && !wh && !ynq) ynq = true;
  // di'ak: "well" for people ("Ha'u di'ak" = I am well), "good" for things ("Hahán ne'e di'ak")
  if (subj && subj.role !== 'pron') for (const x of rest) if (x.key === 'diak') x.en = 'good';
  for (let k = 0; k + 1 < rest.length; k++) if (rest[k].pos === 'adj' && rest[k + 1].role === 'intens') { const t = rest[k]; rest[k] = rest[k + 1]; rest[k + 1] = t; k++; }
  const restEn = rest.map(x => x.en).filter(Boolean).join(' ');
  let subjEn = subj ? subj.en : '';
  if (subj && subj.pos === 'n' && !subj.parts && subj.status !== 'name') subjEn = 'the ' + subjEn;
  const be = beFor(per);
  const parts = [];
  const pushPre = () => pre.map(p => p.en);
  let body;
  const copular = !verb;
  const vBase = verb ? verb.en : '';
  if (verb && verb.exist) {
    body = ynq ? `is there ${restEn}` : `there is ${neg ? 'no ' : ''}${restEn}`;
  } else if (wh) {
    let whEn = wh.en;
    if (copular) {
      const prep = rest.length && rest[rest.length - 1].pos === 'prep' ? '' : '';
      body = [whEn, beOverride || be, subjEn, neg ? 'not' : '', restEn].filter(Boolean).join(' ');
      if (!subj && rest.length) body = [whEn, 'is', restEn].join(' ');
    } else if (verb.loc) {
      body = [whEn, be, subjEn].filter(Boolean).join(' ');
    } else if (!modal && !want && !neg && /^(go|come)$/.test(vBase)) {
      body = [whEn, be, subjEn, ingForm(vBase), restEn].filter(Boolean).join(' ');
    } else if (modal) {
      body = [whEn, modal, subjEn, neg ? 'not' : '', vBase, restEn].filter(Boolean).join(' ');
    } else {
      body = [whEn, doFor(per), subjEn, neg ? 'not' : '', want ? 'want to' : '', vBase, restEn].filter(Boolean).join(' ');
    }
  } else if (ynq) {
    if (copular) body = [capFirst(be), subjEn, restEn].filter(Boolean).join(' ');
    else if (verb.loc) body = [be, subjEn, restEn].filter(Boolean).join(' ');
    else if (modal) body = [modal, subjEn, vBase, restEn].filter(Boolean).join(' ');
    else if (yet || ona) { body = ['did', subjEn, vBase, restEn, 'yet'].filter(Boolean).join(' '); ona = false; }
    else body = [doFor(per), subjEn, want ? 'want to' : '', vBase, restEn].filter(Boolean).join(' ');
  } else if (!subj && !copular) {
    // imperative / fragment
    body = [neg ? "don't" : '', want ? 'want to' : '', modal || '', vBase, restEn].filter(Boolean).join(' ');
  } else if (copular) {
    const adjOnly = rest.length && rest.every(x => x.pos === 'adj' || x.pos === 'adv' || x.role === 'intens' || x.pos === 'np' || x.pos === 'n' || x.pos === 'name' || x.status === 'unknown' || x.role === 'prep' || x.pos === 'prep');
    if (subj && (adjOnly || beOverride)) body = [subjEn, beOverride || be, neg ? 'not' : '', also ? 'also' : '', restEn].filter(Boolean).join(' ');
    else body = [subjEn, neg ? 'not' : '', restEn].filter(Boolean).join(' ');
  } else {
    let v;
    if (verb.loc) v = [be, neg ? 'not' : '', also ? 'also' : ''].filter(Boolean).join(' ');
    else if (nowant) v = `${per === 3 ? "doesn't" : "don't"} want to ${vBase}`;
    else if (notyet) v = `${per === 3 ? "hasn't" : "haven't"} ${vBase} yet`;
    else if (modal) v = [modal, neg ? 'not' : '', vBase].filter(Boolean).join(' ');
    else if (atu) v = [be, neg ? 'not' : '', 'going to', vBase].filter(Boolean).join(' ');
    else if (want) v = neg ? `${per === 3 ? "doesn't" : "don't"} want to ${vBase}` : `${per === 3 ? 'wants' : 'want'} to ${vBase}`;
    else if (neg) v = `${per === 3 ? "doesn't" : "don't"} ${vBase}`;
    else v = per === 3 ? thirdSg(vBase) : vBase;
    if (also && !verb.loc) v = 'also ' + v;
    body = [subjEn, v, restEn].filter(Boolean).join(' ');
  }
  if (ona) body += ' already';
  const preEn = pushPre();
  const text = [preEn.join(', '), body].filter(Boolean).join(preEn.length && body ? ', ' : '');
  return { text, q: isQ || ynq || !!wh };
}

function splitSentences(text) {
  return (String(text).match(/[^.!?\n]+[.!?]*/g) || []).map(s => s.trim()).filter(Boolean);
}

/** Tetun -> English. Returns {text, literal, chunks, coverage, verified, similar} */
export function tetToEn(text) {
  // a verified pair can span several sentences: try the whole input first
  const sentences = settings.useVerified && D.exByTet.has(fkey(text)) ? [String(text).trim()] : splitSentences(text);
  const out = [], literal = [], allChunks = [], srcs = new Set();
  let verifiedCount = 0;
  for (const s of sentences) {
    const ex = D.exByTet.get(fkey(s));
    const chunks = tetChunks(s);
    allChunks.push(...chunks);
    const isQ = /\?\s*$/.test(s) || /\bka lae\b/i.test(s);
    // Spoken Tetun strings clauses together ("..., maibé ...", "... tanba ..."): translate each clause.
    const clauses = [];
    for (const part of s.split(/[,;]/)) {
      let cur = [];
      for (const c of tetChunks(part)) {
        if (CLAUSE_JOIN[c.key] && !(c.key === 'bainhira' && !cur.length && !clauses.length)) {
          if (cur.length) clauses.push(cur);
          cur = [{ ...c, en: CLAUSE_JOIN[c.key], role: 'conj' }];
        } else cur.push(c);
      }
      if (cur.length) clauses.push(cur);
    }
    const voc = (cl) => (cl.length === 1 && (cl[0].pos === 'n' || cl[0].pos === 'name') ? { text: cl[0].en.split(/[,;(]/)[0].trim() } : null);
    const r = clauses.length > 1
      ? { text: clauses.map((cl, i) => (voc(cl) || realiseTetToEn(cl, isQ && i === clauses.length - 1)).text).join(', ').replace(/\b(but|because|so|if|when), /g, '$1 ').replace(/, (but|because|so|if|when) /g, ' $1 '), q: isQ }
      : realiseTetToEn(chunks, isQ);
    literal.push(chunks.map(c => (c.status === 'unknown' ? `[${c.src}]` : c.en || '·')).join(' '));
    if (ex && settings.useVerified) { out.push(ex[1]); verifiedCount++; srcs.add(ex[2]); continue; }
    out.push(capFirst(r.text.trim()) + (r.q ? '?' : (/[.!]$/.test(s) ? s.slice(-1) : '')));
  }
  return finish(text, out, literal, allChunks, verifiedCount, sentences.length, 'tet', srcs);
}

// ===================================================== ENGLISH -> TETUN
const CONTRACTIONS = [
  [/\bi'm\b/g, 'i am'], [/\byou're\b/g, 'you are'], [/\bwe're\b/g, 'we are'], [/\bthey're\b/g, 'they are'],
  [/\b(he|she|it|that|what|where|who|how|there)'s\b/g, '$1 is'], [/\bcan't\b/g, 'can not'], [/\bcannot\b/g, 'can not'],
  [/\bwon't\b/g, 'will not'], [/\b(\w+)n't\b/g, '$1 not'], [/\b(\w+)'ll\b/g, '$1 will'], [/\b(\w+)'ve\b/g, '$1 have'],
  [/\bi'd like\b/g, 'i want'], [/\bwould like\b/g, 'want'], [/\blet's\b/g, 'lets'], [/\b(\w+)'d\b/g, '$1 would'],
  [/\bgonna\b/g, 'going to'], [/\bwanna\b/g, 'want to'],
];
const IRREG_LEMMA = { went: 'go', gone: 'go', goes: 'go', ate: 'eat', eaten: 'eat', did: 'do', does: 'do', done: 'do', had: 'have', has: 'have',
  children: 'child', people: 'person', men: 'man', women: 'woman', feet: 'foot', teeth: 'tooth', bought: 'buy', gave: 'give', given: 'give',
  came: 'come', saw: 'see', seen: 'see', said: 'say', got: 'get', took: 'take', taken: 'take', made: 'make', knew: 'know', known: 'know',
  slept: 'sleep', drank: 'drink', ran: 'run', sat: 'sit', told: 'tell', thought: 'think', brought: 'bring', felt: 'feel', left: 'leave',
  met: 'meet', paid: 'pay', sold: 'sell', spoke: 'speak', understood: 'understand', wrote: 'write', taught: 'teach', found: 'find',
  heard: 'hear', lost: 'lose', sent: 'send', spent: 'spend', stood: 'stand', wore: 'wear', worn: 'wear', woke: 'wake', fell: 'fall', hurt: 'hurt',
  better: 'good', best: 'good', worse: 'bad', worst: 'bad', mice: 'mouse', wives: 'wife', knives: 'knife', lives: 'life' };

function lemmas(w) {
  const c = [w];
  if (IRREG_LEMMA[w]) c.push(IRREG_LEMMA[w]);
  if (w.endsWith('ies')) c.push(w.slice(0, -3) + 'y');
  if (w.endsWith('es')) c.push(w.slice(0, -2));
  if (w.endsWith('s') && !w.endsWith('ss')) c.push(w.slice(0, -1));
  if (w.endsWith('ied')) c.push(w.slice(0, -3) + 'y');
  if (w.endsWith('ed')) { c.push(w.slice(0, -2)); c.push(w.slice(0, -1)); if (/(.)\1ed$/.test(w)) c.push(w.slice(0, -3)); }
  if (w.endsWith('ing')) { c.push(w.slice(0, -3)); c.push(w.slice(0, -3) + 'e'); if (/(.)\1ing$/.test(w)) c.push(w.slice(0, -4)); }
  if (w.endsWith('er')) { c.push(w.slice(0, -2)); c.push(w.slice(0, -1)); }
  if (w.endsWith('est')) c.push(w.slice(0, -3));
  if (w.endsWith('ly')) c.push(w.slice(0, -2));
  return c;
}

// English function words (role table). tet: '' means "drop".
const E = {
  i: { tet: "ha'u", role: 'pron', per: 1 }, me: { tet: "ha'u", role: 'pron', per: 1, obj: true },
  you: { tet: 'ita', role: 'pron', per: 2 }, he: { tet: 'nia', role: 'pron', per: 3 }, she: { tet: 'nia', role: 'pron', per: 3 },
  him: { tet: 'nia', role: 'pron', per: 3, obj: true }, it: { tet: 'nia', role: 'pron', per: 3, it: true },
  we: { tet: 'ita', role: 'pron', per: 4 }, us: { tet: 'ita', role: 'pron', per: 4, obj: true },
  they: { tet: 'sira', role: 'pron', per: 4 }, them: { tet: 'sira', role: 'pron', per: 4, obj: true },
  my: { tet: "ha'u-nia", role: 'poss' }, your: { tet: 'ita-nia', role: 'poss' }, his: { tet: 'nia', role: 'poss' },
  her: { tet: 'nia', role: 'poss' }, its: { tet: 'nia', role: 'poss' }, our: { tet: 'ita-nia', role: 'poss' }, their: { tet: 'sira-nia', role: 'poss' },
  the: { tet: '', role: 'the' }, a: { tet: 'ida', role: 'a' }, an: { tet: 'ida', role: 'a' },
  this: { tet: "ne'e", role: 'dem' }, that: { tet: "ne'e", role: 'dem' }, these: { tet: "sira ne'e", role: 'dem' }, those: { tet: "sira ne'ebá", role: 'dem' },
  am: { tet: '', role: 'be' }, is: { tet: '', role: 'be' }, are: { tet: '', role: 'be' }, was: { tet: '', role: 'be' },
  were: { tet: '', role: 'be' }, be: { tet: '', role: 'be' }, been: { tet: '', role: 'be' }, being: { tet: '', role: 'be' },
  do: { tet: '', role: 'do' }, does: { tet: '', role: 'do' }, did: { tet: '', role: 'do' },
  can: { tet: 'bele', role: 'modal' }, could: { tet: 'bele', role: 'modal' }, may: { tet: 'bele', role: 'modal' },
  must: { tet: 'tenke', role: 'modal' }, should: { tet: 'tenke', role: 'modal' }, will: { tet: 'sei', role: 'modal' }, would: { tet: 'sei', role: 'modal' },
  'have to': { tet: 'tenke', role: 'modal' }, 'has to': { tet: 'tenke', role: 'modal' }, 'need to': { tet: 'presiza', role: 'modal' },
  'going to': { tet: 'atu', role: 'modal' },
  not: { tet: 'la', role: 'neg' }, never: { tet: 'nunka', role: 'neg' }, 'not yet': { tet: 'seidauk', role: 'neg' },
  want: { tet: 'hakarak', role: 'want' }, wants: { tet: 'hakarak', role: 'want' }, wanted: { tet: 'hakarak', role: 'want' },
  'do not want': { tet: 'lakohi', role: 'want' }, 'does not want': { tet: 'lakohi', role: 'want' }, 'did not want': { tet: 'lakohi', role: 'want' },
  what: { tet: 'saida', role: 'wh' }, who: { tet: 'sé', role: 'wh' }, where: { tet: "iha ne'ebé", role: 'wh' }, which: { tet: "ne'ebé", role: 'wh' },
  'how much': { tet: 'hira', role: 'wh' }, 'how many': { tet: 'hira', role: 'wh' }, when: { tet: 'bainhira', role: 'whf' },
  why: { tet: 'tansá', role: 'whf' }, how: { tet: 'oinsá', role: 'whf' },
  to: { tet: 'ba', role: 'to' }, for: { tet: 'ba', role: 'prep' }, in: { tet: 'iha', role: 'prep' }, at: { tet: 'iha', role: 'prep' },
  on: { tet: 'iha', role: 'prep' }, from: { tet: 'hosi', role: 'prep' }, with: { tet: 'ho', role: 'prep' },
  and: { tet: 'no', role: 'conj' }, or: { tet: 'ka', role: 'conj' }, but: { tet: 'maibé', role: 'conj' }, also: { tet: 'mós', role: 'also' },
  please: { tet: 'favór ida', role: 'excl' }, 'thank you': { tet: 'obrigadu', role: 'excl', thanks: true },
  thanks: { tet: 'obrigadu', role: 'excl', thanks: true }, 'thank you very much': { tet: 'obrigadu barak', role: 'excl', thanks: true },
  hello: { tet: 'olá', role: 'excl' }, hi: { tet: 'olá', role: 'excl' }, sorry: { tet: 'deskulpa', role: 'excl' },
  'excuse me': { tet: 'kolisensa', role: 'excl' }, 'good morning': { tet: 'bondia', role: 'excl' },
  'good afternoon': { tet: 'botarde', role: 'excl' }, 'good evening': { tet: 'bonoite', role: 'excl' }, 'good night': { tet: 'bonoite', role: 'excl' },
  goodbye: { tet: 'adeus', role: 'excl' }, bye: { tet: 'adeus', role: 'excl' }, 'see you later': { tet: 'até logu', role: 'excl' },
  'see you tomorrow': { tet: 'até amañá', role: 'excl' }, yes: { tet: 'sin', role: 'excl' }, no: { tet: 'lae', role: 'excl' },
  ok: { tet: "di'ak", role: 'excl' }, okay: { tet: "di'ak", role: 'excl' }, lets: { tet: 'mai ita', role: 'lets' },
  very: { tet: 'tebes', role: 'intens' }, there: { tet: "iha ne'ebá", role: 'adv' }, here: { tet: "iha ne'e", role: 'adv' },
  'how are you': { tet: "di'ak ka lae", role: 'howareyou' }, 'how is': { tet: "di'ak ka lae", role: 'howareyou' },
  already: { tet: 'ona', role: 'ona' }, only: { tet: "de'it", role: 'post' }, now: { tet: 'agora', role: 'adv' },
  today: { tet: 'ohin', role: 'adv' }, tomorrow: { tet: 'aban', role: 'adv' }, yesterday: { tet: 'horiseik', role: 'adv' },
  'how much is': { tet: 'hira', role: 'price' }, 'how much does': { tet: 'hira', role: 'price' }, cost: { tet: '', role: 'cost' }, costs: { tet: '', role: 'cost' },
  'there is': { tet: 'iha', role: 'exist' }, 'there are': { tet: 'iha', role: 'exist' }, 'is there': { tet: 'iha', role: 'existq' }, 'are there': { tet: 'iha', role: 'existq' },
};

function tetPosOf(tet) {
  const h = tetHeads(tet.split(' ')[0])[0];
  return h ? sensePos(h) : '';
}

export function engChunks(s) {
  let t = ' ' + s.toLowerCase().replace(/[’‘]/g, "'") + ' ';
  for (const [re, rep] of CONTRACTIONS) t = t.replace(re, rep);
  const toks = enNorm(t).split(' ').filter(Boolean);
  const out = [];
  let i = 0;
  while (i < toks.length) {
    let hit = null;
    for (let n = Math.min(Math.max(D.maxEngN, 4), toks.length - i); n >= 1 && !hit; n--) {
      const phrase = toks.slice(i, i + n).join(' ');
      if (E[phrase]) { hit = { n, c: { src: phrase, ...E[phrase], status: 'fn' } }; break; }
      if (n > 1) {
        // A dictionary phrase must not swallow grammar words ("do you", "is your").
        const f = E[toks[i]];
        if (f && !(['prep', 'the', 'a'].includes(f.role) && n >= 3)) continue;
      }
      const lastLem = n > 1 ? lemmas(toks[i + n - 1])[1] : null;
      const tries = n === 1 ? lemmas(phrase) : [phrase, ...(lastLem ? [toks.slice(i, i + n - 1).concat(lastLem).join(' ')] : [])];
      for (const lem of tries) {
        if (E[lem] && n === 1) { hit = { n, c: { src: phrase, ...E[lem], status: 'fn' } }; break; }
        const entry = engEntry(lem);
        if (entry && entry.length) {
          const tet = entry[0][0];
          hit = { n, c: { src: phrase, lemma: lem, tet, alts: entry.slice(1, 4).map(e => e[0]), pos: tetPosOf(tet), role: '', status: 'dict',
            plural: n === 1 && lem !== phrase && ((/s$/.test(phrase) && !/(ss|us|is)$/.test(phrase)) || Object.values(IRREG_PL).includes(phrase)) } };
          break;
        }
      }
    }
    if (hit) { out.push(hit.c); i += hit.n; continue; }
    const w = toks[i];
    out.push({ src: w, tet: w, role: '', pos: /^\d+$/.test(w) ? 'num' : '', status: /^\d+$/.test(w) ? 'num' : 'unknown' });
    i++;
  }
  // Names: words capitalised mid-sentence (or an unknown first word) are kept as written.
  const caps = new Set((s.match(/\p{Lu}[\p{L}'-]*/gu) || []).map(w => w.toLowerCase()));
  const firstWord = (s.trim().match(/^[\p{L}'-]+/u) || [''])[0].toLowerCase();
  for (const x of out) {
    if (x.status === 'unknown' && caps.has(x.src)) Object.assign(x, { status: 'name', pos: 'n', tet: capFirst(x.src) });
    else if (x.status === 'dict' && caps.has(x.src) && x.src !== firstWord && x.pos !== 'n') Object.assign(x, { status: 'name', pos: 'n', tet: capFirst(x.src) });
  }
  for (let k = 0; k < out.length; k++) {
    const x = out[k], nx = out[k + 1], pv = out[k - 1];
    // "to" + verb is the infinitive marker (dropped); "to" + place is "ba"
    if (x.role === 'to') {
      if (nx && (nx.pos === 'v' || nx.role === 'want')) Object.assign(x, { tet: '', role: 'inf' });
      else Object.assign(x, { role: 'prep' });
    }
    // "going to the market" -> bá merkadu
    if (x.role === 'modal' && x.tet === 'atu' && nx && nx.pos !== 'v') Object.assign(x, { tet: 'bá', role: '', pos: 'v' });
    // motion verb + "to" needs no preposition in Tetun: bá merkadu
    if (x.role === 'prep' && x.tet === 'ba' && pv && /^(bá|mai|la'o|fila|tama)$/.test(pv.tet)) Object.assign(x, { tet: '', role: 'inf' });
  }
  return out;
}

function realiseEnToTet(chunks, isQ, original) {
  let c = chunks.map(x => ({ ...x }));
  // names typed with a capital letter in the original stay as they are
  const caps = new Set((original.match(/\b\p{Lu}[\p{L}'-]*/gu) || []).slice(1).map(w => w.toLowerCase()));
  for (const x of c) if (x.status === 'unknown' && caps.has(x.src)) Object.assign(x, { status: 'name', pos: 'n', tet: capFirst(x.src) });
  if (c[0] && c[0].status === 'unknown' && /^\p{Lu}/u.test(original.trim())) Object.assign(c[0], { status: 'name', pos: 'n', tet: capFirst(c[0].src) });

  // thank you by speaker gender
  for (const x of c) if (x.thanks) x.tet = x.tet.replace('obrigadu', settings.gender === 'f' ? 'obrigada' : 'obrigadu');
  if (settings.youForm === 'o') for (const x of c) if (x.src === 'you') x.tet = 'ó';

  // "to" + verb is an infinitive marker; "to" + place is "ba"
  for (let i = 0; i < c.length; i++) {
    if (c[i].role === 'to') {
      const nx = c[i + 1];
      if (nx && (nx.pos === 'v' || nx.role === 'want')) c[i].tet = '';
      else c[i].role = 'prep';
    }
  }
  const pre = [], post = [];
  let i = 0;
  while (c[i] && ['excl', 'whf', 'lets', 'howareyou'].includes(c[i].role)) {
    if (c[i].role === 'howareyou') {
      // "how are you" / "how is your mother"
      const who = c.slice(i + 1).filter(x => x.role !== 'be');
      const subj = who.length ? npTet(who) : 'Ita';
      return { text: `${subj} di'ak ka lae`, q: true };
    }
    pre.push(c[i++]);
  }
  // price: "how much is this" / "how much does the rice cost"
  if (c[i] && c[i].role === 'price') {
    const rest = c.slice(i + 1).filter(x => x.role !== 'cost' && x.role !== 'be' && x.role !== 'do');
    return { text: [pre.map(p => p.tet).join(', '), `${npTet(rest) || "Ne'e"} folin hira`].filter(Boolean).join(', '), q: true };
  }
  let wh = null, ynq = false, exist = false;
  if (c[i] && c[i].role === 'wh') {
    wh = c[i++];
    if (/^hira$/.test(wh.tet) && c[i] && (c[i].pos === 'n' || c[i].status === 'unknown')) { wh = { ...wh, noun: c[i++] }; }
  }
  if (c[i] && c[i].role === 'existq') { exist = true; ynq = true; i++; }
  else if (c[i] && c[i].role === 'exist') { exist = true; i++; }
  let frontAux = null;
  if (!wh && c[i] && ['be', 'do', 'modal'].includes(c[i].role) && c[i + 1] && (c[i + 1].role === 'pron' || c[i + 1].pos === 'n' || c[i + 1].role === 'poss' || c[i + 1].role === 'the' || c[i + 1].status === 'name')) {
    ynq = true; frontAux = c[i++];
  } else if (wh && c[i] && ['be', 'do', 'modal'].includes(c[i].role)) frontAux = c[i++];
  // subject noun phrase
  let subjEnd = i;
  const isNP = x => x && (x.role === 'pron' || x.role === 'poss' || x.role === 'the' || x.role === 'a' || x.role === 'dem' || x.pos === 'n' || x.pos === 'adj' || x.pos === 'num' || x.status === 'name' || x.status === 'unknown');
  if (!exist) {
    if (c[i] && c[i].role === 'pron') subjEnd = i + 1;
    else { let j = i; while (isNP(c[j]) && !(c[j].pos === 'adj' && c[j + 1] && c[j + 1].role === 'be')) { j++; if (c[j - 1].pos === 'n' || c[j - 1].status === 'name' || c[j - 1].status === 'unknown') { if (!(c[j] && c[j].pos === 'n')) break; } } subjEnd = j; }
  }
  const subjChunks = c.slice(i, subjEnd);
  i = subjEnd;
  if (subjChunks.length === 1 && subjChunks[0].it && c[i] && c[i].role === 'be') subjChunks.length = 0; // "it is hot" -> "manas"
  const vp = [];
  for (; i < c.length; i++) vp.push(c[i]);
  // verb phrase: drop be/do, keep neg/modal/want, group noun phrases
  const outVP = [];
  let afterBe = false;
  if (frontAux && frontAux.role === 'modal') outVP.push(frontAux.tet);
  for (let k = 0; k < vp.length; k++) {
    const x = vp[k];
    if (x.role === 'be') { afterBe = true; continue; }
    if (x.role === 'do' || x.role === 'cost') continue;
    if (x.role === 'neg') {
      if (vp[k + 1] && vp[k + 1].role === 'want') { outVP.push('lakohi'); k++; continue; }
      outVP.push(x.tet); continue;
    }
    if (x.role === 'ona' ) { post.push('ona'); continue; }
    if (x.role === 'post') { outVP.push(x.tet); continue; }
    if (isNP(x) && x.role !== 'pron') {
      let j = k; const np = [];
      while (isNP(vp[j]) && vp[j].role !== 'pron') { np.push(vp[j]); j++; if (np[np.length - 1].pos === 'n' && !(vp[j] && vp[j].pos === 'n')) break; }
      outVP.push(npTet(np, afterBe)); k = j - 1; continue;
    }
    if (x.role === 'pron') { outVP.push(x.tet); continue; }
    if (x.role === 'intens') { outVP.push(x.tet); continue; }
    if (x.tet) outVP.push(x.tet);
  }
  // possessive 's on nouns: "John's car" arrives as "john s car"
  let subjTet = subjChunks.length ? npTet(subjChunks) : '';
  if (frontAux && frontAux.role === 'modal' && !wh) { /* already pushed into VP */ }
  if (frontAux && frontAux.role === 'modal' && wh) outVP.unshift();
  let body = [subjTet, ...outVP].filter(Boolean).join(' ');
  if (exist) {
    const negEx = /^(lae|la)\b/.test(body);
    body = negEx ? ['la iha', body.replace(/^(lae|la)\s*/, '')].join(' ') : ['iha', body].join(' ');
  }
  if (wh) {
    let whT = wh.tet;
    const motion = /(^|\s)(bá|mai|la'o|fila)(\s|$)/.test(body);
    if (whT === "iha ne'ebé" && (motion || /(^|\s)(iha|hosi|ba)$/.test(body))) whT = "ne'ebé";
    if (wh.noun) whT = `${wh.noun.tet} hira`;
    body = [body, whT].filter(Boolean).join(' ');
  }
  if (post.length) body += ' ' + post.join(' ');
  if (ynq) body += ' ka lae';
  const preT = pre.map(p => p.tet).filter(Boolean);
  const text = [preT.join(', '), body].filter(Boolean).join(preT.length && body ? ', ' : '');
  return { text, q: isQ || ynq || !!wh };
}

// Build a Tetun noun phrase: POSS N ADJ* (ida|sira) (ne'e)
function npTet(np, predicative = false) {
  let poss = '', dem = '', indef = false, def = false, plural = false;
  const nouns = [], adjs = [], other = [];
  for (const x of np) {
    if (x.role === 'poss') poss = x.tet;
    else if (x.role === 'dem') dem = x.tet;
    else if (x.role === 'a') indef = true;
    else if (x.role === 'the') def = true;
    else if (x.role === 'pron') nouns.push(x.tet);
    else if (x.pos === 'adj') adjs.push(x.tet);
    else if (x.tet) { nouns.push(x.tet); if (x.plural) plural = true; }
  }
  if (!nouns.length && adjs.length) { nouns.push(...adjs); adjs.length = 0; }
  const parts = [poss, ...nouns, ...adjs];
  if (indef && !predicative) parts.push('ida');
  if (def && plural && !dem) parts.push('sira');
  if (dem) parts.push(dem);
  return parts.concat(other).filter(Boolean).join(' ');
}

/** English -> Tetun. */
export function enToTet(text) {
  const sentences = settings.useVerified && D.exByEn.has(enNorm(text)) ? [String(text).trim()] : splitSentences(text);
  const out = [], literal = [], allChunks = [], srcs = new Set();
  let verifiedCount = 0;
  for (const s of sentences) {
    const ex = D.exByEn.get(enNorm(s));
    const chunks = engChunks(s);
    allChunks.push(...chunks);
    literal.push(chunks.map(c => (c.status === 'unknown' ? `[${c.src}]` : c.tet || '·')).filter(t => t !== '·').join(' '));
    if (ex && settings.useVerified) { out.push(ex[0]); verifiedCount++; srcs.add(ex[2]); continue; }
    const isQ = /\?\s*$/.test(s) || /^(what|where|who|which|when|why|how|do|does|did|is|are|can|will|could|would|should)\b/i.test(s.trim());
    const r = realiseEnToTet(chunks, isQ, s);
    out.push(capFirst(r.text.trim()) + (r.q ? '?' : (/[.!]$/.test(s) ? s.slice(-1) : '')));
  }
  return finish(text, out, literal, allChunks, verifiedCount, sentences.length, 'en', srcs);
}

// ------------------------------------------------------------- common output
function finish(input, out, literal, chunks, verifiedCount, nSent, from, srcs = new Set()) {
  const content = chunks.filter(c => c.role !== 'mak' && c.status !== 'num');
  const known = content.filter(c => c.status !== 'unknown').length;
  const unknown = content.filter(c => c.status === 'unknown').map(c => c.src);
  const indonesian = content.filter(c => c.status === 'indo').map(c => c.src);
  const coverage = content.length ? known / content.length : 1;
  const verified = nSent > 0 && verifiedCount === nSent;
  return {
    from, input, text: out.join(' '), literal: literal.join(' / '), chunks, coverage, unknown,
    verified, sources: [...srcs], indonesian, similar: verified ? [] : similarExamples(input, from),
  };
}

/** Closest verified sentence pairs, so the user can check against a trusted translation. */
export function similarExamples(input, from, max = 3) {
  const q = from === 'tet' ? fkey(input).split(' ') : enNorm(input).split(' ');
  if (q.length < 2) return [];
  const scored = [];
  for (const ex of D.examples) {
    const t = from === 'tet' ? fkey(ex[0]).split(' ') : enNorm(ex[1]).split(' ');
    if (Math.abs(t.length - q.length) > 4) continue;
    const s = similarity(q, t);
    if (s >= 0.6) scored.push([s, ex]);
  }
  return scored.sort((a, b) => b[0] - a[0]).slice(0, max).map(x => ({ score: x[0], tet: x[1][0], en: x[1][1], src: x[1][2] }));
}

export function translate(text, dir) {
  return dir === 'en-tet' ? enToTet(text) : tetToEn(text);
}
