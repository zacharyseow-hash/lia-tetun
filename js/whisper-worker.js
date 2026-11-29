// On-device speech recognition with Whisper (transformers.js + ONNX Runtime WASM).
// Model files are downloaded once from Hugging Face and cached by the browser.
//
// Two engines:
//  - current: transformers.js 4.3.2 + ONNX Runtime 1.31 (vendor/)
//  - compat:  transformers.js 3.8.1 + ONNX Runtime 1.22 (vendor/compat/), for iPhones on iOS
//    before 17.5. A Safari JIT bug there (WebKit 271866) breaks ONNX Runtime 1.24 and later:
//    "Could not find OrtValue with name ..." (microsoft/onnxruntime#33426).
// Messages can arrive while the engine library is still loading: hold them until it is ready.
const queued = [];
self.onmessage = (e) => queued.push(e);
const COMPAT = new URL(self.location.href).searchParams.get('engine') === 'compat';
const { pipeline, env } = await import(COMPAT ? '../vendor/compat/transformers.min.js' : '../vendor/transformers.js');

env.allowLocalModels = false;
env.useBrowserCache = true;
// ENGINE_V tags the engine files. transformers.js keeps its own permanent copy of them (on Safari
// it even caches the startup script), so a new tag guarantees an updated engine is actually used.
const ENGINE_V = COMPAT ? 'c1' : '4';
const ENGINE_FILE = COMPAT ? '../vendor/compat/ort-wasm-simd-threaded.jsep' : '../vendor/ort-wasm-simd-threaded';
env.backends.onnx.wasm.wasmPaths = {
  mjs: new URL(ENGINE_FILE + '.mjs?v=' + ENGINE_V, import.meta.url).href,
  wasm: new URL(ENGINE_FILE + '.wasm?v=' + ENGINE_V, import.meta.url).href,
};
// The compat engine's library doesn't pre-load the engine binary; without it, engine start-up
// hangs in Chrome. Hand it over the same way transformers.js 4 does.
if (COMPAT) {
  try { env.backends.onnx.wasm.wasmBinary = await (await fetch(env.backends.onnx.wasm.wasmPaths.wasm)).arrayBuffer(); } catch {}
}
// Delete engine copies from older versions (e.g. the original one that reserved 4 GB of memory,
// which phones refuse). Turning the cache off instead makes Chrome hang during engine start-up.
const purgeStaleEngine = (async () => {
  try {
    const c = await caches.open('transformers-cache');
    const keep = new Set([env.backends.onnx.wasm.wasmPaths.mjs, env.backends.onnx.wasm.wasmPaths.wasm]);
    for (const req of await c.keys()) {
      const engineFile = /\/vendor\/(compat\/)?ort-wasm/.test(req.url);
      const sameEngine = /\/compat\//.test(req.url) === COMPAT;
      if (engineFile && sameEngine && !keep.has(req.url)) await c.delete(req);
    }
  } catch {}
})();

const pipes = new Map();

const DEFAULT_DTYPE = { encoder_model: 'q8', decoder_model_merged: 'q8' }; // 77 MB; as fast as fp32 when multi-threaded

// "Safe" sessions skip ONNX Runtime's extended graph fusions. On some phone browsers the
// fused MatMulIntegerToFloat node it creates from the 8-bit models has no usable kernel
// ("Failed to find args for kernel type string 'T3' ... MatMulIntegerToFloat").
// Measured on 40 Tetun test clips: same accuracy (0.468 vs 0.471 WER) and speed, so it is the default.
let safeSessions = true;
// Engine settings chosen by the app (see ENGINE_CONFIGS in speech.js). Applied once, before the engine starts.
let defaultLevel = null, cfgApplied = false;
const FUSION_ERROR = /MatMulIntegerToFloat|kernel type str|KernelDefTypes|Can.t create a session/i;

function makePipe(model, dtype, device, safe) {
  const level = typeof safe === 'string' ? safe : safe ? 'basic' : null;
  return pipeline('automatic-speech-recognition', model, {
    dtype,
    device,
    ...(level ? { session_options: { graphOptimizationLevel: level } } : {}),
    progress_callback: (e) => {
      if (e.status === 'progress' || e.status === 'done' || e.status === 'initiate') {
        self.postMessage({ type: 'progress', model, file: e.file, loaded: e.loaded, total: e.total, status: e.status });
      }
    },
  });
}

let singleModel = false; // phones: keep only one speech model in memory at a time

