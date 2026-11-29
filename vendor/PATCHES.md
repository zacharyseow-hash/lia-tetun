# Changes to vendored files

## ort-wasm-simd-threaded.mjs (onnxruntime-web 1.31.0-dev.20260914-8d85527a0)
`new WebAssembly.Memory({initial:256, maximum:65536, shared:true})` changed to `initial:(globalThis.__liaWasmInitPages||256), maximum:(globalThis.__liaWasmMaxPages||16384)`:
1 GB by default; the app sets 512 MB on iPhone/iPad (`app/js/speech.js`) and 384 MB for the Piper voice.
The stock build reserves 4 GB of shared WebAssembly memory up front. iPhones (and some Android
phones) refuse that reservation, which shows up as
"no available backend found. ERR: [wasm] RangeError: Out of memory".
A 1 GB maximum is far more than Whisper base (about 300–500 MB at run time) or the Piper voices need.
The wasm binary is unchanged; its memory import allows any maximum up to 4 GB.

## Speech sessions use graphOptimizationLevel 'basic' (app/js/whisper-worker.js, not a vendored file)
On some phone browsers ONNX Runtime 1.31.0-dev fuses the 8-bit Whisper models' DynamicQuantizeLinear +
MatMulInteger nodes into MatMulIntegerToFloat and then cannot create the session ("Failed to find args
for kernel type string 'T3' for node type 'MatMulIntegerToFloat'"). The model files themselves contain no
fused nodes. Skipping the extended fusions avoids it; measured accuracy and speed are unchanged.

## Versioned engine URLs (app/js/whisper-worker.js)
On Safari, transformers.js keeps its own permanent copy of `ort-wasm-simd-threaded.mjs` and `.wasm`
(`env.useWasmCache`, store `transformers-cache`), so phones kept running the unpatched 4 GB version.
The worker now loads them as `...?v=ENGINE_V` (bump it whenever these files change) and deletes copies
cached under any other URL. (Turning `useWasmCache` off fixes Safari but makes Chrome hang at engine start.)
Measured in Chrome: Whisper tiny runs within a 128 MB cap and Whisper base within 192 MB.

## Engine settings fallback (app/js/speech.js ENGINE_CONFIGS)
Some iPhones fail inside ONNX Runtime while creating the Whisper session ("allocation_planner ... Could not
find OrtValue with name ...", for tensors that do exist in the model) although desktop Safari and Chrome
load the same files. The app now tries: standard → no graph rewriting → single thread → single thread
with memory reserved up front (no growth), then the small model, in fresh workers, and remembers the
first setting that works (`lia.engineCfg`). If all fail it shows every attempt's error.

## Compatible engine for iOS before 17.5 (vendor/compat/)
transformers.js 3.8.1 with ONNX Runtime 1.22.0-dev (its own `ort-wasm-simd-threaded.jsep.mjs/.wasm`).
iOS 17.0–17.4 Safari has a JIT bug (WebKit 271866, fixed in 17.5) that breaks ONNX Runtime 1.24+ with
"Could not find OrtValue with name ..." (microsoft/onnxruntime#33426). Lia uses this engine automatically
on iOS < 17.5, or after that error on any device. Same memory patch as above in the `.jsep.mjs` file.
It runs single-threaded (it hangs multi-threaded in Chrome), and English uses Whisper tiny.en there.
Measured on a Mac: Tetun (base) ~4 s and English (tiny.en) ~1.5 s per sentence.
