import { makeSignalDO, makeWorker } from "./do.js";
import wasmModule from "../gen/signal-java.wasm";
import "../gen/runtime-noeval.js";   // defines globalThis.TeaVM
let core;
async function load() {
  if (!core) {
    const r = await globalThis.TeaVM.wasmGC.load(null, { module: wasmModule, nodejs: false, noAutoImports: true });
    core = r.exports;
  }
  return core;
}
export const SignalDO = makeSignalDO(load);
export default makeWorker();
