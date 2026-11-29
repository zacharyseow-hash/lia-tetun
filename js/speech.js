// Speech-to-text. Two engines:
//  - device: the browser/OS recogniser (Web Speech API). Live word-by-word, English only,
//            usually needs internet (some Chrome versions can run it on-device).
//  - whisper: Whisper running inside the app (fully offline once downloaded).
//             Used for Tetun (beta) and for English when offline.
import { D } from './dict.js';
import { fkey, words, levenshtein } from './text.js';
import { learnedFix, learnedPair } from './learn.js';

export const MODELS = {
  en: { id: 'onnx-community/whisper-base.en', size: 77, label: 'English speech', language: null, small: 'onnx-community/whisper-tiny.en', smallSize: 41 },
  tet: { id: 'onnx-community/whisper-base', size: 77, label: 'Tetun speech (beta)', language: 'indonesian', small: 'onnx-community/whisper-tiny', smallSize: 41 },
};
// iPhone/iPad (all iOS browsers use Safari's engine) have tight WebAssembly memory limits.
export const IS_IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
// iOS before 17.5 has a Safari JIT bug that breaks ONNX Runtime 1.24+ (microsoft/onnxruntime#33426),
// so those phones use the older "compat" engine (vendor/compat/).
const IOS_VER = (() => { const m = navigator.userAgent.match(/OS (\d+)_(\d+)/); return m && IS_IOS ? +m[1] + +m[2] / 100 : null; })();
let engineKind = IOS_VER && IOS_VER < 17.05 ? 'compat' : 'current';
try { if (localStorage.getItem('lia.engineKind')) engineKind = localStorage.getItem('lia.engineKind'); } catch {}
// The compatible engine runs single-threaded, so English uses the small model there (fast and still
// accurate for English); Tetun keeps the base model, where accuracy matters most.
function useCompatModels() { const e = MODELS.en; if (!e.isSmall) { e.id = e.small; e.size = e.smallSize; e.isSmall = true; } }
export function engineName() { return engineKind === 'compat' ? 'compatible engine (for older iPhones)' : 'current engine'; }
const IS_PHONE = IS_IOS || /Android|Mobile/i.test(navigator.userAgent);
const ENGINE = { maxPages: IS_IOS ? 8192 : 16384, single: IS_PHONE }; // 512 MB on iOS, 1 GB elsewhere
// Engine settings, tried in order until one works on this phone; the winner is remembered.
// Some iPhones fail inside ONNX Runtime ("Could not find OrtValue ...") with the default
// multi-threaded engine even though desktop Safari works, so safer settings follow.
export const ENGINE_CONFIGS = [
  { name: 'standard' },
  { name: 'no graph rewriting', level: 'disabled' },
  { name: 'single thread', threads: 1 },
  { name: 'single thread, memory reserved up front', threads: 1, level: 'disabled', initPages: IS_IOS ? 6144 : 4096 },
];
let engineCfg = 0;
try { engineCfg = Math.min(ENGINE_CONFIGS.length - 1, +(localStorage.getItem('lia.engineCfg') || 0)); } catch {}
export function engineSetting() { return ENGINE_CONFIGS[engineCfg].name; }
if (engineKind === 'compat') useCompatModels();
// Engine version 3: forget fallbacks remembered while the old engine (4 GB reservation) was cached.
try {
  if (localStorage.getItem('lia.engineVer') !== '3') {
    for (const k of ['lia.modelSmall.en', 'lia.modelSmall.tet', 'lia.safeSessions']) localStorage.removeItem(k);
    localStorage.setItem('lia.engineVer', '3');
  }
} catch {}
// Phones that can't fit the base model fall back to the tiny one (remembered on this phone).
for (const lang of Object.keys(MODELS)) {
  try { if (localStorage.getItem('lia.modelSmall.' + lang) === '1') { MODELS[lang].id = MODELS[lang].small; MODELS[lang].size = MODELS[lang].smallSize; MODELS[lang].isSmall = true; } } catch {}
}
// tetLM: rescore Tetun speech with the Labadain word-pair model (tools/train_lm.py) when it can be loaded.
export const speechSettings = { engine: 'auto', tetProxy: 'indonesian', tetLM: true };
// Typical everyday Tetun used to prime Whisper toward Tetun words and spelling.
// Everyday spoken Tetun (dialogue lines from the Peace Corps course, INL spelling) used to
// prime Whisper toward Tetun words and casual phrasing.
export const TETUN_PROMPT = "Bondia, tiu. Ita bá ne'ebé? Ha'u bele bá uma ka? Ha'u lakohi bá, tanba kole ona. Alin lakohi han. Mai ita bá uma. Ita bá han tuku hira? Ha'u bosu ona. To'o ona! Ó hosi ne'ebé? Obrigadu barak.";

