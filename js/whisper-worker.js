// On-device speech recognition with Whisper (transformers.js + ONNX Runtime WASM).
// Model files are downloaded once from Hugging Face and cached by the browser.
import { pipeline, env } from '../vendor/transformers.js';

env.allowLocalModels = false;
env.useBrowserCache = true;
env.backends.onnx.wasm.wasmPaths = {
  mjs: new URL('../vendor/ort-wasm-simd-threaded.mjs', import.meta.url).href,
  wasm: new URL('../vendor/ort-wasm-simd-threaded.wasm', import.meta.url).href,
};

const pipes = new Map();

const DEFAULT_DTYPE = { encoder_model: 'q8', decoder_model_merged: 'q8' }; // 77 MB; as fast as fp32 when multi-threaded

// "Safe" sessions skip ONNX Runtime's extended graph fusions. On some phone browsers the
// fused MatMulIntegerToFloat node it creates from the 8-bit models has no usable kernel
// ("Failed to find args for kernel type string 'T3' ... MatMulIntegerToFloat").
// Measured on 40 Tetun test clips: same accuracy (0.468 vs 0.471 WER) and speed, so it is the default.
let safeSessions = true;
const FUSION_ERROR = /MatMulIntegerToFloat|kernel type str|KernelDefTypes|Can.t create a session/i;

function makePipe(model, dtype, device, safe) {
  return pipeline('automatic-speech-recognition', model, {
    dtype,
    device,
    ...(safe ? { session_options: { graphOptimizationLevel: 'basic' } } : {}),
    progress_callback: (e) => {
      if (e.status === 'progress' || e.status === 'done' || e.status === 'initiate') {
        self.postMessage({ type: 'progress', model, file: e.file, loaded: e.loaded, total: e.total, status: e.status });
      }
    },
  });
}

async function getPipe(model, dtype = DEFAULT_DTYPE, device = 'wasm') {
  const key = model + JSON.stringify(dtype) + device;
  if (pipes.has(key)) return pipes.get(key);
  const p = (async () => {
    try { return await makePipe(model, dtype, device, safeSessions); }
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
  const id = (t) => { const v = tok.convert_tokens_to_ids([t])[0]; if (v == null || v === tok.unk_token_id) throw new Error('no token ' + t); return v; };
  const promptIds = tok.encode(' ' + prompt.trim(), { add_special_tokens: false }).slice(-180);
  const init = [id('<|startofprev|>'), ...promptIds, id('<|startoftranscript|>'), id(`<|${LANG_CODES[language] || language}|>`), id('<|transcribe|>'), id('<|notimestamps|>')];
  const inputs = await asr.processor(audio);
  const out = await asr.model.generate({ ...inputs, decoder_input_ids: [init], max_new_tokens: 120 });
  const seq = Array.from(out.tolist ? out.tolist()[0] : out[0]).map(Number).slice(init.length);
  return tok.decode(seq, { skip_special_tokens: true });
}

self.postMessage({ type: 'info', threads: env.backends.onnx.wasm.numThreads, isolated: self.crossOriginIsolated });
self.onmessage = async ({ data }) => {
  const { type, id, model, audio, language, dtype, device } = data;
  if (data.safe) safeSessions = true; // remembered from an earlier failure on this phone
  try {
    if (type === 'load') {
      await getPipe(model, dtype, device);
      self.postMessage({ type: 'ready', id, model });
    } else if (type === 'transcribe') {
      const asr = await getPipe(model, dtype, device);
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
