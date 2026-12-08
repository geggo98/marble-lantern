#!/bin/zsh
# Bundles the pure modules of signal/src for the fuzzer (Node, outside workerd).
set -eu
here=${0:A:h}
cd $here/..
rm -rf fuzz/.build
node_modules/.bin/esbuild src/protocol.ts src/ip.ts src/limits.ts src/turn.ts \
  --bundle --format=cjs --platform=node --target=node22 --sourcemap --outdir=fuzz/.build --log-level=warning
