/**
 * The harness page of the activation tests (docs/plans/2026-12-08-online-transport.spec.md, "Activation per page load and per tab", criteria 39, 40,
 * 45, 52, 54, 55): a stand-in for the app shell of phase P6. It uses the real consent gate (`gate.ts`), whose `openOnline()` and `leaveOnline()` are
 * called only from the handlers of the buttons below. The page does nothing at load: it constructs no socket, calls no gate function and touches no
 * storage. `window.A` is a small read-and-drive interface for the Playwright test.
 *
 * The signal URL comes from `VITE_ML_SIGNAL_URL`, which `playwright.online.config.ts` sets for the Vite server of the harness.
 * With the query `?pairing=1` the click handler also starts the pairing runner on the instance's mailbox, as the app does at an activation.
 */
import { activation, leaveOnline, onActivation, openOnline } from '../../src/online/gate.ts';
import { createPairing, type Pairing } from '../../src/online/contacts/pairing-runner.ts';
import { optIn, optOut, openStore, type ContactsStore } from '../../src/online/contacts/store.ts';
import type { OnlineCore } from '../../src/online/transport/index.ts';

const withPairing = new URLSearchParams(location.search).get('pairing') === '1';
let online: OnlineCore | null = null;
let ended: OnlineCore | null = null; // the instance that the last return to offline-default ended: `leaderGone()` is read from it
let store: ContactsStore | null = null;
let pairing: Pairing | null = null;
let lastResult = 'none';
const emitted: string[] = [];
let unsubscribe: (() => void) | null = null;
let releasePairingScreen: (() => void) | null = null;

const out = (id: string): HTMLOutputElement => document.getElementById(id) as HTMLOutputElement;
function render(): void {
  out('activation').textContent = JSON.stringify(activation());
  out('connection').textContent = online ? online.state().connection.kind : 'none';
}

onActivation((a) => {
  if (a.kind === 'offline-default') {
    ended = online ?? ended;
    pairing?.close();
    pairing = null;
    unsubscribe?.();
    unsubscribe = null;
    online = null;
    store = null;
  }
  render();
});

document.getElementById('go-online')!.addEventListener('click', () => {
  void (async () => {
    const r = await openOnline();
    lastResult = r.kind;
    if (r.kind === 'ready') {
      online = r.online;
      store = r.store;
      unsubscribe = online.subscribe((s) => {
        emitted.push(JSON.stringify(s));
        render();
      });
      if (withPairing) {
        pairing = createPairing({ store: r.store, mailbox: r.online.mailbox, appUrl: `${location.origin}/` });
        await pairing.start();
      }
    }
    render();
  })();
});
document.getElementById('go-offline')!.addEventListener('click', () => {
  leaveOnline();
  render();
});
document.getElementById('take-over')!.addEventListener('click', () => {
  void online?.takeOver().then(render);
});
render();

const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const A = {
  /** The consent of an earlier page load: the test calls it once, then loads the page again. */
  async giveConsent(): Promise<void> {
    StorageManager.prototype.persist = async () => false; // Firefox may ask the user; nobody answers in a test
    await optIn('en');
  },
  /** "Turn the online mode off" (ADR 0007, "Controls"): records the withdrawal and tells the other tabs through the store channel. */
  withdrawConsent: (): Promise<void> => optOut(),
  /** A store handle for settings and invites that opens no network connection. */
  async setSettings(patch: { hideIp?: boolean; lobbyOnly?: boolean }): Promise<void> {
    const s = await openStore();
    try {
      await s.setSettings(patch);
    } finally {
      s.close();
    }
  },
  async pendingPairings(): Promise<number> {
    const s = await openStore();
    try {
      return (await s.pairings()).length;
    } finally {
      s.close();
    }
  },
  activation: (): unknown => activation(),
  lastResult: (): string => lastResult,
  connection: (): string => (online ? online.state().connection.kind : 'none'),
  state: (): unknown => online?.state() ?? null,
  leaderGone: (): boolean => (online ?? ended)?.leaderGone() ?? false,
  emitted: (): string[] => [...emitted],
  /** A mailbox read of an identifier that nobody created, through whichever tab holds the connection: the answer is `gone` when the service replied. */
  async readUnknownMailbox(): Promise<string> {
    if (!online) throw new Error('not online');
    const r = await online.mailbox.read(crypto.getRandomValues(new Uint8Array(32)));
    return r.kind;
  },
  /** A pairing screen becomes visible (the app holds a connection while it is): the returned release is kept for `closePairingScreen`. */
  openPairingScreen(): void {
    if (!online) throw new Error('not online');
    releasePairingScreen?.();
    releasePairingScreen = online.mailbox.needPairing();
  },
  closePairingScreen(): void {
    releasePairingScreen?.();
    releasePairingScreen = null;
  },
  async createInvite(name: string): Promise<string> {
    if (!pairing) throw new Error('open the page with ?pairing=1 and click Go online first');
    const v = await pairing.createInvite(name);
    if (v === 'contact-limit') throw new Error('contact limit');
    return v.id;
  },
  hexOf: hex,
};
(window as unknown as { A: typeof A }).A = A;
export type ActivationHarness = typeof A;
