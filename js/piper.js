// Offline Tetun voice: Piper neural TTS models run with ONNX Runtime (WASM), driven by
// a rule-based Tetun letter-to-sound converter (port of tools/tetun_g2p.py).
// Voice files are downloaded once from Hugging Face and kept in the "lia-voices" cache.

export const VOICES = {
  'bvk-pt': {
    label: 'Tetun voice A (bvanklinken, Portuguese-based)',
    onnx: 'https://huggingface.co/bvanklinken/tetun-tts-piper-pt/resolve/main/piper-pt.onnx',
    json: 'https://huggingface.co/bvanklinken/tetun-tts-piper-pt/resolve/main/piper-pt.onnx.json',
    size: 64, speaker: null,
  },
  'bvk-id': {
    label: 'Tetun voice B (bvanklinken, Indonesian-based)',
    onnx: 'https://huggingface.co/bvanklinken/tetun-tts-piper-id/resolve/main/piper-id.onnx',
    json: 'https://huggingface.co/bvanklinken/tetun-tts-piper-id/resolve/main/piper-id.onnx.json',
    size: 64, speaker: null,
  },
  joao: {
    label: 'Tetun voice C (tetun.org "joao")',
    onnx: 'https://huggingface.co/raphaelmerx/piper-voices/resolve/main/tdt/tdt_TL/joao/medium/tdt_TL-joao-medium.onnx',
    json: 'https://huggingface.co/raphaelmerx/piper-voices/resolve/main/tdt/tdt_TL/joao/medium/tdt_TL-joao-medium.onnx.json',
    size: 77, speaker: 0,
  },
};
const CACHE = 'lia-voices';

