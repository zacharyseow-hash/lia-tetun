// Speech-to-text. Two engines:
//  - device: the browser/OS recogniser (Web Speech API). Live word-by-word, English only,
//            usually needs internet (some Chrome versions can run it on-device).
//  - whisper: Whisper running inside the app (fully offline once downloaded).
//             Used for Tetun (beta) and for English when offline.
import { D } from './dict.js';
import { fkey, words, levenshtein } from './text.js';

export const MODELS = {
  en: { id: 'onnx-community/whisper-base.en', size: 77, label: 'English speech', language: null },
  tet: { id: 'onnx-community/whisper-base', size: 77, label: 'Tetun speech (beta)', language: 'indonesian' },
};
export const speechSettings = { engine: 'auto', tetProxy: 'indonesian' };
// Typical everyday Tetun used to prime Whisper toward Tetun words and spelling.
export const TETUN_PROMPT = "Bondia, tiu. Ita bá ne'ebé? Ha'u bá uma. Obrigadu barak. Ha'u hamlaha. Mai ita han. Ita naran saida? Ha'u hosi Dili. Ne'e di'ak tebes. Labarik sira halimar iha tasi ninin.";

const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
export const deviceSpeechAvailable = !!SR;

// ---------------------------------------------------------------- Whisper worker
let worker = null, reqId = 0;
const pending = new Map();
const progressListeners = new Set();
export const modelState = { en: 'unknown', tet: 'unknown' }; // unknown | loading | ready | error

function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL('./whisper-worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = ({ data }) => {
    if (data.type === 'progress') { for (const fn of progressListeners) fn(data); return; }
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
  return new Promise((resolve, reject) => { pending.set(id, { resolve, reject }); getWorker().postMessage({ ...msg, id }, transfer || []); });
}
export function onModelProgress(fn) { progressListeners.add(fn); return () => progressListeners.delete(fn); }

export async function loadModel(lang) {
  modelState[lang] = 'loading';
  try { await call({ type: 'load', model: MODELS[lang].id }); modelState[lang] = 'ready'; markDownloaded(lang); }
  catch (e) { modelState[lang] = 'error'; throw e; }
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
    const f = D.freq[cand] || 0;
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
      const f = D.freq[cand] || 0;
      const score = d - Math.log10(1 + f) * 0.7 + (f ? 0 : 0.6);
      if (score < bestScore) { bestScore = score; res = { w: cand, d }; }
    }
  }
  nearCache.set(k, res);
  return res;
}
const big = (a, b) => (D.freq[a + ' ' + b] || 0);

// Whisper has never been trained on Tetun, so its output is "Tetun-sounding" text in
// Indonesian/Portuguese spelling. Snap each word to the closest dictionary word,
// splitting run-together words and preferring common words and word pairs.
export function correctTetun(text) {
  const toks = words(text).map(w => ({ w, k: fkey(w) })).filter(t => t.k);
  const out = [];
  for (let i = 0; i < toks.length; i++) {
    const { w, k } = toks[i];
    if (/^\d+$/.test(k)) { out.push(w); continue; }
    if (D.tetFuzzy.has(k)) { out.push(preferredSpelling(w, D.tetFuzzy.get(k))); continue; }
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
    if (!cur || (D.freq[cur] || 0) >= 5) continue;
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
export function pickEngine(lang) {
  if (lang === 'tet') return 'whisper';
  if (speechSettings.engine === 'device') return deviceSpeechAvailable ? 'device' : 'whisper';
  if (speechSettings.engine === 'whisper') return 'whisper';
  return deviceSpeechAvailable && navigator.onLine ? 'device' : 'whisper';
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
    if (e.error === 'network') cb.onError(new Error('Live recognition needs internet. Switch speech to "Offline" in settings, or connect.'));
    else if (e.error === 'not-allowed') cb.onError(new Error('Microphone permission was blocked. Allow it in your browser settings.'));
    else cb.onError(new Error('Speech recognition error: ' + e.error));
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
  await cap.start(cb.onLevel);
  cb.onStatus(lang === 'tet' ? 'Listening (Tetun beta)…' : 'Listening (offline)…');
  let busy = false, stopped = false, lastLen = 0;
  const fix = t => (lang === 'tet' ? correctTetun(t) : t);
  // live partials: re-transcribe the growing buffer whenever the worker is free
  const tick = async () => {
    if (stopped) return;
    const secs = cap.seconds();
    if (!busy && secs > 1 && secs - lastLen > 1.2 && secs < 28) {
      busy = true; lastLen = secs;
      try { const t = await whisperTranscribe(lang, cap.audio()); if (!stopped && t) cb.onPartial(fix(t)); } catch (e) { /* partial failures are not fatal */ }
      busy = false;
    }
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
      if (audio.length < 16000 * 0.4) { cb.onFinal(''); return; }
      try { const t = await whisperTranscribe(lang, audio); cb.onFinal(fix(t)); }
      catch (e) { cb.onError(e); }
    },
  };
}