const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
export const deviceSpeechAvailable = !!SR;

// ---------------------------------------------------------------- Whisper worker
let worker = null, reqId = 0;
const pending = new Map();
const progressListeners = new Set();
export const modelState = { en: 'unknown', tet: 'unknown' }; // unknown | loading | ready | error

function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL('./whisper-worker.js' + (engineKind === 'compat' ? '?engine=compat' : ''), import.meta.url), { type: 'module' });
  worker.onmessage = ({ data }) => {
    if (data.type === 'progress') { for (const fn of progressListeners) fn(data); return; }
    if (data.type === 'safe-mode') { try { localStorage.setItem('lia.safeSessions', '1'); } catch {} return; }
    const p = pending.get(data.id);
    if (!p) return;
    pending.delete(data.id);
    if (data.type === 'error') p.reject(new Error(data.message)); else p.resolve(data);
  };
  worker.onerror = (e) => { for (const p of pending.values()) p.reject(new Error(e.message || 'Speech worker failed')); pending.clear(); };
  return worker;
}
function call(msg, transfer) {
  const id = ++reqId;
  let safe = false; try { safe = localStorage.getItem('lia.safeSessions') === '1'; } catch {}
  let cfg = ENGINE_CONFIGS[engineCfg];
  if (engineKind === 'compat') cfg = { ...cfg, threads: 1 }; // the older engine hangs when multi-threaded
  try { const f = +(localStorage.getItem('lia.testFailCfgs') || 0); if (engineCfg < f && engineKind !== 'compat') cfg = { ...cfg, testFail: true }; } catch {}
  return new Promise((resolve, reject) => { pending.set(id, { resolve, reject }); getWorker().postMessage({ ...msg, id, safe, maxPages: ENGINE.maxPages, single: ENGINE.single, cfg }, transfer || []); });
}
export function onModelProgress(fn) { progressListeners.add(fn); return () => progressListeners.delete(fn); }

