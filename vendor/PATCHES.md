# Changes to vendored files

## ort-wasm-simd-threaded.mjs (onnxruntime-web 1.31.0-dev.20260914-8d85527a0)
`new WebAssembly.Memory({initial:256, maximum:65536, shared:true})` changed to `maximum:16384`.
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
