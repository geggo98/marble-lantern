/**
 * The invite link, the share text, the paste field and the join page's handover (P2 spec, "Invites").
 *
 * Origin: ADR 0006, D9, "Invite link", "The invite page", "Share text"; the P2 spec, section "Invites".
 * Rationale: the fragment never reaches a server; the join page copies it into one property and removes it from the address bar before any
 * other script runs, and this module takes it out of that property once. A parsed invite lives in memory only.
 * Limits: whether a browser's synced history keeps the original URL was not checked (ADR 0006, residual risk 6).
 */
import { encodeInvite, inviteLink, parseInvite, type ParsedInvite } from '../crypto/index.ts';

/** The property on `globalThis` through which the inline script of `web/join/index.html` hands the fragment to the entry module. */
export const JOIN_HANDOFF = '__mlJoinFragment';

/** `location.origin + import.meta.env.BASE_URL`; ends with `/`. */
export function appUrl(env: { origin: string; base: string } = { origin: globalThis.location?.origin ?? '', base: import.meta.env.BASE_URL }): string {
  return env.origin + env.base;
}

/** The link of an open invite, built from the stored state's fingerprint and secret; throws RangeError above 300 bytes. */
export function buildInviteLink(url: string, fpA: Uint8Array, inviteSecret: Uint8Array): string {
  return inviteLink(url, encodeInvite(fpA, inviteSecret));
}

/** Replaces `{host}` in the template that P6 takes from i18n; throws RangeError if the template has no placeholder. */
export function shareText(template: string, host: string): string {
  if (!template.includes('{host}')) throw new RangeError('the share text needs the placeholder {host}');
  return template.replaceAll('{host}', host);
}

/** Reads only the part that starts at the first `#i=` and ends before the next whitespace. Never throws for user input. */
export function parsePastedInvite(text: string): ParsedInvite | 'invalid' {
  try {
    const at = text.indexOf('#i=');
    if (at < 0) return 'invalid';
    const value = text.slice(at + 3).split(/\s/, 1)[0] ?? '';
    return parseInvite(value);
  } catch {
    return 'invalid';
  }
}

export type JoinInvite = { kind: 'invite'; invite: ParsedInvite } | { kind: 'invalid' } | { kind: 'none' };

/** Takes the fragment that the join page's inline script left behind. A second call returns `none`. */
export function takeJoinInvite(holder: Record<string, unknown> = globalThis as unknown as Record<string, unknown>): JoinInvite {
  const fragment = holder[JOIN_HANDOFF];
  delete holder[JOIN_HANDOFF];
  if (typeof fragment !== 'string' || fragment === '' || fragment === '#') return { kind: 'none' };
  if (!fragment.startsWith('#i=')) return { kind: 'invalid' };
  try {
    return { kind: 'invite', invite: parseInvite(fragment.slice(3)) };
  } catch {
    return { kind: 'invalid' };
  }
}