export async function loadModel(lang) {
  modelState[lang] = 'loading';
  const m = MODELS[lang], attempts = [];
  const engineError = (e) => /create a session|OrtValue|kernel|RangeError|out of memory|backend|abort|allocat/i.test(String(e && e.message));
  const short = (e) => String(e && e.message || e).replace(/\/mnt\/[^ ]*\/onnxruntime\//g, '').slice(0, 160);
  const tryLoad = async () => { await call({ type: 'load', model: m.id }); modelState[lang] = 'ready'; markDownloaded(lang); };
  const first = engineCfg;
  for (let ci = first; ci < ENGINE_CONFIGS.length; ci++) {
    if (ci !== engineCfg) {
      resetWorker(); engineCfg = ci;
      for (const fn of progressListeners) fn({ status: 'retry', model: m.id, text: `Trying another engine setting (${ci + 1} of ${ENGINE_CONFIGS.length}): ${ENGINE_CONFIGS[ci].name}…` });
      await new Promise(r => setTimeout(r, 1200)); // let the previous engine's memory go
    }
    try {
      await tryLoad();
      try { localStorage.setItem('lia.engineCfg', String(ci)); } catch {}
      return ci === first ? undefined : 'setting';
    } catch (e) {
      attempts.push(`${m.isSmall ? 'small model, ' : ''}${ENGINE_CONFIGS[ci].name}: ${short(e)}`);
      if (!engineError(e)) { modelState[lang] = 'error'; throw e; } // e.g. no internet: don't keep trying
    }
  }
  // The "Could not find OrtValue" failure is the iOS < 17.5 Safari bug: switch to the older engine.
  if (engineKind !== 'compat' && attempts.some(a => /OrtValue/.test(a))) {
    resetWorker(); engineKind = 'compat'; engineCfg = 0; useCompatModels();
    for (const fn of progressListeners) fn({ status: 'retry', model: m.id, text: 'Trying the compatible engine for older iPhones (downloads about 22 MB once)…' });
    await new Promise(r => setTimeout(r, 1200));
    try {
      await tryLoad();
      try { localStorage.setItem('lia.engineKind', 'compat'); localStorage.setItem('lia.engineCfg', '0'); } catch {}
      return 'compat';
    } catch (e) { attempts.push(`compatible engine: ${short(e)}`); if (!engineError(e)) { modelState[lang] = 'error'; throw e; } }
  }
  // Last resort: the small model with the safest setting.
  if (!m.isSmall) {
    resetWorker(); engineCfg = ENGINE_CONFIGS.length - 1;
    m.id = m.small; m.size = m.smallSize; m.isSmall = true;
    for (const fn of progressListeners) fn({ status: 'retry', model: m.id, text: 'Trying the smaller speech model…' });
    await new Promise(r => setTimeout(r, 1200));
    try {
      await tryLoad();
      try { localStorage.setItem('lia.modelSmall.' + lang, '1'); localStorage.setItem('lia.engineCfg', String(engineCfg)); } catch {}
      return 'small';
    } catch (e) { attempts.push(`small model, ${ENGINE_CONFIGS[engineCfg].name}: ${short(e)}`); }
  }
  modelState[lang] = 'error';
  const err = new Error('Offline speech could not start on this phone. Please send these details:\n' + attempts.join('\n'));
  err.attempts = attempts;
  throw err;
}
function resetWorker() {
  try { worker && worker.terminate(); } catch {}
  worker = null;
  for (const p of pending.values()) p.reject(new Error('Speech engine restarted'));
  pending.clear();
  for (const k of Object.keys(modelState)) if (modelState[k] === 'ready') modelState[k] = 'unknown';
}
function markDownloaded(lang) { try { localStorage.setItem('lia.model.' + lang, '1'); } catch {} }
export function isDownloaded(lang) { try { return localStorage.getItem('lia.model.' + lang) === '1'; } catch { return false; } }

async function whisperTranscribe(lang, audio) {
  const m = MODELS[lang];
  const language = lang === 'tet' ? speechSettings.tetProxy : m.language;
  const r = await call({ type: 'transcribe', model: m.id, audio, language, prompt: lang === 'tet' ? TETUN_PROMPT : null }, []);
  return r.text;
}

// ---------------------------------------------------------------- Tetun correction
// Whisper has never been trained on Tetun, so its output is "Tetun-sounding" text in
// Indonesian/Portuguese spelling. Snap each word to the closest dictionary word.
// Sound-alike folding for Indonesian/Portuguese spellings Whisper tends to produce.
function phon(k) {
  return k.replace(/^h/, '').replace(/ch/g, 'x').replace(/c(?=[ei])/g, 's').replace(/c/g, 'k').replace(/qu/g, 'k')
    .replace(/ny/g, 'n').replace(/ou/g, 'o').replace(/[ie]$/, 'e').replace(/[uo]$/, 'u').replace(/h$/, '').replace(/ng$/, 'n');
}
const nearCache = new Map(), nearKCache = new Map();
// The n closest dictionary words to k, as [{w, d}], best first.
function nearestK(k, n = 6) {
  if (nearKCache.has(k)) return nearKCache.get(k);
  const max = k.length <= 2 ? 0 : k.length <= 4 ? 1 : 2;
  const pk = phon(k), res = [];
  if (D.tetFuzzy.has(k)) res.push({ w: k, d: 0, s: -9 });
  if (max > 0) for (const cand of D.words1) {
    if (cand === k || Math.abs(cand.length - k.length) > max) continue;
    let d = levenshtein(k, cand, max);
    if (d > max) continue;
    if (phon(cand) === pk) d = Math.min(d, 0.5);
    const f = (D.freq[cand] || 0) + (D.freq['~' + cand] || 0) * 0.5;
    res.push({ w: cand, d, s: d - Math.log10(1 + f) * 0.7 + (f ? 0 : 0.6) });
  }
  const top = res.sort((a, b) => a.s - b.s).slice(0, n);
  nearKCache.set(k, top);
  return top;
}
function nearest(k) {
  if (nearCache.has(k)) return nearCache.get(k);
  let res = null;
  if (D.tetFuzzy.has(k)) res = { w: k, d: 0 };
  else {
    const max = k.length <= 2 ? 0 : k.length <= 4 ? 1 : 2;
    const pk = phon(k);
    let bestScore = Infinity;
    if (max > 0) for (const cand of D.words1) {
      if (Math.abs(cand.length - k.length) > max) continue;
      let d = levenshtein(k, cand, max);
      if (d > max) continue;
      if (phon(cand) === pk) d = Math.min(d, 0.5);
      const f = (D.freq[cand] || 0) + (D.freq['~' + cand] || 0) * 0.5; // written + spoken use
      const score = d - Math.log10(1 + f) * 0.7 + (f ? 0 : 0.6);
      if (score < bestScore) { bestScore = score; res = { w: cand, d }; }
    }
  }
  nearCache.set(k, res);
  return res;
}
// word-pair counts: verified sentences + (weighted) the user's own confirmed conversations
const big = (a, b) => (D.freq[a + ' ' + b] || 0) + 4 * learnedPair(a, b);

// Whisper has never been trained on Tetun, so its output is "Tetun-sounding" text in
// Indonesian/Portuguese spelling. Snap each word to the closest dictionary word,
// splitting run-together words and preferring common words and word pairs.
export function correctTetun(text) {
  // corrections learned from this user's confirmed conversations come first
  text = words(text).map(w => learnedFix(fkey(w)) || w).join(' ') + ((String(text).trim().match(/[?.!]$/) || [''])[0]);
  if (speechSettings.tetLM && LM) return correctTetunLM(text);
  const toks = words(text).map(w => ({ w, k: fkey(w) })).filter(t => t.k);
  const out = [];
  for (let i = 0; i < toks.length; i++) {
    const { w, k } = toks[i];
    if (/^\d+$/.test(k)) { out.push(w); continue; }
    if (D.tetFuzzy.has(k)) { out.push(preferredSpelling(w, D.tetFuzzy.get(k))); continue; }
    if (D.casual.indonesian[w.toLowerCase()]) { out.push(w.toLowerCase()); continue; } // code-switching: keep Indonesian words
    const prev = out.length ? fkey(out[out.length - 1]) : '';
    let best = null, bestCost = Infinity;
    const one = nearest(k);
    if (one) { best = [one.w]; bestCost = one.d - (prev && big(prev, one.w) ? 0.5 : 0); }
    // split one heard word into two dictionary words ("kemubei" -> hemu bee)
    if (k.length >= 5) for (let s = 2; s <= k.length - 2; s++) {
      for (const a of nearestK(k.slice(0, s), 4)) for (const b of nearestK(k.slice(s), 6)) {
        const c = big(a.w, b.w);
        const cost = a.d + b.d + 0.6 - (c >= 3 ? 1.2 : c ? 0.8 : 0);
        if (cost < bestCost) { bestCost = cost; best = [a.w, b.w]; }
      }
    }
    // join with the next heard word ("ne ebe" -> ne'ebé)
    if (toks[i + 1] && !D.tetFuzzy.has(toks[i + 1].k)) {
      const j = nearest(k + toks[i + 1].k);
      if (j && j.d + 0.3 < bestCost) { bestCost = j.d + 0.3; best = [j.w]; i++; }
    }
    if (best && bestCost <= 2.5) out.push(...best.map(x => preferredSpelling(x, D.tetFuzzy.get(x))));
    else out.push(w);
  }
  const end = (String(text).trim().match(/[?.!]$/) || [''])[0];
  return rescorePairs(out).join(' ') + end;
}

// Second pass using word-pair counts from the verified sentences:
//  - re-split two heard words ("kala e" -> ka lae)
//  - swap a rare word for a close, common one that fits after the previous word ("ita dia" -> ita di'ak)
function rescorePairs(ws) {
  const out = ws.slice();
  for (let i = 0; i + 1 < out.length; i++) {
    const a = fkey(out[i]), b = fkey(out[i + 1]);
    if (!a || !b) continue;
    const s = (a + b).replace(/ /g, ''), cur = big(a, b);
    for (let j = 1; j < s.length; j++) {
      const x = s.slice(0, j), y = s.slice(j);
      if (x === a && y === b) continue;
      if (!D.tetFuzzy.has(x) || !D.tetFuzzy.has(y)) continue;
      const c = big(x, y);
      if (c >= 3 && c > cur + 2) {
        out[i] = preferredSpelling(x, D.tetFuzzy.get(x));
        out[i + 1] = preferredSpelling(y, D.tetFuzzy.get(y));
        break;
      }
    }
  }
  for (let i = 1; i < out.length; i++) {
    const prev = fkey(out[i - 1]), cur = fkey(out[i]);
    if (!cur || (D.freq[cur] || 0) >= 5 || D.casual.indonesian[out[i].toLowerCase()]) continue;
    let best = null, bestC = Math.max(2, big(prev, cur));
    for (const cand of D.words1) {
      if (Math.abs(cand.length - cur.length) > 1) continue;
      const c = big(prev, cand);
      if (c > bestC + 1 && cand[0] === cur[0] && levenshtein(cur, cand, 1) <= 1) { bestC = c; best = cand; }
    }
    if (best) out[i] = preferredSpelling(best, D.tetFuzzy.get(best));
  }
  return out;
}
// ---------------------------------------------------------------- Tetun word-pair model (optional)
// Word, pair and triple counts from Labadain-30k+ (12 M words of Tetun web text, CC-BY-4.0),
// built by tools/train_lm.py. Looked for in app/data/ first, then in the repo's models/ folder.
const LM_URLS = ['../data/tetun-lm.json', '../../models/lm/tetun-lm.json'].map(u => new URL(u, import.meta.url).href);
let LM = null, lmPromise = null;
export function loadTetunLM() {
  lmPromise ??= (async () => {
    for (const u of LM_URLS) { try { const r = await fetch(u); if (r.ok) { LM = await r.json(); return true; } } catch {} }
    return false;
  })();
  return lmPromise;
}
export const lmParams = { lm: 0.5, edit: 1.6, split: 0.3, join: 1.0, alt: 1.5, keep: 3.0, beam: 24, nOne: 8, nA: 2, nB: 6 }; // tuned on models/eval/stt dev clips
// log10 P(w | p2 p1) with "stupid backoff" (factor 0.4) to pairs, then single words.
function lmLogP(w, p1, p2) {
  if (p2 && p1) { const c = LM.t[p2 + ' ' + p1 + ' ' + w]; if (c) return Math.log10(c / LM.b[p2 + ' ' + p1]); }
  let pen = p2 && p1 ? -0.4 : 0;
  if (p1) { const c = LM.b[p1 + ' ' + w]; if (c && LM.u[p1]) return pen + Math.log10(c / LM.u[p1]); pen -= 0.4; }
  return pen + Math.log10((LM.u[w] || 0.5) / LM.n);
}
// Dictionary words within edit distance of k, as [{w, d}] (sound-alikes count 0.5), nearest and commonest first.
const lmCandCache = new Map();
function lmCands(k, n) {
  const key = k + '|' + n;
  if (lmCandCache.has(key)) return lmCandCache.get(key);
  const max = k.length <= 2 ? 0 : k.length <= 4 ? 1 : 2, pk = phon(k), res = [];
  if (D.tetFuzzy.has(k)) res.push({ w: k, d: 0 });
  if (max > 0) for (const cand of D.words1) {
    if (cand === k || Math.abs(cand.length - k.length) > max) continue;
    let d = levenshtein(k, cand, max);
    if (d > max) continue;
    if (phon(cand) === pk) d = Math.min(d, 0.5);
    res.push({ w: cand, d });
  }
  const top = res.sort((a, b) => a.d - b.d || (LM.u[b.w] || 0) - (LM.u[a.w] || 0)).slice(0, n);
  lmCandCache.set(key, top);
  return top;
}
// Lattice of readings for each heard word (dictionary neighbours, split in two, joined with the
// next word, or kept as heard), searched with a beam using the word-pair model.
function correctTetunLM(text) {
  const P = lmParams;
  const toks = words(text).map(w => ({ w, k: fkey(w) })).filter(t => t.k);
  const opts = toks.map(() => []); // opts[i] = [{len, ws:[key|null], surf, cost}]
  for (let i = 0; i < toks.length; i++) {
    const { w, k } = toks[i], known = D.tetFuzzy.has(k), cap = /^\p{Lu}/u.test(w);
    if (/^\d+$/.test(k)) { opts[i].push({ len: 1, ws: [null], surf: [w], cost: 0 }); continue; }
    for (const c of lmCands(k, P.nOne)) opts[i].push({ len: 1, ws: [c.w], surf: [c.w === k ? w : null], cap, cost: P.edit * c.d + (known && c.w !== k ? P.alt : 0) });
    if (!known) opts[i].push({ len: 1, ws: [null], surf: [w], cost: P.keep });
    const splits = (s, len, extra) => {
      for (let j = 2; j <= s.length - 1; j++) {
        for (const a of lmCands(s.slice(0, j), P.nA)) for (const b of lmCands(s.slice(j), P.nB))
          opts[i].push({ len, ws: [a.w, b.w], cap, cost: P.edit * (a.d + b.d) + extra });
      }
    };
    if (k.length >= 4) splits(k, 1, P.split);
    const nx = toks[i + 1];
    if (nx && !/^\d+$/.test(nx.k)) {
      const j = k + nx.k;
      for (const c of lmCands(j, P.nA)) opts[i].push({ len: 2, ws: [c.w], cap, cost: P.edit * c.d + P.join });
      splits(j, 2, P.join); // re-split two heard words elsewhere ("kala e" -> ka lae)
    }
  }
  // beam search; hypotheses recombine on their last two words
  let beams = new Map([[0, [{ out: [], keys: [], score: 0 }]]]);
  const done = [];
  for (let i = 0; i <= toks.length; i++) {
    const hs = (beams.get(i) || []).sort((a, b) => b.score - a.score).slice(0, P.beam);
    if (i === toks.length) { done.push(...hs); break; }
    for (const h of hs) for (const o of opts[i]) {
      const keys = h.keys.slice(), out = h.out.slice();
      let s = h.score - o.cost;
      o.ws.forEach((x, m) => {
        const p1 = keys[keys.length - 1], p2 = keys[keys.length - 2];
        s += P.lm * (x ? lmLogP(x, p1, p2) : Math.log10(0.5 / LM.n) - 0.5);
        keys.push(x || '');
        // keep the heard spelling when it is already a dictionary word; keep its capital letter
        let sp = x ? preferredSpelling(o.surf?.[m] || x, D.tetFuzzy.get(x)) : o.surf[m];
        if (m === 0 && o.cap && sp) sp = sp[0].toUpperCase() + sp.slice(1);
        out.push(sp);
      });
      const ni = i + o.len, sig = keys.slice(-2).join(' ');
      const list = beams.get(ni) || [];
      const same = list.find(e => e.sig === sig);
      if (same) { if (same.score < s) Object.assign(same, { out, keys, score: s }); }
      else { list.push({ out, keys, score: s, sig }); beams.set(ni, list); }
    }
  }
  const best = done.sort((a, b) => b.score - a.score)[0];
  const end = (String(text).trim().match(/[?.!]$/) || [''])[0];
  return best ? best.out.join(' ') + end : String(text).trim();
}

function preferredSpelling(surface, heads) {
  const low = surface.toLowerCase();
  if (heads.some(h => h.toLowerCase() === low) && (D.freq['=' + low] || 0) > 0) return surface;
  // the spelling most used in the verified sentences, else the shortest
  const h = [...heads].sort((a, b) => ((D.freq['=' + b.toLowerCase()] || 0) - (D.freq['=' + a.toLowerCase()] || 0)) || a.length - b.length)[0];
  return /^\p{Lu}/u.test(surface) ? h[0].toUpperCase() + h.slice(1) : h;
}

// ---------------------------------------------------------------- microphone capture
class Capture {
  async start(onLevel) {
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
    const AC = window.AudioContext || window.webkitAudioContext;
    try { this.ctx = new AC({ sampleRate: 16000 }); } catch { this.ctx = new AC(); }
    this.rate = this.ctx.sampleRate;
    const src = this.ctx.createMediaStreamSource(this.stream);
    const proc = this.ctx.createScriptProcessor(4096, 1, 1);
    this.chunks = [];
    proc.onaudioprocess = (e) => {
      const d = e.inputBuffer.getChannelData(0);
      this.chunks.push(new Float32Array(d));
      if (onLevel) { let s = 0; for (let i = 0; i < d.length; i += 8) s += d[i] * d[i]; onLevel(Math.sqrt(s / (d.length / 8))); }
    };
    src.connect(proc); proc.connect(this.ctx.destination);
    this.proc = proc; this.src = src;
  }
  audio() {
    const n = this.chunks.reduce((a, c) => a + c.length, 0);
    const buf = new Float32Array(n);
    let o = 0; for (const c of this.chunks) { buf.set(c, o); o += c.length; }
    return this.rate === 16000 ? buf : resample(buf, this.rate, 16000);
  }
  seconds() { return this.chunks.reduce((a, c) => a + c.length, 0) / this.rate; }
  stop() {
    try { this.proc.disconnect(); this.src.disconnect(); } catch {}
    this.stream?.getTracks().forEach(t => t.stop());
    this.ctx?.close();
  }
}
function resample(buf, from, to) {
  const ratio = from / to, n = Math.floor(buf.length / ratio), out = new Float32Array(n);
  for (let i = 0; i < n; i++) { const x = i * ratio, i0 = Math.floor(x), f = x - i0; out[i] = buf[i0] * (1 - f) + (buf[i0 + 1] || 0) * f; }
  return out;
}

// ---------------------------------------------------------------- Recogniser facade
let deviceFailed = false; // the phone's own recogniser errored this session: stay offline
export function pickEngine(lang) {
  if (lang === 'tet') return 'whisper';
  if (speechSettings.engine === 'whisper' || deviceFailed || !deviceSpeechAvailable) return 'whisper';
  if (speechSettings.engine === 'device') return 'device';
  // Auto: the tested offline pack whenever it is downloaded; the phone's live recogniser only
  // when online and the pack isn't there yet.
  return isDownloaded(lang) || !navigator.onLine ? 'whisper' : 'device';
}

/** Start listening. Returns a controller with stop(). Callbacks: onPartial(text), onFinal(text), onStatus(msg), onError(err). */
export async function listen(lang, cb) {
  const engine = pickEngine(lang);
  return engine === 'device' ? listenDevice(lang, cb) : listenWhisper(lang, cb);
}

function listenDevice(lang, cb) {
  const rec = new SR();
  rec.lang = 'en-US';
  rec.continuous = true;
  rec.interimResults = true;
  try { if ('processLocally' in rec && !navigator.onLine) rec.processLocally = true; } catch {}
  let finalText = '', stopped = false;
  rec.onresult = (e) => {
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (r.isFinal) finalText += r[0].transcript + ' '; else interim += r[0].transcript;
    }
    cb.onPartial((finalText + interim).trim());
  };
  rec.onerror = (e) => {
    if (e.error === 'no-speech' || e.error === 'aborted') return;
    if (e.error === 'not-allowed') { cb.onError(new Error('Microphone permission was blocked. Allow it in your browser settings.')); return; }
    deviceFailed = true; // network, service-not-allowed, etc.: use the offline pack from now on
    cb.onError(new Error("The phone's live recogniser isn't available. Lia switched to offline speech: tap the microphone again."));
  };
  rec.onend = () => { if (!stopped) { try { rec.start(); } catch { cb.onFinal(finalText.trim()); } } else cb.onFinal(finalText.trim()); };
  rec.start();
  cb.onStatus('Listening…');
  return { engine: 'device', stop() { stopped = true; try { rec.stop(); } catch { cb.onFinal(finalText.trim()); } } };
}

