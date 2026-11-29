// Offline readiness: checks that everything Lia needs without internet is really stored on
// this phone (not just remembered as "downloaded"), and a self-test that runs speech
// recognition, translation and the text reader on built-in samples.
import { MODELS, engineName, transcribeRaw, correctTetun, loadModel, IS_IOS, hasSpeech } from './speech.js';
import { translate } from './translate.js';
import * as tts from './tts.js';
import { VOICES } from './piper.js';

const APP_FILES = [
  'index.html', 'styles.css', 'js/app.js', 'js/dict.js', 'js/translate.js', 'js/speech.js', 'js/whisper-worker.js',
  'js/listen.js', 'js/summary.js', 'js/voices.js', 'js/readiness.js', 'js/guide.js',
  'data/tet.json', 'data/eng.json', 'data/examples.json', 'data/phrasebook.json', 'data/tetun-lm.json',
];
const ENGINE_FILES = { current: ['vendor/transformers.js', 'vendor/ort-wasm-simd-threaded.mjs', 'vendor/ort-wasm-simd-threaded.wasm'],
  compat: ['vendor/compat/transformers.min.js', 'vendor/compat/ort-wasm-simd-threaded.jsep.mjs', 'vendor/compat/ort-wasm-simd-threaded.jsep.wasm'] };
const OCR_FILES = ['vendor/tesseract/tesseract.min.js', 'vendor/tesseract/worker.min.js', 'vendor/tesseract/tesseract-core-simd-lstm.wasm.js', 'vendor/tesseract/lang/por.traineddata.gz', 'vendor/tesseract/lang/eng.traineddata.gz'];
const MODEL_FILES = ['config.json', 'generation_config.json', 'preprocessor_config.json', 'tokenizer.json', 'tokenizer_config.json', 'onnx/encoder_model_quantized.onnx', 'onnx/decoder_model_merged_quantized.onnx'];

const abs = (p) => new URL('../' + p, import.meta.url).href;
async function inAppCache(paths) {
  const keys = new Set();
  for (const name of await caches.keys()) if (name.startsWith('lia-v')) for (const r of await (await caches.open(name)).keys()) keys.add(r.url.split('?')[0]);
  return paths.filter(p => !keys.has(abs(p)));
}
async function modelMissing(id) {
  let urls = [];
  try { urls = (await (await caches.open('transformers-cache')).keys()).map(r => r.url); } catch {}
  return MODEL_FILES.filter(f => !urls.some(u => u.includes(`${id}/resolve/main/${f}`)));
}

export function isInstalled() {
  return window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
}

