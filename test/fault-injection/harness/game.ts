/**
 * The page of the fault-injection harness: the real contacts store, the real pairing runner, the real online transport and the real online game of
 * P5 (`createOnlineGames`) in one browser page, without any user interface. The Playwright controller (../controller) drives `window.G`.
 *
 * Origin: the browser suite of the online mode (web/e2e/online-harness.ts) has the same shape for the transport; it has no game layer. The app shell
 * of phase P6 does not exist yet, so this page does what P6 will do: `createOnline`, then `createOnlineGames` on the instance.
 * Rationale: the faults of this suite hit the real wire (WebSocket to the signalling service), so the page must run the real code on both sides.
 * Limits: the engine is the fake engine of the unit tests (legal moves from the tiny generator), because the suite tests the message protocol, not
 * the strength of play. The AI seat of a game of three (`chooseMove`) is the same fake engine: the first legal move of the position, at any strength.
 * The page has no content security policy. One installation per page; a page load starts offline and `boot` is the click on "Go online". Not part of the app and never built by it.
 */
import { GameController } from '../../../web/src/game/game';
import { WorkerEngine } from '../../../web/src/engines/client';
import type { Engine } from '../../../web/src/engines/engine';
import { FAKE_INFO, FakeEngineCore, FakeWorker } from '../../../web/src/engines/testing/fake-engine';
import { parsePastedInvite } from '../../../web/src/online/contacts/invite.ts';
import { createPairing, type Pairing } from '../../../web/src/online/contacts/pairing-runner.ts';
import { openStore, optIn, type ContactsStore } from '../../../web/src/online/contacts/store.ts';
import { encodeMessage } from '../../../web/src/online/game/codec.ts';
import { createOnlineGames, type OnlineGames, type OnlineVariant, type Seat, type SeatChoice } from '../../../web/src/online/game/index.ts';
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
/** Every n-th game message of this side is sent twice (0 = never): a steady 1 in n of copies, `duplicate-20` uses n = 5. Deterministic, so a run can be repeated. */
let duplicateEvery = 0;
/** What this side sent: game messages handed to a session (`sent`) and the extra sends of copies (`copies`). The forged MOVE of `playForged` counts in neither. */
const sendStats = { sent: 0, copies: 0 };
/** The newest session, not wrapped: `playForged` sends on it past the counters. */
let lastSession: { send(b: Uint8Array): Promise<void> } | null = null;
/** The newest session of each contact, not wrapped: a game of three people has two, and `equivocate` sends on one of them past the counters. */
const sessionOf = new Map<string, { send(b: Uint8Array): Promise<void> }>();
/** Contacts whose link this side silences: `mute` drops what this side sends and what it receives on that contact's sessions (`muteLink`); `dropSend` drops only what it sends. */
const mute = new Set<string>();
const dropSend = new Set<string>();
/** How many messages the page dropped for `mute` and `dropSend`, outgoing and incoming. */
const dropStats = { out: 0, in: 0 };
/** The contact (the lead guest) whose next START this side also answers with a `connect` of its own on another session ID (`glareWith`, once): both guests connect to each other at once. */
let glareWith: string | null = null;
/** Sessions of the glare: what happened to each (`events` carries the same lines). */
const glareLog: string[] = [];
/** While true, `playOne` plays nothing: a fault that needs this side on turn and quiet (`forced-desync`) holds it. */
let held = false;
/** While true, `chooseMove` (the AI seat of a game that this side hosts) does not answer: the AI "thinks", so a test can act while the AI seat is on turn. */
let aiHeld = false;
/** Every `chooseMove` call that waits for `aiHold(false)`: the runner may discard an answer and ask again, so several calls can wait at once. */
const aiWaiters: (() => void)[] = [];
/** What the AI driver of this side did: `asked` calls of `chooseMove`, `answered` moves handed back. */
const aiStats = { asked: 0, answered: 0 };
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
  const wrap = <S extends { contactId: string; send(b: Uint8Array): Promise<void>; onMessage(l: (b: Uint8Array) => void): () => void }>(s: S): S => {
    lastSession = s;
    sessionOf.set(s.contactId, s);
    return new Proxy(s, {
      get(t, k) {
        if (k === 'send') {
          return async (b: Uint8Array): Promise<void> => {
            if (mute.has(t.contactId) || dropSend.has(t.contactId)) {
              dropStats.out++;
              return;
            }
            sendStats.sent++;
            const extra = Math.max(0, copies - 1) + (duplicateEvery > 0 && sendStats.sent % duplicateEvery === 0 ? 1 : 0);
            await t.send(b);
            for (let i = 0; i < extra; i++) {
              sendStats.copies++;
              await t.send(b);
            }
          };
        }
        if (k === 'onMessage') {
          return (l: (b: Uint8Array) => void): (() => void) =>
            t.onMessage((b) => {
              if (mute.has(t.contactId)) dropStats.in++;
              else l(b);
            });
        }
        const v = (t as Record<string | symbol, unknown>)[k];
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
      },
    });
  };
  const connect = async (...a: Parameters<OnlineCore['connect']>) => wrap(await o.connect(...a));
  return {
    state: () => o.state(),
    subscribe: (l: Parameters<OnlineCore['subscribe']>[0]) => o.subscribe(l),
    need: (k: 'lobby' | 'game') => o.need(k),
    probe: (c: string) => o.probe(c),
    sendAppSignal: (...a: Parameters<OnlineCore['sendAppSignal']>) => o.sendAppSignal(...a),
    onAppSignal: (l: Parameters<OnlineCore['onAppSignal']>[0]) => o.onAppSignal(l),
    expectOffer: (...a: Parameters<OnlineCore['expectOffer']>) => {
      o.expectOffer(...a);
      if (glareWith !== null && a[0] === glareWith) {
        // the modified guest: in the same moment it also connects to the lead guest, on a session ID of its own (the lead guest's session ID names a live session on both sides, which
        // P4 drops; two different IDs are what a real glare looks like)
        const [contactId] = a;
        glareWith = null; // once: a collision of the two first attempts, not a standing attack
        const own = crypto.getRandomValues(new Uint8Array(16));
        glareLog.push(`${Date.now() - t0} ms: START honoured for ${contactId.slice(0, 6)}; also calling connect, own session ${[...own.slice(0, 4)].map((x) => x.toString(16).padStart(2, '0')).join('')}`);
        void (async () => {
          try {
            const s = await connect(contactId, own);
            note('glare', `own connect started (session ${s.state().kind})`);
            s.onState((st) => {
              glareLog.push(`${Date.now() - t0} ms: own session ${st.kind}${st.kind === 'closed' ? ` (${st.reason})` : st.kind === 'failed' ? ` (${st.cause})` : ''}`);
              note('glare', `own session: ${st.kind}${st.kind === 'closed' ? ` ${st.reason}` : ''}`);
            });
          } catch (e) {
            glareLog.push(`${Date.now() - t0} ms: own connect threw ${String(e).slice(0, 120)}`);
          }
        })();
      }
    },
    connect,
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
      threePeople: true, // the harness tests the mesh at the protocol level, without the screens of the app; since dc4a6fd the default is false and a CHALLENGE of three people is declined `unsupported`
      checkPosition: async () => 'playable', // the suite starts new games only; a continued game would need the engine to replay its start
      // the AI seat of a game of three that this side hosts: the first legal move of the position, as the unit-test rig does (web/src/online/game/testing/rig.ts);
      // `aiHold` keeps the answer back, like an engine that is still thinking
      chooseMove: async (variant, history) => {
        aiStats.asked++;
        while (aiHeld) await new Promise<void>((r) => aiWaiters.push(r));
        const move = (await engine.legalMoves(history, variant))[0];
        if (move === undefined) throw new Error('the AI seat has no legal move');
        aiStats.answered++;
        return move;
      },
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
  /**
   * A game of two (`ai` omitted: this side on `hostSeat`, the contact on the other) or of three with the AI (`ai`: this side, the contact on `ai.guestSeat` and the AI
   * on the remaining seat), as the spec's `challenge({ variant, seats, start })` takes it.
   */
  challenge: (contactId: string, hostSeat: Seat, ai?: { guestSeat: Seat; strength: number }) => {
    const seats: SeatChoice[] =
      ai === undefined
        ? hostSeat === 0 ? [{ kind: 'me' }, { kind: 'contact', contactId }] : [{ kind: 'contact', contactId }, { kind: 'me' }]
        : ([0, 1, 2] as const).map((i): SeatChoice => (i === hostSeat ? { kind: 'me' } : i === ai.guestSeat ? { kind: 'contact', contactId } : { kind: 'ai', strength: ai.strength }));
    return games.challenge({ variant: VARIANT, seats, start: [] });
  },
  answer: (contactId: string, accept: boolean) => games.answer(contactId, accept),
  /** Plays the first legal move when the local seat is on turn in a live phase; returns the move, or null when it is not this side's turn. */
  async playOne(): Promise<number | null> {
    const g = games.view().game;
    if (g === null || (g.phase !== 'playing' && g.phase !== 'waiting-for-opponent')) return null;
    if (held) return null;
    if (g.phase === 'playing' && g.turn !== 'local') return null;
    if (controller.state.sideToMove !== g.localSeat) return null;
    const move = controller.state.legal[0];
    if (move === undefined) return null;
    await games.playLocal(move);
    return move;
  },
  /** "Reconnect" of P5: only while waiting; in `playing` and `syncing` it does nothing. */
  reconnect(): void {
    games.reconnect();
  },
  /** "Rebuild connection" (R13): in every live phase. In a game of three people `contactId` names the link; without it every link. */
  rebuild(contactId?: string): void {
    games.rebuild(contactId);
  },
  /** "Resume" of a suspended game (a click handler in the app); rejects when there is no such game. */
  async resume(gameId: string): Promise<void> {
    await games.resume(gameId);
  },
  /** A game of three people: this side on seat 0, `guestB` on seat 1 (the lead guest) and `guestC` on seat 2. */
  challengeMesh: (guestB: string, guestC: string) =>
    games.challenge({ variant: VARIANT, seats: [{ kind: 'me' }, { kind: 'contact', contactId: guestB }, { kind: 'contact', contactId: guestC }], start: [] }),
  /** Any seating, as the dialog "Continue this game?" sends it: `seats` are `me`, a contact ID or `ai`; `start` is the start position. */
  challengeSeats: (seats: readonly string[], start: readonly number[]) =>
    games.challenge({ variant: VARIANT, seats: seats.map((x): SeatChoice => (x === 'me' ? { kind: 'me' } : x === 'ai' ? { kind: 'ai', strength: 2 } : { kind: 'contact', contactId: x })), start }),
  /** Silences the link to a contact in both directions (`on`): nothing this side sends on it leaves, nothing it receives on it arrives. No close, no error: the middlebox case for one link. */
  muteLink(contactId: string, on: boolean): void {
    if (on) mute.add(contactId);
    else mute.delete(contactId);
  },
  /** What `muteLink` dropped so far: messages not sent (`out`) and not delivered (`in`). */
  dropStats: (): { out: number; in: number } => ({ ...dropStats }),
  /** From now on this page, when it honours a START of that contact (the lead guest), also connects to it on a session ID of its own: both guests call `connect` at once (spec, "Glare on the guest link"); the link to the host stays honest. `null` ends it. */
  setGlare(contactId: string | null): void {
    glareWith = contactId;
  },
  glareLog: (): string[] => [...glareLog],
  /** The sender-side retry: from now on this side sends every game message `n` times (1 restores the normal behaviour). */
  setCopies(n: number): void {
    copies = n;
  },
  /** Every n-th game message of this side is sent twice from now on (0 restores the normal behaviour). */
  setDuplicateEvery(n: number): void {
    duplicateEvery = n;
  },
  /** Holds or releases `playOne` of this side. */
  hold(on: boolean): void {
    held = on;
  },
  /** Holds or releases the answer of `chooseMove` of this side (the AI seat of a game that it hosts): while held, the AI is on turn and "thinks". */
  aiHold(on: boolean): void {
    aiHeld = on;
    if (!on) for (const release of aiWaiters.splice(0)) release();
  },
  /** How often the AI driver of this side asked for a move and how many it handed back. */
  aiStats: (): { asked: number; answered: number } => ({ ...aiStats }),
  /** How many game messages this side handed to a session and how many extra copies it sent. */
  stats: (): { sent: number; copies: number } => ({ ...sendStats }),
  /**
   * The test build of the forced desync: this side plays its first legal move for the ply and then sends a second MOVE for the same ply with
   * its second legal move: two contents for one ply (spec, "Retries without double processing": REJECT `conflict`, `desync`).
   * Returns null when it is not this side's turn in `playing`, or when there is no second legal move.
   */
  async playForged(): Promise<{ ply: number; genuine: number; forged: number } | null> {
    const g = games.view().game;
    if (g === null || g.phase !== 'playing' || g.turn !== 'local' || lastSession === null) return null;
    if (controller.state.sideToMove !== g.localSeat) return null;
    const [genuine, forged] = controller.state.legal;
    if (genuine === undefined || forged === undefined) return null;
    const ply = controller.state.history.length;
    await games.playLocal(genuine);
    await lastSession.send(encodeMessage({ type: 'move', ply, move: forged, help: 0 }));
    return { ply, genuine, forged };
  },
  /**
   * The test build of the equivocation (spec, "Merge with two peers", Limits): this side, on turn in a game of three people, plays its first legal move and sends it to every
   * co-player but `towards`; to `towards` it sends its second legal move for the same ply instead. Both MOVEs come from the owner of the seat on the owner's link, so a receiver
   * has no row of the MOVE table that rejects either. Returns null when it is not this side's turn in `playing`, or when there is no second legal move or no session to `towards`.
   */
  async equivocate(towards: string): Promise<{ ply: number; genuine: number; forged: number } | null> {
    const g = games.view().game;
    const raw = sessionOf.get(towards);
    if (g === null || g.phase !== 'playing' || g.players !== 3 || g.turn !== 'local' || raw === undefined) return null;
    if (controller.state.sideToMove !== g.localSeat) return null;
    const [genuine, forged] = controller.state.legal;
    if (genuine === undefined || forged === undefined) return null;
    const ply = controller.state.history.length;
    dropSend.add(towards);
    try {
      await games.playLocal(genuine);
    } finally {
      dropSend.delete(towards);
    }
    await raw.send(encodeMessage({ type: 'move', ply, move: forged, help: 0 }));
    return { ply, genuine, forged };
  },
  /**
   * The test build of the forged AI move (a modified guest): this side, a guest, sends a MOVE for the ply of the AI seat, with the AI's level, while the AI seat is on turn.
   * The move is a legal move of the position, so only the claim "this seat is mine to move" is false. Returns null when the AI seat is not on turn.
   */
  async playForgedAi(): Promise<{ ply: number; move: number; aiSeat: number } | null> {
    const g = games.view().game;
    if (g === null || g.phase !== 'playing' || g.players !== 3 || lastSession === null) return null;
    const aiSeat = g.seats.find((x) => x.who === 'ai')?.seat;
    if (aiSeat === undefined || controller.state.sideToMove !== aiSeat) return null;
    const move = controller.state.legal[0];
    if (move === undefined) return null;
    const ply = controller.state.history.length;
    await lastSession.send(encodeMessage({ type: 'move', ply, move, help: 2 }));
    return { ply, move, aiSeat };
  },
  /**
   * After a desync: the restart offer of `from` and the challenge that the dialog "Continue this game?" would send with it. With `swapGuestAndAi` the two seats that are
   * not this side's trade their occupants (the offer's "new seats or an AI": the AI sits where the guest sat, and the guest where the AI sat).
   */
  async restart(from: 'common' | 'mine', swapGuestAndAi = false): Promise<{ offer: ReturnType<OnlineGames['restartOffer']>; seats: SeatChoice[]; result: string }> {
    const offer = games.restartOffer(from);
    if (offer === null) return { offer, seats: [], result: 'no-offer' };
    let seats = offer.seats;
    if (swapGuestAndAi) {
      const others = seats.map((x, i) => [x, i] as const).filter(([x]) => x.kind !== 'me');
      if (others.length !== 2) throw new Error(`cannot swap: ${others.length} seats besides this side's`);
      const [[x, i], [y, j]] = others as [readonly [SeatChoice, number], readonly [SeatChoice, number]];
      seats = seats.map((z, k) => (k === i ? y : k === j ? x : z));
    }
    return { offer, seats, result: await games.challenge({ variant: offer.variant, seats, start: offer.start }) };
  },
  /** The offers of both kinds without a challenge, for the result file. */
  offers: () => ({ common: games.restartOffer('common'), mine: games.restartOffer('mine') }),
  leave: (gameId?: string) => games.leave(gameId),
  resign: () => games.resign(),
  /** The take-back of an online game (R15): the games instance answers `ended`, or `not-allowed` where the rules forbid it. */
  undo: () => games.undo(),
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