async function getPipe(model, dtype = DEFAULT_DTYPE, device = 'wasm', level = null) {
  await purgeStaleEngine;
  const key = model + JSON.stringify(dtype) + device + (level || '');
  if (pipes.has(key)) return pipes.get(key);
  if (singleModel) {
    for (const [k, other] of pipes) { pipes.delete(k); try { await (await other).dispose(); } catch {} }
  }
  const p = (async () => {
    try { return await makePipe(model, dtype, device, level || defaultLevel || safeSessions); }
    catch (err) {
      if (safeSessions || !FUSION_ERROR.test(String(err && err.message || err))) throw err;
      safeSessions = true;
      self.postMessage({ type: 'safe-mode' });
      return makePipe(model, dtype, device, true); // files are cached, so this is quick
    }
  })();
  pipes.set(key, p);
  try { return await p; } catch (err) { pipes.delete(key); throw err; }
}

// Whisper "previous text" prompting: priming the decoder with Tetun sentences biases it
// toward Tetun words and spelling (Whisper was never trained on Tetun).
const LANG_CODES = { indonesian: 'id', portuguese: 'pt', malay: 'ms', english: 'en' };
async function promptedTranscribe(asr, audio, language, prompt) {
  const tok = asr.tokenizer;
  const id = (t) => {
    let v = typeof tok.convert_tokens_to_ids === 'function' ? tok.convert_tokens_to_ids([t])[0] : null;
    if (v == null && tok.model && tok.model.tokens_to_ids) v = tok.model.tokens_to_ids.get(t); // transformers.js 3
    if (v == null || v === tok.unk_token_id) throw new Error('no token ' + t);
    return v;
  };
  const promptIds = tok.encode(' ' + prompt.trim(), { add_special_tokens: false }).slice(-180);
  const init = [id('<|startofprev|>'), ...promptIds, id('<|startoftranscript|>'), id(`<|${LANG_CODES[language] || language}|>`), id('<|transcribe|>'), id('<|notimestamps|>')];
  const inputs = await asr.processor(audio);
  const out = await asr.model.generate({ ...inputs, decoder_input_ids: [init], max_new_tokens: 120 });
  const seq = Array.from(out.tolist ? out.tolist()[0] : out[0]).map(Number).slice(init.length);
  return tok.decode(seq, { skip_special_tokens: true });
}

self.postMessage({ type: 'info', engine: COMPAT ? 'compat' : 'current', threads: env.backends.onnx.wasm.numThreads, isolated: self.crossOriginIsolated });
const handle = async ({ data }) => {
  const { type, id, model, audio, language, dtype, device } = data;
  if (data.safe) safeSessions = true; // remembered from an earlier failure on this phone
  // Memory cap (in 64 KB pages) for the speech engine; must be set before the engine starts.
  if (data.maxPages && !self.__liaWasmMaxPages) self.__liaWasmMaxPages = data.maxPages;
  if (data.single) singleModel = true;
  if (data.cfg && !cfgApplied) {
    cfgApplied = true;
    if (data.cfg.threads) env.backends.onnx.wasm.numThreads = data.cfg.threads;
    if (data.cfg.initPages) self.__liaWasmInitPages = data.cfg.initPages; // reserve memory up front: no growth
    if (data.cfg.level) defaultLevel = data.cfg.level;
  }
  if (type === 'load' && data.cfg && data.cfg.testFail) { self.postMessage({ type: 'error', id, model, message: "Can't create a session. allocation_planner.cc:237 Could not find OrtValue with name 'x' (simulated failure for testing)" }); return; }
  try {
    if (type === 'load') {
      await getPipe(model, dtype, device, data.level);
      self.postMessage({ type: 'ready', id, model });
    } else if (type === 'transcribe') {
      const asr = await getPipe(model, dtype, device, data.level);
      const t0 = performance.now();
      let text = null, note = null;
      if (data.prompt && language && audio.length <= 16000 * 29) {
        try { text = await promptedTranscribe(asr, audio, language, data.prompt); } catch (e) { text = null; note = 'prompt failed: ' + (e && e.message || e); }
      }
      if (text == null) {
        const opts = audio.length > 16000 * 29 ? { chunk_length_s: 30, stride_length_s: 5 } : {};
        if (language) { opts.language = language; opts.task = 'transcribe'; }
        const out = await asr(audio, opts);
        text = out.text || '';
      }
      self.postMessage({ type: 'result', id, text: text.trim(), note, ms: Math.round(performance.now() - t0) });
    }
  } catch (err) {
    self.postMessage({ type: 'error', id, model, message: String(err && err.message || err) });
  }
};
self.onmessage = handle;
for (const e of queued.splice(0)) handle(e);