async function listenWhisper(lang, cb) {
  const cap = new Capture();
  if (modelState[lang] !== 'ready') {
    cb.onStatus(isDownloaded(lang) ? 'Loading offline speech…' : `Downloading ${MODELS[lang].label} (${MODELS[lang].size} MB, once)…`);
    await loadModel(lang);
  }
  if (lang === 'tet' && speechSettings.tetLM) await loadTetunLM();
  await cap.start(cb.onLevel);
  cb.onStatus(lang === 'tet' ? 'Listening (Tetun beta)…' : 'Listening (offline)…');
  let busy = false, stopped = false, lastLen = 0, longNotified = false;
  const fix = t => (lang === 'tet' ? correctTetun(t) : t);
  // live partials: re-transcribe the growing buffer whenever the worker is free
  const tick = async () => {
    if (stopped) return;
    const secs = cap.seconds();
    if (!busy && secs > 1 && secs - lastLen > 1.2 && secs < 28) {
      busy = true; lastLen = secs;
      const a = cap.audio();
      try { if (hasSpeech(a)) { const t = await whisperTranscribe(lang, a); if (!stopped && t) cb.onPartial(fix(t)); } } catch (e) { /* partial failures are not fatal */ }
      busy = false;
    }
    if (secs >= 90 && !stopped && !longNotified && cb.onLongStop) { longNotified = true; cb.onLongStop(); } // use Long conversation for more
    if (!stopped) setTimeout(tick, 300);
  };
  setTimeout(tick, 800);
  return {
    engine: 'whisper',
    async stop() {
      stopped = true;
      cap.stop();
      cb.onStatus('Transcribing…');
      const audio = cap.audio();
      if (audio.length < 16000 * 0.4 || !hasSpeech(audio)) { cb.onFinal(''); return; }
      try { const t = await whisperTranscribe(lang, audio); cb.onFinal(fix(t), { raw: t, audio }); }
      catch (e) { cb.onError(e); }
    },
  };
}

