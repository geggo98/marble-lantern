// Ports of the browser suite of the online mode (playwright.online.config.ts). Override with E2E_SIGNAL_PORT and E2E_HARNESS_PORT when another
// checkout holds them. The origin of the harness page is the only origin that the local signalling service accepts.
export const SIGNAL_PORT = Number(process.env.E2E_SIGNAL_PORT ?? 8793);
export const HARNESS_PORT = Number(process.env.E2E_HARNESS_PORT ?? 5183);
export const HARNESS_ORIGIN = `http://127.0.0.1:${HARNESS_PORT}`;
// The forwarder of online-ip-proxy.ts: the same service, reached under another IP pseudonym (used by the page of B).
export const PROXY_PORT = Number(process.env.E2E_PROXY_PORT ?? 8794);
export const PROXY_URL = `ws://127.0.0.1:${PROXY_PORT}/v2/ws`;
export const SIGNAL_URL = `ws://127.0.0.1:${SIGNAL_PORT}/v2/ws`;
