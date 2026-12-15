/**
 * The rule for a valid signal URL, in a file of its own so that `web/vite.config.ts` (a signal-URL build is one with a valid URL) can import it without the gate's types.
 *
 * Origin: moved from `gate.ts` on 2026-12-16 (UI spec, "Terms": a build with a valid `VITE_ML_SIGNAL_URL` is a signal-URL build); the rule is the gate's, unchanged.
 */

/** A valid signal URL parses, holds no user name and no password, and is `wss:`, or `ws:` on `localhost` or `127.0.0.1`. */
export function isValidSignalUrl(v: unknown): v is string {
  if (typeof v !== 'string' || v === '') return false;
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    return false;
  }
  if (u.username !== '' || u.password !== '') return false;
  if (u.protocol === 'wss:') return true;
  return u.protocol === 'ws:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1');
}
