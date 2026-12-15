#!/bin/sh
# Starts the real signalling Worker (signal/) on 0.0.0.0:8787 with the relay mode `ws` and the page origin of the harness as the only allowed origin.
# The committed wrangler.jsonc refuses every upgrade (empty ALLOWED_ORIGINS), so the origin goes in as --var, as web/src/online/transport/testing/local-service.ts
# does it. RL_PEPPER is a random value for this run only; nothing is written to a file. STUN_URLS is empty: no container contacts a server outside the stack.
set -eu
: "${ALLOWED_ORIGIN:?ALLOWED_ORIGIN is not set}"
pepper=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')
exec node_modules/.bin/wrangler dev --local --ip 0.0.0.0 --port 8787 --persist-to /tmp/signal-state \
  --var "ALLOWED_ORIGINS:${ALLOWED_ORIGIN}" --var "RL_PEPPER:${pepper}" --var "STUN_URLS:" --var "RELAY_MODE:ws"