// ------------------------------------------------------------ Tetun -> IPA
const VOW = 'aeiou';
const ACC = { 'á': 'a', 'é': 'e', 'í': 'i', 'ó': 'o', 'ú': 'u', 'à': 'a', 'â': 'a', 'ê': 'e', 'ô': 'o', 'ã': 'a', 'õ': 'o' };
export function wordToPhonemes(w) {
  w = w.toLowerCase().replace(/[’‘]/g, "'").normalize('NFC');
  const s = []; let stressAt = null;
  for (const ch of w) {
    if (ACC[ch]) { stressAt = s.length; s.push(ACC[ch]); }
    else if (ch === 'ñ' || ch === 'ç' || ch === "'" || /\p{L}/u.test(ch)) s.push(ch);
  }
  const out = []; // [phoneme, isVowel, srcIndex]
  for (let i = 0; i < s.length;) {
    const c = s[i], n = s[i + 1] || '';
    if (VOW.includes(c)) { if (n === c) { out.push([c + 'ː', true, i]); i += 2; } else { out.push([c, true, i]); i++; } continue; }
    if (c === "'") { out.push(['ʔ', false, i]); i++; continue; }
    if (c === 'n' && n === 'h') { out.push(['ɲ', false, i]); i += 2; continue; }
    if (c === 'l' && (n === 'l' || n === 'h')) { out.push(['ʎ', false, i]); i += 2; continue; }
    if (c === 'r' && n === 'r') { out.push(['r', false, i]); i += 2; continue; }
    if (c === 'q' && n === 'u') { out.push(['k', false, i]); i += 2; continue; }
    if (c === 'g' && n === 'u' && 'ei'.includes(s[i + 2] || '#')) { out.push(['ɡ', false, i]); i += 2; continue; }
    if (c === 'c' && n === 'h') { out.push(['ʃ', false, i]); i += 2; continue; }
    let m = { 'ñ': 'ɲ', x: 'ʃ', j: 'ʒ', r: 'ɾ', 'ç': 's', y: 'j', g: 'ɡ' }[c];
    if (c === 'c') m = 'ei'.includes(n) && n ? 's' : 'k';
    if (c === 'g' && n && 'ei'.includes(n)) m = 'ʒ';
    out.push([m || c, false, i]); i++;
  }
  const vidx = out.map((p, k) => (p[1] ? k : -1)).filter(k => k >= 0);
  if (!vidx.length) return out.map(p => p[0]);
  let target = null;
  if (stressAt != null) for (const k of vidx) if (out[k][2] === stressAt) target = k;
  if (target == null) {
    const nuclei = [];
    for (let k = 0; k < vidx.length;) {
      const a = vidx[k];
      if (k + 1 < vidx.length && vidx[k + 1] === a + 1 && 'aeo'.includes(out[a][0][0]) && (out[a + 1][0] === 'i' || out[a + 1][0] === 'u') && !out[a][0].endsWith('ː')) { nuclei.push(a); k += 2; }
      else { nuclei.push(a); k++; }
    }
    target = nuclei.length >= 2 && !out[nuclei[nuclei.length - 1]][0].endsWith('ː') ? nuclei[nuclei.length - 2] : nuclei[nuclei.length - 1];
  }
  const res = [];
  out.forEach((p, k) => { if (k === target && vidx.length > 1) res.push('ˈ'); res.push(...p[0]); });
  return res;
}
export function sentenceToPhonemes(text) {
  const out = [];
  for (const tok of String(text).match(/[\p{L}\p{N}'’-]+|[.,!?;:]/gu) || []) {
    if (/^[.,!?;:]$/.test(tok)) { if (out[out.length - 1] === ' ') out.pop(); out.push(tok, ' '); continue; }
    for (const part of tok.split('-')) if (part) { out.push(...wordToPhonemes(part), ' '); }
  }
  while (out[out.length - 1] === ' ') out.pop();
  return out;
}

// ------------------------------------------------------------ model loading
let ortP = null;
function ort() {
  if (!ortP && /iPhone|iPad|iPod/.test(navigator.userAgent) && !globalThis.__liaWasmMaxPages) globalThis.__liaWasmMaxPages = 6144; // 384 MB on iOS
  if (!ortP) ortP = import('../vendor/ort.wasm.min.mjs').then(m => {
    const o = m.default || m;
    o.env.wasm.wasmPaths = { mjs: new URL('../vendor/ort-wasm-simd-threaded.mjs', import.meta.url).href, wasm: new URL('../vendor/ort-wasm-simd-threaded.wasm', import.meta.url).href };
    if (!self.crossOriginIsolated) o.env.wasm.numThreads = 1;
    return o;
  });
  return ortP;
}

async function cachedFetch(url, onProgress) {
  let cache = null;
  try { cache = await caches.open(CACHE); const hit = await cache.match(url); if (hit) return hit; } catch {}
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download failed (${res.status})`);
  const total = +res.headers.get('content-length') || 0;
  const reader = res.body.getReader(); const parts = []; let got = 0;
  for (;;) { const { done, value } = await reader.read(); if (done) break; parts.push(value); got += value.length; onProgress && onProgress(got, total); }
  const blob = new Blob(parts);
  const stored = new Response(blob, { headers: { 'content-type': res.headers.get('content-type') || 'application/octet-stream' } });
  try { if (cache) await cache.put(url, stored.clone()); } catch {}
  return stored;
}

export async function isVoiceDownloaded(key) {
  try { const c = await caches.open(CACHE); return !!(await c.match(VOICES[key].onnx)); } catch { return false; }
}

const loaded = new Map();
export async function loadVoice(key, onProgress) {
  if (loaded.has(key)) return loaded.get(key);
  const p = (async () => {
    const v = VOICES[key];
    const cfg = await (await cachedFetch(v.json)).json();
    const buf = await (await cachedFetch(v.onnx, onProgress)).arrayBuffer();
    const o = await ort();
    const session = await o.InferenceSession.create(new Uint8Array(buf), { executionProviders: ['wasm'] });
    return { key, cfg, session, o, speaker: v.speaker };
  })();
  loaded.set(key, p);
  try { return await p; } catch (e) { loaded.delete(key); throw e; }
}

function toIds(phonemes, map) {
  const id = (p) => (map[p] || [])[0];
  const ids = [id('^'), id('_')];
  for (const p of phonemes) { const v = id(p); if (v == null) continue; ids.push(v, id('_')); }
  ids.push(id('$'));
  return ids.filter(x => x != null);
}

export async function synthesize(voice, text) {
  const { cfg, session, o, speaker } = voice;
  const ids = toIds(sentenceToPhonemes(text), cfg.phoneme_id_map);
  const inf = cfg.inference || {};
  const feeds = {
    input: new o.Tensor('int64', BigInt64Array.from(ids.map(BigInt)), [1, ids.length]),
    input_lengths: new o.Tensor('int64', BigInt64Array.from([BigInt(ids.length)]), [1]),
    scales: new o.Tensor('float32', Float32Array.from([inf.noise_scale ?? 0.667, inf.length_scale ?? 1, inf.noise_w ?? 0.8]), [3]),
  };
  if ((cfg.num_speakers || 1) > 1) feeds.sid = new o.Tensor('int64', BigInt64Array.from([BigInt(speaker || 0)]), [1]);
  const out = await session.run(feeds);
  const audio = out[session.outputNames[0]].data;
  return { audio: Float32Array.from(audio), rate: cfg.audio.sample_rate };
}

let ctx = null;
export function makeEngine(voice) {
  return {
    async speak(text) {
      const { audio, rate } = await synthesize(voice, text);
      ctx = ctx || new (window.AudioContext || window.webkitAudioContext)();
      if (ctx.state === 'suspended') await ctx.resume();
      const buf = ctx.createBuffer(1, audio.length, rate);
      buf.copyToChannel(audio, 0);
      const src = ctx.createBufferSource(); src.buffer = buf; src.connect(ctx.destination); src.start();
      return { pause() { try { src.stop(); } catch {} } };
    },
  };
}
