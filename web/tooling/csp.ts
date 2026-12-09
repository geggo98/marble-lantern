import { createHash } from 'node:crypto';

// The Content Security Policy of the app page, generated at build time.
//
// Why a meta element: GitHub Pages cannot set response headers. A policy in a <meta http-equiv="Content-Security-Policy"> works for everything
// the page loads or runs after the element, so the element comes straight after the charset element, before every script (CSP3,
// https://www.w3.org/TR/CSP3/#meta-element).
//
// What a meta element cannot do, and a header could (CSP3, same section):
//  - `frame-ancestors`, `report-uri`, `report-to` and `sandbox` are ignored in a meta element. So the page cannot forbid being framed and gets no
//    violation reports. A frame-busting script (`if (top !== self) ...`) would need one more inline hash, runs after the framing page has
//    already shown the app, and a framing page can neutralise it with the `sandbox` attribute of the iframe. The app keeps little worth stealing
//    from a click (owner's proportionality note of 2026-12-08: the user can reset the online identity), so no frame-busting is added.
//  - The policy reaches the document, not the code inside a dedicated worker. A worker loaded from a URL takes the policy of its own response (CSP3,
//    "Initialize a global object's CSP list": only local-scheme URLs inherit), and GitHub Pages sends none. `worker-src` decides whether a worker
//    may start; inside the engine workers eval and connections are not restricted (measured in Chromium, e2e/csp.spec.ts, "limit"). So
//    'wasm-unsafe-eval' matters only for WebAssembly that the page itself compiles, and `connect-src` does not confine the workers.
//  - The service worker's own fetches follow the policy of the service worker's script response, which has none here. WebRTC connections are, to the
//    best of our knowledge, not governed by `connect-src` (a known gap of CSP; not verified here). The peer-to-peer traffic is bounded by the
//    transport code, not by this policy.
//
// Every directive is spelled out in the order that a reader meets them; `default-src 'none'` denies what no directive names.

/** The kinds of script that run: no type, a module, or a JavaScript type. Data blocks (JSON, import maps) never run and need no hash. */
const RUNNABLE = /^(?:module|text\/javascript|application\/javascript)$/i;
/** A CSP hash source for SHA-256: 32 bytes in base64 are 44 characters, the last one padding. */
const HASH_SOURCE = /^'sha256-[A-Za-z0-9+/]{43}='$/;
/** The origin of a service that the page may connect to: scheme, host (name, IPv4 or bracketed IPv6) and an optional port. */
const ORIGIN = /^(?:wss?|https?):\/\/(?:[a-z0-9-]+(?:\.[a-z0-9-]+)*|\[[0-9a-f:]+\])(?::\d{1,5})?$/i;

export interface PolicyOptions {
  /** VITE_ML_SIGNAL_URL; the empty string is the offline build, which may connect to no service. */
  signalUrl: string;
  /** CSP hash sources ('sha256-...') of the inline scripts of the page. */
  scriptHashes?: readonly string[];
}

/** The origin of the signalling service, or an error: a value that is no origin must never reach the policy text. */
function serviceOrigin(signalUrl: string): string {
  let origin: string;
  try {
    origin = new URL(signalUrl).origin;
  } catch {
    throw new Error(`CSP: the signal URL is not a URL: ${JSON.stringify(signalUrl)}`);
  }
  if (!ORIGIN.test(origin)) throw new Error(`CSP: the signal URL has no usable origin (ws, wss, http or https): ${JSON.stringify(signalUrl)}`);
  return origin;
}

/** The policy text for the app page. */
export function buildPolicy({ signalUrl, scriptHashes = [] }: PolicyOptions): string {
  for (const h of scriptHashes) if (!HASH_SOURCE.test(h)) throw new Error(`CSP: not a sha256 hash source: ${JSON.stringify(h)}`);
  const connect = signalUrl === '' ? ["'self'"] : ["'self'", serviceOrigin(signalUrl)];
  const directives: [string, string[]][] = [
    ['default-src', ["'none'"]],
    // 'wasm-unsafe-eval': the engines are WebAssembly modules (compile and instantiate); it allows no eval and no Function (CSP3, "wasm-unsafe-eval").
    ['script-src', ["'self'", "'wasm-unsafe-eval'", ...scriptHashes]],
    ['worker-src', ["'self'"]], // the engine workers and the service worker
    ['style-src', ["'self'"]], // the bundled stylesheet; React sets styles through the CSSOM, which a policy does not block
    ['img-src', ["'self'"]],
    ['manifest-src', ["'self'"]],
    ['connect-src', connect],
    ['object-src', ["'none'"]],
    ['base-uri', ["'none'"]],
    ['form-action', ["'self'"]],
  ];
  return directives.map(([name, sources]) => `${name} ${sources.join(' ')}`).join('; ');
}

/** The hash sources of the inline scripts of an HTML page, in page order. Scripts with a src attribute and data blocks have none. */
export function inlineScriptHashes(html: string): string[] {
  const withoutComments = html.replace(/<!--[\s\S]*?-->/g, '');
  const out: string[] = [];
  for (const m of withoutComments.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    const attrs = m[1]!;
    if (/\bsrc\s*=/i.test(attrs)) continue;
    const type = /\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
    const value = type ? (type[1] ?? type[2] ?? type[3]!) : '';
    if (value !== '' && !RUNNABLE.test(value)) continue;
    out.push(`'sha256-${createHash('sha256').update(m[2]!).digest('base64')}'`);
  }
  return out;
}

/** The page with the policy as a meta element straight after the charset element. */
export function insertPolicyMeta(html: string, policy: string): string {
  const charset = /<meta charset="utf-8"\s*\/?>/i.exec(html);
  if (!charset) throw new Error('CSP: the page has no charset element to put the policy after');
  if (/http-equiv="Content-Security-Policy"/i.test(html)) throw new Error('CSP: the page already has a policy');
  const meta = `<meta http-equiv="Content-Security-Policy" content="${policy.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}" />`;
  const end = charset.index + charset[0].length;
  return `${html.slice(0, end)}\n    ${meta}${html.slice(end)}`;
}
