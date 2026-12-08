/**
 * Share and copy helpers (P2 spec, "Sharing and copying").
 *
 * Origin: the P2 spec; W3C Web Share API and Clipboard API (a user activation and a secure context in some browsers).
 * Rationale: a share that the app triggers on its own would send the invite secret into a channel that the user did not choose. P6 calls
 * these functions only from the handler of a tap.
 * Limits: a copied link sits in the clipboard history of some systems; the QR code shown in person keeps the secret off every network.
 */
export type ShareOutcome = 'shared' | 'cancelled' | 'unsupported' | 'failed';
export type CopyOutcome = 'copied' | 'unsupported' | 'failed';

interface ShareNav {
  share?: (data: { url: string; text: string }) => Promise<void>;
  canShare?: (data: { url: string; text: string }) => boolean;
}
interface ClipNav {
  clipboard?: { writeText?: (text: string) => Promise<void> };
}

export async function shareInvite(data: { url: string; text: string }, nav: ShareNav = globalThis.navigator): Promise<ShareOutcome> {
  if (typeof nav?.share !== 'function') return 'unsupported';
  if (nav.canShare?.(data) === false) return 'unsupported';
  try {
    await nav.share(data);
    return 'shared';
  } catch (e) {
    return e instanceof DOMException && e.name === 'AbortError' ? 'cancelled' : 'failed';
  }
}

export async function copyInvite(url: string, nav: ClipNav = globalThis.navigator): Promise<CopyOutcome> {
  if (typeof nav?.clipboard?.writeText !== 'function') return 'unsupported';
  try {
    await nav.clipboard.writeText(url);
    return 'copied';
  } catch {
    return 'failed';
  }
}
