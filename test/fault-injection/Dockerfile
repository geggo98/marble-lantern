# syntax=docker/dockerfile:1
# Images of the fault-injection stack (see README.md). Build context: the repository root (compose.yaml sets it).
# Every base image is pinned by digest; the digests and tags were checked on 2026-12-15 with `docker buildx imagetools inspect`.
# npm runs with `npm ci --ignore-scripts`: lock file versions only, no install scripts (docs/supply-chain.md).
ARG NODE_IMAGE=node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8
ARG PLAYWRIGHT_IMAGE=mcr.microsoft.com/playwright:v1.64.1-noble@sha256:2f05f8a734509a7b3f26a912639488ee08f58a7b292d14d62271bcff9038768f

# ---- signal: the real Worker of signal/, run by `wrangler dev --local` (workerd) ----
FROM ${NODE_IMAGE} AS signal
ENV HOME=/home/node WRANGLER_SEND_METRICS=false CI=1 NO_COLOR=1 SSL_CERT_FILE=/home/node/ca-bundle.pem
# workerd refuses to start without a system CA bundle, and the slim image has none: write the roots that Node itself ships (no download)
RUN node -e "process.stdout.write(require('node:tls').rootCertificates.join('\\n'))" > /home/node/ca-bundle.pem && test -s /home/node/ca-bundle.pem && chown node:node /home/node/ca-bundle.pem
RUN mkdir -p /repo/signal && chown node:node /repo/signal
USER node
WORKDIR /repo/signal
COPY --chown=node:node signal/package.json signal/package-lock.json signal/.npmrc ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY --chown=node:node signal/ ./
COPY --chown=node:node test/fault-injection/signal-entry.sh /usr/local/bin/signal-entry.sh
EXPOSE 8787
ENTRYPOINT ["/bin/sh", "/usr/local/bin/signal-entry.sh"]

# ---- web-build: the production build of the app and the build of the harness page ----
FROM ${NODE_IMAGE} AS web-build
ARG VITE_ML_SIGNAL_URL
WORKDIR /repo/web
COPY web/package.json web/package-lock.json web/.npmrc ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY web/ ./
COPY signal/src /repo/signal/src
# the Vite plugin `marble-lantern-privacy-values` (web/tooling/privacy-values.ts) reads the privacy page of the online mode from the repository's docs/ (../../docs from web/tooling)
COPY docs/online-privacy-page.md /repo/docs/online-privacy-page.md
COPY test/fault-injection/harness /repo/test/fault-injection/harness
# the production build, exactly as `npm run build` with a signal URL: the CSP of the page names that service
# (the PWA plugin of web/ scans `dist/`, so the output directory stays the default and is copied afterwards)
RUN test -n "$VITE_ML_SIGNAL_URL" && VITE_ML_SIGNAL_URL="$VITE_ML_SIGNAL_URL" node_modules/.bin/vite build && mkdir -p /out && cp -r dist /out/app
RUN node_modules/.bin/vite build --config /repo/test/fault-injection/harness/vite.config.mjs --outDir /out/fi

# ---- web: a static server for both builds ----
FROM ${NODE_IMAGE} AS web
COPY --from=web-build /out /srv
COPY test/fault-injection/web-serve.mjs /opt/web-serve.mjs
USER node
EXPOSE 8080
CMD ["node", "/opt/web-serve.mjs"]

# ---- fi-deps: the npm packages of the controller and of the Playwright servers ----
FROM ${NODE_IMAGE} AS fi-deps
WORKDIR /opt/fi
COPY test/fault-injection/controller/package.json test/fault-injection/controller/package-lock.json test/fault-injection/controller/.npmrc ./
RUN npm ci --ignore-scripts --no-audit --no-fund

# ---- playwright-node: players (Playwright server and forwarder) and controller ----
FROM ${PLAYWRIGHT_IMAGE} AS playwright-node
COPY --from=fi-deps /opt/fi/node_modules /opt/fi/node_modules
COPY test/fault-injection/player-main.mjs /opt/fi/player-main.mjs
WORKDIR /opt/fi/controller