// ---------------------------------------------------------------- plain recording (voice collection)
/** Record from the microphone without transcribing. Returns {stop(): Promise<Float32Array 16 kHz>, seconds()}. */
export async function record(onLevel) {
  const cap = new Capture();
  await cap.start(onLevel);
  return { seconds: () => cap.seconds(), async stop() { cap.stop(); return cap.audio(); } };
}
/** Raw recogniser output for a recording (before dictionary correction). */
export async function transcribeRaw(lang, audio) {
  if (lang === 'tet' && speechSettings.tetLM) await loadTetunLM();
  if (modelState[lang] !== 'ready') await loadModel(lang);
  return whisperTranscribe(lang, audio);
}
/** Rough loudness check so silent or clipped takes can be flagged before saving. */
export function audioQuality(audio) {
  let sum = 0, peak = 0;
  for (let i = 0; i < audio.length; i += 4) { const x = Math.abs(audio[i]); sum += x * x; if (x > peak) peak = x; }
  const rms = Math.sqrt(sum / (audio.length / 4));
  return { rms, peak, seconds: audio.length / 16000, tooQuiet: rms < 0.008, clipped: peak > 0.99, tooShort: audio.length < 16000 * 0.6 };
}

// ---------------------------------------------------------------- continuous listening (long conversations)
/**
 * Record continuously and hand back speech in pieces of roughly 6–25 s, cut at pauses,
 * so a long conversation can be transcribed while it is still going on.
 * Audio is not kept in memory after each piece is handed over.
 * Returns { stop(): Promise<void>, seconds() }.
 */
