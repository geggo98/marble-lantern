/**
 * The build-time rule for `ML_ONLINE_APP_URL`: the address of the online version, which the offline (GitHub Pages) build links to. The build reads the variable in `vite.config.ts`
 * and `scripts/web/build.zsh` (`online-app-url-check.ts`); a value that breaks a rule fails the build loudly, an unset or empty value means "no online version yet" and the build shows no link.
 *
 * Origin: the owner's wish of 2026-12-19 ("the Pages version must not just disable the online mode, it must point to the online version with a link"); the rules are the task's:
 * https only, origin root with an optional path, no credentials, no query, lower-case host, at most 200 characters.
 * Rationale: the value ends up in an `href` that every visitor of the offline site can click, so it must be a plain, unambiguous address. A fragment is refused as well (no use for it, and `#` is the
 * app's router), and so are characters that a URL parser silently repairs (spaces, a backslash, dot segments, percent-encoding, non-ASCII): the check judges the string the operator typed, not its repaired form.
 * Limits: the rule checks the form, not whether the address answers or serves the online app; the host is not checked against any list. An internationalised host must be given in its `xn--` form.
 */
export const ONLINE_APP_URL_MAX_LENGTH = 200;

/** Every rule that `raw` breaks, one line each; an empty list for a valid value, and for an unset or empty one (no online version yet). */
export function onlineAppUrlProblems(raw: string | undefined): string[] {
  if (raw === undefined || raw === '') return [];
  const problems: string[] = [];
  if (raw.length > ONLINE_APP_URL_MAX_LENGTH) problems.push(`it has ${raw.length} characters; at most ${ONLINE_APP_URL_MAX_LENGTH} are allowed`);
  if (!/^[\x21-\x7e]+$/.test(raw) || raw.includes('\\')) problems.push('characters: only printable ASCII without spaces and without a backslash is allowed');
  // matches:  https://user:pw@play.example.test:8443/marble/?a=1#top  ->  scheme "https", auth "user:pw@play.example.test:8443", rest "/marble/?a=1#top"
  const m = /^(?<scheme>[A-Za-z][A-Za-z0-9+.-]*):\/\/(?<auth>[^/?#]*)(?<rest>.*)$/s.exec(raw);
  if (!m) return [...problems, 'it must be an https URL with a host, such as https://play.example.test/'];
  const { scheme = '', auth = '', rest = '' } = m.groups ?? {};
  if (scheme !== 'https') problems.push(`only https is allowed, not ${JSON.stringify(scheme)}`);
  if (auth.includes('@')) problems.push('credentials (user name or password) are not allowed');
  const host = auth.slice(auth.lastIndexOf('@') + 1);
  if (host === '') problems.push('host: the URL has no host');
  if (host !== host.toLowerCase()) problems.push('the host must be lower-case');
  if (rest.includes('?')) problems.push('a query is not allowed');
  if (rest.includes('#')) problems.push('a fragment is not allowed');
  const path = rest.split(/[?#]/, 1)[0] ?? '';
  const segments = path.split('/').slice(1); // "" for no path, ["", ...] otherwise; the first element is the one before the leading slash
  const badSegment = path.includes('%') || segments.some((s, i) => s === '.' || s === '..' || (s === '' && i < segments.length - 1));
  if (badSegment) problems.push('path: no dot segments, empty segments or percent-encoding');
  try {
    new URL(raw);
  } catch {
    problems.push('it is not a valid URL');
  }
  return problems;
}

/**
 * The value for the build: '' when unset or empty, the normalised address (a bare origin gets its trailing slash) when valid. An invalid value throws; the message names the variable and every rule broken.
 */
export function resolveOnlineAppUrl(raw: string | undefined): string {
  const problems = onlineAppUrlProblems(raw);
  if (problems.length > 0) {
    throw new Error(`ML_ONLINE_APP_URL ${JSON.stringify(raw)} is invalid:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  }
  return raw === undefined || raw === '' ? '' : new URL(raw).href;
}
