/**
 * The page of the fault-injection harness: the real contacts store, the real pairing runner, the real online transport and the real online game of
 * P5 (`createOnlineGames`) in one browser page, without any user interface. The Playwright controller (../controller) drives `window.G`.
 *
 * Origin: the browser suite of the online mode (web/e2e/online-harness.ts) has the same shape for the transport; it has no game layer. The app shell
 * of phase P6 does not exist yet, so this page does what P6 will do: `createOnline`, then `createOnlineGames` on the instance.
 * Rationale: the faults of this suite hit the real wire (WebSocket to the signalling service), so the page must run the real code on both sides.
 * Limits: the engine is the fake engine of the unit tests (legal moves from the tiny generator), because the suite tests the message protocol, not
 * the strength of play. The page has no content security policy. One installation per page; a page load starts offline and `boot` is the click on
 * "Go online". Not part of the app and never built by it.
 */
import { GameController } from '../../../web/src/game/game';
import { WorkerEngine } from '../../../web/src/engines/client';
import type { Engine } from '../../../web/src/engines/engine';
import { FAKE_INFO, FakeEngineCore, FakeWorker } from '../../../web/src/engines/testing/fake-engine';
import { parsePastedInvite } from '../../../web/src/online/contacts/invite.ts';
import { createPairing, type Pairing } from '../../../web/src/online/contacts/pairing-runner.ts';
import { openStore, optIn, type ContactsStore } from '../../../web/src/online/contacts/store.ts';
import { createOnlineGames, type OnlineGames, type OnlineVariant } from '../../../web/src/online/game/index.ts';
import { createOnline, type OnlineCore } from '../../../web/src/online/transport/index.ts';