export async function stream({ onSegment, onLevel }) {
  const media = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  const AC = window.AudioContext || window.webkitAudioContext;
  let ctx; try { ctx = new AC({ sampleRate: 16000 }); } catch { ctx = new AC(); }
  const rate = ctx.sampleRate;
  const src = ctx.createMediaStreamSource(media);
  const proc = ctx.createScriptProcessor(4096, 1, 1);
  const chunkSec = 4096 / rate;
  let seg = [], segRms = [], total = 0, segStart = 0, floor = 0.01, stopped = false;
  const MIN = 6, MAX = 25, QUIET_CHUNKS = Math.max(2, Math.round(0.5 / chunkSec));
  const emit = (n) => {
    const part = seg.slice(0, n);
    seg = seg.slice(n); segRms = segRms.slice(n);
    const len = part.reduce((a, c) => a + c.length, 0);
    if (len < rate * 0.7) { segStart = total - seg.length * chunkSec; return; }
    const buf = new Float32Array(len); let o = 0; for (const c of part) { buf.set(c, o); o += c.length; }
    const t0 = segStart, t1 = t0 + len / rate;
    segStart = t1;
    onSegment(rate === 16000 ? buf : resample(buf, rate, 16000), { t0, t1 });
  };
  proc.onaudioprocess = (e) => {
    if (stopped) return;
    const d = new Float32Array(e.inputBuffer.getChannelData(0));
    let s = 0; for (let i = 0; i < d.length; i += 4) s += d[i] * d[i];
    const rms = Math.sqrt(s / (d.length / 4));
    floor = rms < floor ? floor * 0.9 + rms * 0.1 : floor * 0.995 + rms * 0.005; // slow-moving noise floor
    seg.push(d); segRms.push(rms); total += chunkSec;
    if (onLevel) onLevel(rms);
    const segSec = seg.length * chunkSec;
    const quiet = Math.max(0.008, floor * 2.2);
    if (segSec >= MIN && segRms.slice(-QUIET_CHUNKS).every(r => r < quiet)) emit(seg.length);
    else if (segSec >= MAX) {
      // no clear pause: cut at the quietest moment in the last 5 seconds
      const look = Math.round(5 / chunkSec); let best = seg.length - 1, bestR = Infinity;
      for (let i = Math.max(1, seg.length - look); i < seg.length; i++) if (segRms[i] < bestR) { bestR = segRms[i]; best = i; }
      emit(best + 1);
    }
  };
  src.connect(proc); proc.connect(ctx.destination);
  return {
    seconds: () => total,
    /** false once iOS has cut the microphone off (screen locked, app switched, phone call). */
    alive: () => !stopped && media.getAudioTracks().some(t => t.readyState === 'live') && ctx.state !== 'closed',
    resume: () => { try { if (ctx.state === 'suspended') ctx.resume(); } catch {} },
    async stop() {
      stopped = true;
      try { proc.disconnect(); src.disconnect(); } catch {}
      media.getTracks().forEach(t => t.stop());
      emit(seg.length);
      try { await ctx.close(); } catch {}
    },
  };
}

