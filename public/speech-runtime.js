export function configureWasm(wasm) {
  wasm.wasmPaths = new URL('/speech/', self.location.href).href;
  const cores = navigator.hardwareConcurrency || 2;
  wasm.numThreads = self.crossOriginIsolated && typeof SharedArrayBuffer !== 'undefined'
    ? Math.min(4, Math.ceil(cores / 2))
    : 1;
}