const b64url = (b: Uint8Array): string => btoa(String.fromCharCode(...b)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');

const VARIANT: OnlineVariant = { jump: 'adjacent', rows: 4, camps: 'closed' };

let store: ContactsStore;
let online: OnlineCore;
let pairing: Pairing;
let games: OnlineGames;
let controller: GameController;
/** How many times this side sends each game message (1 = normal). The app-level retry of R13: "a side may send any message again at any time". */
let copies = 1;
const t0 = Date.now();
/** What the page saw, in order: the harness's own record of states, for the result file and for failure messages. */
const events: { at: number; kind: string; text: string }[] = [];
const errors: string[] = [];
let lastPhaseKey = '';
const note = (kind: string, text: string): void => {
  events.push({ at: Date.now() - t0, kind, text });
};

window.addEventListener('error', (e) => errors.push(`error: ${e.message}`));
window.addEventListener('unhandledrejection', (e) => errors.push(`rejection: ${String(e.reason)}`));

/** The online instance as the game layer sees it, with `send` of every session repeated `copies` times; everything else passes through. */
function withCopies(o: OnlineCore): unknown {
  const wrap = <S extends { send(b: Uint8Array): Promise<void> }>(s: S): S =>
    new Proxy(s, {
      get(t, k) {
        if (k === 'send') {
          return async (b: Uint8Array): Promise<void> => {
            for (let i = 0; i < copies; i++) await t.send(b);
          };
        }
        const v = (t as Record<string | symbol, unknown>)[k];
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
      },
    });
  return {
    state: () => o.state(),
    subscribe: (l: Parameters<OnlineCore['subscribe']>[0]) => o.subscribe(l),
    need: (k: 'lobby' | 'game') => o.need(k),
    probe: (c: string) => o.probe(c),
    sendAppSignal: (...a: Parameters<OnlineCore['sendAppSignal']>) => o.sendAppSignal(...a),
    onAppSignal: (l: Parameters<OnlineCore['onAppSignal']>[0]) => o.onAppSignal(l),
    expectOffer: (...a: Parameters<OnlineCore['expectOffer']>) => o.expectOffer(...a),
    connect: async (...a: Parameters<OnlineCore['connect']>) => wrap(await o.connect(...a)),
    onIncomingSession: (l: (s: never) => void) => o.onIncomingSession((s) => l(wrap(s) as never)),
    retryNow: () => o.retryNow(),
  };
}

const G = {
  /** Consent, identity, store, the online instance, the game layer and the pairing runner. The page's own `WebSocket` is used. */
  async boot(signalUrl: string): Promise<{ fp: string }> {
    await optIn('en');
    store = await openStore();
    const identity = await store.identity();
    online = await createOnline({ store, signalUrl });
    online.subscribe((s) => note('connection', JSON.stringify(s.connection)));
    const core = new FakeEngineCore(7);
    const engine = new WorkerEngine({ info: FAKE_INFO, assets: { engine: [], manifest: '', tableGz: '' }, createWorker: () => new FakeWorker(core, {}) });
    await engine.init();
    controller = new GameController({ engine: engine as Engine, nodes: [100, 100] });
    games = await createOnlineGames({
      online: withCopies(online) as never,
      store: store as never,
      controller,
      ensureVariant: async () => true,
      checkPosition: async () => 'playable', // the suite starts new games only; a continued game would need the engine to replay its start
    });
    games.subscribe((v) => {
      const g = v.game;
      const key = g === null ? 'none' : g.phase === 'playing' ? `playing ${g.turn} ${g.path} interrupted=${g.interrupted} unconfirmed=${g.unconfirmed}` : g.phase === 'over' ? `over ${g.reason} ${g.detail ?? ''}` : g.phase === 'waiting-for-opponent' ? `waiting-for-opponent ${g.cause}` : g.phase;
      const hist = controller.state.history.length;
      const full = `${key} | ply ${hist} | incoming ${v.incoming.length}`;
      if (full !== lastPhaseKey) {
        lastPhaseKey = full;
        note('game', full);
      }
    });
    pairing = createPairing({ store, mailbox: online.mailbox, appUrl: `${location.origin}/` });
    await pairing.start();
    return { fp: b64url(identity.fp) };
  },

  // ---- pairing, as web/e2e/online-harness.ts does it ----
  async createInvite(name: string): Promise<{ id: string; link: string }> {
    const v = await pairing.createInvite(name);
    if (v === 'contact-limit') throw new Error('contact limit');
    pairing.watch(v.id);
    for (let i = 0; i < 600; i++) {
      const link = pairing.list().find((x) => x.id === v.id)?.link;
      if (link !== undefined) return { id: v.id, link };
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('no invite link');
  },
  async answerInvite(link: string, name: string): Promise<string> {
    const invite = parsePastedInvite(link);
    if (invite === 'invalid') throw new Error('invalid invite');
    const v = await pairing.answerInvite(invite, name);
    if (v === 'contact-limit') throw new Error('contact limit');
    pairing.watch(v.id);
    return v.id;
  },
  pairingView(id: string): { phase: string; code?: string; acceptsEntries: boolean } | null {
    const v = pairing.list().find((x) => x.id === id);
    return v === undefined ? null : { phase: v.phase, ...(v.code !== undefined ? { code: v.code } : {}), acceptsEntries: v.acceptsEntries };
  },
  enterCode: (id: string, typed: string) => pairing.enterCode(id, typed),
  async contacts(): Promise<{ id: string; name: string }[]> {
    return (await store.contacts()).map((c) => ({ id: c.id, name: c.name }));
  },
  stopPairing(): void {
    pairing.close();
  },

  // ---- the game ----
  /** The view of the game layer, plain data. */
  view: (): unknown => JSON.parse(JSON.stringify(games.view())),
  history: (): number[] => [...controller.state.history],
  connection: (): unknown => online.state().connection,
  challenge: (contactId: string, hostSeat: 0 | 1) => games.challenge(contactId, { variant: VARIANT, hostSeat, start: [] }),
  answer: (contactId: string, accept: boolean) => games.answer(contactId, accept),
  /** Plays the first legal move when the local seat is on turn in a live phase; returns the move, or null when it is not this side's turn. */
  async playOne(): Promise<number | null> {
    const g = games.view().game;
    if (g === null || (g.phase !== 'playing' && g.phase !== 'waiting-for-opponent')) return null;
    if (g.phase === 'playing' && g.turn !== 'local') return null;
    if (controller.state.sideToMove !== g.localSeat) return null;
    const move = controller.state.legal[0];
    if (move === undefined) return null;
    await games.playLocal(move);
    return move;
  },
  reconnect(): void {
    games.reconnect();
  },
  /** The sender-side retry: from now on this side sends every game message `n` times (1 restores the normal behaviour). */
  setCopies(n: number): void {
    copies = n;
  },
  leave: (gameId?: string) => games.leave(gameId),
  resign: () => games.resign(),
  /** The saved games of this installation: id, status and end reason. */
  async listGames(): Promise<{ id: string; status: string; end: string | null }[]> {
    return (await games.listGames()).map((r) => ({ id: r.id, status: r.status, end: r.end === null ? null : r.end.reason }));
  },
  events: () => [...events],
  errors: () => [...errors],
  /** Milliseconds since the page started, the clock of `events`. */
  now: (): number => Date.now() - t0,
  shutdown(): void {
    games?.shutdown();
    online?.shutdown();
  },
};

(window as unknown as { G: typeof G }).G = G;
export type Harness = typeof G;