/** How common a Tetun word is (word-pair model counts if loaded, else the example corpus). */
export function wordCount(key) { return (LM && LM.u[key]) || D.freq[key] || 0; }
export function lmTotal() { return LM ? LM.n : 50000; }

/**
 * Is there actual speech in this audio? Whisper "hears" words in silence and steady noise
 * (English: "you"; Tetun via Indonesian: invented sentences), so audio without speech must
 * never reach it. Speech has short loud frames well above the background level, while
 * silence, wind or a steady hum stays flat.
 */
export function hasSpeech(audio, rate = 16000) {
  const frame = Math.round(rate * 0.02), n = Math.floor(audio.length / frame);
  if (n < 10) return false;
  const rms = new Float32Array(n);
  for (let f = 0; f < n; f++) {
    let s = 0; const o = f * frame;
    for (let i = 0; i < frame; i++) { const x = audio[o + i]; s += x * x; }
    rms[f] = Math.sqrt(s / frame);
  }
  const sorted = Array.from(rms).sort((a, b) => a - b);
  const p10 = sorted[Math.floor(n * 0.1)], p95 = sorted[Math.floor(n * 0.95)];
  const floor = Math.max(p10, 0.0015);
  const thr = Math.max(0.012, floor * 4);
  const loudFrames = Array.from(rms).filter(r => r > thr);
  // at least a quarter-second of clearly louder-than-background frames, and real variation
  if (!(loudFrames.length * 0.02 >= 0.25 && p95 / floor > 4)) return false;
  // Speech rises and falls with every syllable; a hum, engine or fan stays flat.
  const mean = loudFrames.reduce((a, b) => a + b, 0) / loudFrames.length;
  const cv = Math.sqrt(loudFrames.reduce((a, b) => a + (b - mean) ** 2, 0) / loudFrames.length) / mean;
  let onsets = 0, below = true;
  for (let f = 0; f < n; f++) { if (below && rms[f] > thr) { onsets++; below = false; } else if (rms[f] < thr * 0.6) below = true; }
  return cv > 0.25 || onsets >= 3;
}