/** Quick checks (no heavy work). Returns [{id, ok, warn, title, detail, fix}] */
export async function checkReadiness() {
  const out = [];
  const add = (o) => out.push(o);
  // 1. installed
  const installed = isInstalled();
  add({ id: 'install', ok: installed, title: installed ? 'Installed on the Home Screen' : 'Not installed on the Home Screen',
    detail: installed ? '' : (IS_IOS ? 'In Safari tap Share → Add to Home Screen, then always open Lia from that icon. Otherwise iPhone may delete Lia\'s offline files after 7 days without use.' : 'Use the browser menu → Install app, then open Lia from that icon.') });
  // 2. persistent storage
  let persisted = false;
  try { persisted = navigator.storage && navigator.storage.persisted ? await navigator.storage.persisted() : false; if (!persisted && navigator.storage && navigator.storage.persist) persisted = await navigator.storage.persist(); } catch {}
  add({ id: 'persist', ok: persisted || installed, warn: !persisted && installed, title: persisted ? 'Storage protected from automatic clean-up' : 'Storage not marked as protected',
    detail: persisted ? '' : installed ? 'Installed apps are normally kept; open Lia every few days to be safe.' : 'Install Lia on the Home Screen (above).' });
  // 3. app files
  const app = await inAppCache([...APP_FILES, ...OCR_FILES]);
  add({ id: 'app', ok: app.length === 0, title: app.length ? `${app.length} app files not stored offline` : 'App, dictionary, phrasebook and camera reader stored offline',
    detail: app.length ? 'Reload Lia while online to store them.' : '', fix: app.length ? 'reload' : null });
  // 4. speech engine
  const kind = /compatible/.test(engineName()) ? 'compat' : 'current';
  const eng = await inAppCache(ENGINE_FILES[kind]);
  add({ id: 'engine', ok: eng.length === 0, title: eng.length ? 'Speech engine not fully stored' : `Speech engine stored (${engineName()})`,
    detail: eng.length ? 'Tap Download on the speech packs below while online.' : '' });
  // 5. speech packs
  for (const lang of ['en', 'tet']) {
    const miss = await modelMissing(MODELS[lang].id);
    add({ id: 'model-' + lang, ok: miss.length === 0, title: `${MODELS[lang].label}${MODELS[lang].isSmall ? ' (small model)' : ''}: ${miss.length ? 'not downloaded' : 'stored offline'}`,
      detail: miss.length ? `Missing ${miss.length} of ${MODEL_FILES.length} files. Tap Download below while online.` : '', fix: miss.length ? 'pack-' + lang : null });
  }
  // 6. Tetun voice
  const v = tts.ttsSettings.tetVoice;
  if (v && v !== 'system' && VOICES[v]) {
    let has = false; try { has = !!(await (await caches.open('lia-voices')).match(VOICES[v].onnx)); } catch {}
    add({ id: 'voice', ok: has, title: has ? 'Neural Tetun voice stored offline' : 'Neural Tetun voice not downloaded', detail: has ? '' : 'Choose it again in Settings while online, or switch to Phone voice.' });
  } else {
    const name = tts.systemTetunVoiceName();
    add({ id: 'voice', ok: !!name, warn: !name, title: name ? `Read-aloud uses ${name}` : 'No Indonesian phone voice found', detail: name ? '' : 'Tetun read-aloud will use another voice. On iPhone: Settings → Accessibility → Spoken Content → Voices → Indonesian.' });
  }
  // 7. space
  try {
    const e = await navigator.storage.estimate();
    const freeMB = (e.quota - e.usage) / 1e6;
    add({ id: 'space', ok: freeMB > 500, warn: freeMB <= 500, title: `Storage: ${Math.round(e.usage / 1e6)} MB used`, detail: freeMB <= 500 ? `Only about ${Math.round(freeMB)} MB free for recordings. Free up space on the phone.` : `About ${(freeMB / 1000).toFixed(1)} GB available for recordings (about ${Math.round(freeMB / 115)} hours of audio).` });
  } catch {}
  return out;
}

async function wav(path) {
  const b = await (await fetch(abs(path))).arrayBuffer();
  const ac = new OfflineAudioContext(1, 16000 * 30, 16000);
  return (await ac.decodeAudioData(b)).getChannelData(0).slice();
}

/** Heavy self-test: runs the real engines on built-in samples. onStep(text) reports progress. */
export async function selfTest(onStep) {
  const res = [];
  const step = async (title, fn) => {
    onStep && onStep(title + '…');
    const t0 = performance.now();
    try { const detail = await fn(); res.push({ ok: true, title, detail: `${detail} (${((performance.now() - t0) / 1000).toFixed(1)} s)` }); }
    catch (e) { res.push({ ok: false, title, detail: String(e && e.message || e).slice(0, 300) }); }
  };
  await step('Translation', async () => {
    const a = translate("Ha'u hakarak hemu bee.", 'tet-en').text, b = translate('Where is the hospital?', 'en-tet').text;
    if (!/water/i.test(a) || !/ospit/i.test(b)) throw new Error(`Unexpected: "${a}" / "${b}"`);
    return `"${a}" · "${b}"`;
  });
  await step('Speech detector', async () => {
    if (hasSpeech(new Float32Array(16000 * 2))) throw new Error('Silence was treated as speech');
    return 'Silence correctly ignored';
  });
  await step('English speech (offline)', async () => {
    await loadModel('en');
    const t = await transcribeRaw('en', await wav('assets/selftest/en.wav'));
    if (!/hospital/i.test(t)) throw new Error(`Heard: "${t}"`);
    return `Heard: "${t}"`;
  });
  await step('Tetun speech (offline)', async () => {
    await loadModel('tet');
    const t = correctTetun(await transcribeRaw('tet', await wav('assets/selftest/tet.wav')));
    if (!/ospit|iha/i.test(t)) throw new Error(`Heard: "${t}"`);
    return `Heard: "${t}" (sample: "Ospitál iha ne'ebé?")`;
  });
  await step('Camera text reader', async () => {
    const { readLines } = await import('./ocr.js');
    const c = document.createElement('canvas'); c.width = 600; c.height = 110;
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, 600, 110); g.fillStyle = '#000'; g.font = 'bold 42px Arial'; g.fillText("Bee moos iha ne'e", 24, 70);
    const lines = (await readLines(c)).map(l => l.text).join(' ');
    if (!/bee/i.test(lines)) throw new Error(`Read: "${lines}"`);
    return `Read: "${lines}"`;
  });
  return res;
}
