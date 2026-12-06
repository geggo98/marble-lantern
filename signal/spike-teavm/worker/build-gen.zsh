#!/bin/zsh
# usage: build-gen.zsh   (TeaVM build in ../java, copy to gen/, derive the eval-free runtime)
set -eu
cd ${0:A:h}
../../../gradlew --no-build-cache -p ../java generateJavaScript generateWasmGC copyWasmGCRuntime >&2
mkdir -p gen
cp ../java/build/generated/teavm/js/signal-java.js ../java/build/generated/teavm/wasm-gc/signal-java.wasm ../java/build/generated/teavm/wasm-gc/signal-java.wasm-runtime.js gen/
node make-noeval-runtime.mjs
