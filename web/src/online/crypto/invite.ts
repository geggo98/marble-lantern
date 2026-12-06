/**
 * Invite string, link and mailbox ID (ADR 0006, "Invite link").
 *
 * Origin: `v1.` ‖ base64url(fp ‖ inviteSecret): 3 + 86 = 89 characters; link = `<app URL>join/#i=` ‖ invite, at most 300 bytes;
 * `mailboxId = KDF(inviteSecret, "", "mailbox id", "", 32)`; the server stores `SHA-256(cap)`.
 * Rationale: the strict parser leaves one way to write an invite, so a changed link cannot hide in an alternative form.
 * Limits: the parser keeps nothing; where a parsed invite lives is P2's concern (memory only).
 */
import { ascii, b64urlDecodeStrict, b64urlEncode, concat, type Bytes } from './bytes.ts';
import { fail, guardedSync } from './errors.ts';
import { kdf, sha256 } from './primitives.ts';

export interface ParsedInvite {
  fp: Bytes; // 32
  inviteSecret: Bytes; // 32
}

const INVITE_RE = /^v1\.[A-Za-z0-9_-]{86}$/;

export function encodeInvite(fp: Bytes, inviteSecret: Bytes): string {
  if (fp.length !== 32 || inviteSecret.length !== 32) throw new RangeError('fp and inviteSecret must be 32 bytes each');
  return 'v1.' + b64urlEncode(concat(fp, inviteSecret));
}

export function inviteLink(appUrl: string, invite: string): string {
  if (!appUrl.endsWith('/')) throw new RangeError('appUrl must end with /');
  const link = appUrl + 'join/#i=' + invite;
  if (ascii(link).length > 300) throw new RangeError('invite link longer than 300 bytes');
  return link;
}

/** `value` is the text after `#i=`. Exact prefix `v1.`, 86 canonical base64url characters, 64 decoded bytes. */
export function parseInvite(value: string): ParsedInvite {
  return guardedSync(() => {
    if (typeof value !== 'string' || !INVITE_RE.test(value)) fail();
    const raw = b64urlDecodeStrict(value.slice(3));
    if (raw.length !== 64) fail();
    return { fp: raw.slice(0, 32), inviteSecret: raw.slice(32) };
  });
}

const EMPTY = new Uint8Array(0);

export function mailboxId(inviteSecret: Bytes): Promise<Bytes> {
  if (inviteSecret.length !== 32) throw new RangeError('inviteSecret must be 32 bytes');
  return kdf(inviteSecret, EMPTY, 'mailbox id', EMPTY, 32);
}

/** The value the server stores for a capability. */
export async function capVerifier(cap: Bytes): Promise<Bytes> {
  return sha256(cap);
}
