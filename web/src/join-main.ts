/**
 * Entry module of the invite page `join/index.html` (P2 spec, "Join page").
 *
 * Origin: ADR 0006, "The invite page"; the P2 spec. The inline script of the page has copied the fragment into one global property and removed
 * the fragment from the address bar; this module takes the fragment out of that property once.
 * Rationale: this file imports nothing under `src/online/` statically. The code of the online module loads through one dynamic `import()`, after the
 * first paint of the page, so the join page costs no online code before it is needed (P4 criterion 3).
 * Limits: the page shows no text; the user interface and its texts are phase P6, which reads the result through `joinState`.
 */
export type JoinState = { kind: 'none' } | { kind: 'invalid' } | { kind: 'invite'; invite: { fp: Uint8Array; inviteSecret: Uint8Array } };

let state: JoinState = { kind: 'none' };
/** What the page found in the fragment. The invite stays in memory only: it is written to no storage and no URL. */
export const joinState = (): JoinState => state;

export async function readJoinFragment(): Promise<JoinState> {
  const { takeJoinInvite } = await import('./online/contacts/invite.ts');
  // A read that finds nothing (the handoff was already taken by an earlier read waiting on the same import) must not overwrite what that read found.
  const next = takeJoinInvite();
  if (next.kind !== 'none') state = next;
  document.getElementById('join-root')?.setAttribute('data-join', state.kind);
  return state;
}

if (typeof document !== 'undefined') {
  void readJoinFragment();
  // The inline script announces a second invite that arrives by a same-document fragment navigation; the page then acts on the invite it shows.
  addEventListener('ml-join-fragment', () => void readJoinFragment());
}
