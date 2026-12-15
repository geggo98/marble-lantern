/**
 * The rig of the controller: connects to the Playwright servers of the player containers, pairs the players with the SAS codes, plays a game while a
 * fault is on, and classifies what the two sides show afterwards.
 *
 * Origin: the pairing steps follow web/e2e/online-transport.spec.ts (create invite, answer, compare the six-digit codes, enter them crosswise); the
 * states checked afterwards are the phases of `GameView` (web/src/online/game/types.ts) and the rules of docs/plans/2026-12-10-online-game.spec.md.
 * Rationale: the verdict is computed from what both sides report after the fault, never from what the code under test would compute.
 * Limits: Chromium on Linux only; two browsers (a game of three has the AI on the host as its third seat); the engine is the fake engine of the harness page.
 */
import { chromium, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { lookup } from 'node:dns/promises';
import { mkdirSync, writeFileSync } from 'node:fs';
import type { Harness } from '../../harness/game.ts';
import { Netem, Toxi, type PlayerId } from './clients.ts';
import type { Fault, FaultContext } from './faults.ts';
import { startPlayer, stopPlayer } from './docker.ts';

type Seat = 0 | 1 | 2;

export const APP_ORIGIN = 'http://127.0.0.1:8080';
export const HARNESS_URL = `${APP_ORIGIN}/fi/game.html`;
export const SIGNAL_URL = 'ws://127.0.0.1:8787/v2/ws';

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

type Fn<K extends keyof Harness> = Harness[K] extends (...a: infer P) => infer R ? (...a: P) => Promise<Awaited<R>> : never;
export type Remote = { [K in keyof Harness]: Fn<K> };
/** `remote(page).challenge(...)` runs `window.G.challenge(...)` in that page. */
export const remote = (page: Page): Remote =>
  new Proxy({} as Remote, {
    get: (_t, name: string | symbol) => {
      // `await remote(...)` asks for `then`: it must be absent, or the proxy would be taken for a promise
      if (typeof name !== 'string' || name === 'then') return undefined;
      return (...args: unknown[]) =>
        page.evaluate(([n, a]) => (window as unknown as { G: Record<string, (...x: unknown[]) => unknown> }).G[n]!(...a), [name, args] as const);
    },
  });

export interface Player {
  id: PlayerId;
  browser: Browser;
  ctx: BrowserContext;
  page: Page | null;
  g: Remote | null;
  /** The contact ID of the other player in a game of two (the only contact). */
  contactId: string | null;
  /** The contact ID of each other player, by the other player's ID: filled by `pair` (a game of three people needs all three pairs). */
  contacts: Partial<Record<PlayerId, string>>;
  /** The fingerprint of this player's identity (base64url), as `boot` reports it. */
  fp: string | null;
  /** True while the container of this player is stopped (the scenario "a player is killed and restarted"). */
  down: boolean;
  netem: Netem;
  console: string[];
}

export async function connectPlayer(id: PlayerId): Promise<Player> {
  const browser = await chromium.connect(`ws://player-${id}:3000/`, { timeout: 60_000 });
  const ctx = await browser.newContext();
  return { id, browser, ctx, page: null, g: null, contactId: null, contacts: {}, fp: null, down: false, netem: new Netem(`player-${id}`), console: [] };
}

/**
 * The persistent browser of a player container (player-main.mjs: a Chromium with a profile that survives `docker stop`), reached over the DevTools protocol on port 9222.
 * Its default context is the profile, so the identity, the contacts and the stored games stay when the container is stopped and started again. The games of three people use it.
 */
export async function connectPersistentPlayer(id: PlayerId): Promise<Player> {
  // the browser answers only for a Host header that is an IP address, so the name of the container is resolved here
  const { address } = await lookup(`player-${id}`, { family: 4 });
  const browser = await chromium.connectOverCDP(`http://${address}:9222`, { timeout: 60_000 });
  const ctx = browser.contexts()[0];
  if (ctx === undefined) throw new Error(`player ${id}: the persistent browser has no default context`);
  for (const p of ctx.pages()) await p.close().catch(() => undefined); // pages of an earlier run
  return { id, browser, ctx, page: null, g: null, contactId: null, contacts: {}, fp: null, down: false, netem: new Netem(`player-${id}`), console: [] };
}

/** Removes every stored item of the app origin from the profile of a persistent player: a run starts with no identity, no contact and no game. */
export async function wipeProfile(p: Player): Promise<void> {
  const page = await p.ctx.newPage();
  await page.goto(HARNESS_URL);
  const cdp = await p.ctx.newCDPSession(page);
  await cdp.send('Storage.clearDataForOrigin', { origin: APP_ORIGIN, storageTypes: 'all' });
  await cdp.detach();
  await page.close();
}

/** A page load followed by the click on "Go online": the page starts offline, `boot` connects. */
export async function freshPage(p: Player): Promise<Remote> {
  await p.page?.close().catch(() => undefined);
  const page = await p.ctx.newPage();
  p.console = [];
  page.on('console', (m) => {
    if (['error', 'warning'].includes(m.type()) && p.console.length < 200) p.console.push(`${m.type()}: ${m.text()}`);
  });
  page.on('pageerror', (e) => p.console.push(`pageerror: ${e.message}`));
  await page.goto(HARNESS_URL);
  p.page = page;
  p.g = remote(page);
  p.fp = (await p.g.boot(SIGNAL_URL)).fp;
  return p.g;
}

export async function until(what: string, timeoutMs: number, probe: () => Promise<boolean>, stepMs = 500): Promise<void> {
  const t0 = Date.now();
  for (;;) {
    if (await probe()) return;
    if (Date.now() - t0 > timeoutMs) throw new Error(`timeout after ${Math.round(timeoutMs / 1000)} s: ${what}`);
    await sleep(stepMs);
  }
}

/**
 * Pairing through the mailbox with the SAS codes, as web/e2e/online-transport.spec.ts does it; the codes are read from the other page, never computed.
 * `names`: what each side calls the other; a game of three people needs three pairs, so each side names a contact by the other player's ID.
 */
export async function pair(a: Player, b: Player, names: { aCallsB: string; bCallsA: string } = { aCallsB: 'Bea', bCallsA: 'Anna' }): Promise<void> {
  const [ga, gb] = [await freshPage(a), await freshPage(b)];
  const { id, link } = await ga.createInvite(names.aCallsB);
  if ((await gb.answerInvite(link, names.bCallsA)) !== id) throw new Error('the invite ID of B differs from that of A');
  const phase = (g: Remote) => async () => (await g.pairingView(id))?.phase;
  await until('A shows the SAS screen', 90_000, async () => (await phase(ga)()) === 'comparing');
  await until('B shows the SAS screen', 90_000, async () => (await phase(gb)()) === 'comparing');
  await until('A accepts entries', 90_000, async () => (await ga.pairingView(id))?.acceptsEntries === true);
  const codeA = (await ga.pairingView(id))!.code!;
  const codeB = (await gb.pairingView(id))!.code!;
  if (!/^[0-9]{6}$/.test(codeA) || !/^[0-9]{6}$/.test(codeB)) throw new Error('a SAS code is not six digits');
  const r1 = await gb.enterCode(id, codeA);
  if (r1 !== 'match') throw new Error(`B typed the code of A: ${r1}`);
  await until('B waits for A', 60_000, async () => (await phase(gb)()) === 'waiting');
  const r2 = await ga.enterCode(id, codeB);
  if (r2 !== 'match') throw new Error(`A typed the code of B: ${r2}`);
  await until('both sides added the contact', 90_000, async () => (await phase(ga)()) === 'added' && (await phase(gb)()) === 'added');
  const contactOf = async (g: Remote, name: string): Promise<string> => {
    const c = (await g.contacts()).find((x) => x.name === name);
    if (c === undefined) throw new Error(`no contact named ${name} after the pairing`);
    return c.id;
  };
  a.contactId = a.contacts[b.id] = await contactOf(ga, names.aCallsB);
  b.contactId = b.contacts[a.id] = await contactOf(gb, names.bCallsA);
  await Promise.all([ga.stopPairing(), gb.stopPairing()]);
}

/** The three pairs of a game of three people: a with b, a with c, b with c. Each side names a contact `Player <id of the other>`. */
export async function pairAll(players: Player[]): Promise<void> {
  const [a, b, c] = players as [Player, Player, Player];
  for (const [x, y] of [[a, b], [a, c], [b, c]] as const) await pair(x, y, { aCallsB: `Player ${y.id}`, bCallsA: `Player ${x.id}` });
}

// ---- the scenario ----

export interface View {
  active: boolean;
  connection: { kind: string };
  incoming: { contactId: string }[];
  game: ({ phase: string } & Record<string, unknown>) | null;
}
export interface Snap {
  player: PlayerId;
  state: string;
  view: View;
  history: number[];
  connection: unknown;
  events: { at: number; kind: string; text: string }[];
  errors: string[];
  console: string[];
}
/** A game of three with the AI: the host sits on seat 0, the guest on `guestSeat`, and the AI on the remaining seat. */
export interface AiGame {
  guestSeat: Seat;
  strength: number;
}
export interface Outcome {
  scenario: string;
  fault: string | null;
  /** Set for a game of three with the AI seat (`ai-seat.spec.ts`), else null. */
  ai: (AiGame & { aiSeat: Seat; aiMoves: number }) | null;
  /** Set for a game of three people (`three-player.spec.ts`): the guests on seat 1 and seat 2, and the victim of the fault; else null. */
  mesh: { guests: [PlayerId, PlayerId]; victim: PlayerId } | null;
  /** What the AI driver of each side did (`asked`, `answered`): only the host has any. */
  aiStats: Record<string, { asked: number; answered: number }>;
  targetPlies: number;
  timeline: string[];
  /** What the fault measured while it ran. */
  facts: Record<string, string>;
  /** How many moves the two players played in this scenario (every `playOne` that returned a move), to compare with the length of the histories. */
  played: number;
  /** What each side sent: game messages and extra copies, by player. */
  sent: Record<string, { sent: number; copies: number }>;
  /** Only for a fault with `proves: 'desync-restart'`: what the two sides showed after the desync and what the restart did. */
  restart: Restart | null;
  during: Snap[] | null;
  final: Snap[];
  verdict: {
    equalHistories: boolean;
    silentDivergence: boolean;
    recovered: boolean;
    class: 'recovered' | 'documented-state' | 'silent-divergence' | 'stuck-calm';
    detail: string;
  };
}

/** The short text of what a side shows: the phase and the flags of the view. */
export function stateText(v: View): string {
  const g = v.game;
  if (g === null) return 'no game';
  // a game of three people also names the phase of each link, in seat order of the co-players: down, syncing or playing
  const links = Array.isArray(g.links) ? ` links[${(g.links as { seat: number; phase: string }[]).map((l) => `${l.seat}:${l.phase}`).join(' ')}]` : '';
  if (g.phase === 'playing') return `playing(${g.turn},${g.path}${g.interrupted ? ',interrupted' : ''}${g.unconfirmed ? ',unconfirmed' : ''})${links}`;
  if (g.phase === 'over') return `over(${g.reason}${g.detail ? `/${g.detail}` : ''})`;
  if (g.phase === 'waiting-for-opponent') return `waiting-for-opponent(${g.cause})${links}`;
  return `${String(g.phase)}${links}`;
}
const calm = (v: View): boolean => v.game?.phase === 'playing' && !v.game.interrupted && !v.game.unconfirmed;

async function snap(p: Player): Promise<Snap> {
  const g = p.g!;
  const view = (await g.view()) as View;
  return {
    player: p.id,
    state: stateText(view),
    view,
    history: await g.history(),
    connection: await g.connection(),
    events: await g.events(),
    errors: await g.errors(),
    console: [...p.console],
  };
}

const sameHistory = (x: number[], y: number[]): boolean => x.length === y.length && x.every((m, i) => m === y[i]);

export function classify(s: Snap[], target: number): Outcome['verdict'] {
  // a player whose page shows no game (it was killed and has not resumed) takes no part in the comparison of histories
  const live = s.filter((x) => x.view.game !== null);
  const first = live[0] ?? s[0]!;
  const equalHistories = live.every((x) => sameHistory(x.history, first.history));
  const calmAll = s.every((x) => calm(x.view));
  const silentDivergence = !equalHistories && live.every((x) => calm(x.view));
  const recovered = equalHistories && calmAll && first.history.length >= target;
  const detail = `${s.map((x) => `${x.player.toUpperCase()} ${x.state}, ${x.history.length} plies`).join('; ')}; histories ${equalHistories ? 'equal' : 'differ'}`;
  if (recovered) return { equalHistories, silentDivergence, recovered, class: 'recovered', detail };
  if (silentDivergence) return { equalHistories, silentDivergence, recovered, class: 'silent-divergence', detail };
  // the histories are equal but short, or a side shows a documented non-calm state
  if (!calmAll) return { equalHistories, silentDivergence, recovered, class: 'documented-state', detail };
  return { equalHistories, silentDivergence, recovered, class: 'stuck-calm', detail };
}

export interface Restart {
  /** The length of the shared history just before the forged move: the plies that both sides had confirmed. */
  confirmedBefore: number;
  /** The `commonPly` and `cause` of the over view, per player. */
  over: Record<string, { state: string; commonPly: number | null; cause: string | null; history: number[] }>;
  /** The offers `restartOffer('common')` gave, per player (null when none). */
  offers: Record<string, { ply: number; start: number[] } | null>;
  /** The seats of the challenge from the host's offer, as `SeatChoice` shapes (with the contact's ID shortened): who sits where. */
  challengeSeats: string[];
  /** The result of the challenge from the host's offer. */
  challenge: string;
  /** The history of each side once the new game played on. */
  after: Record<string, number[]>;
  /** What each side's view of the new game says: the player count, who sits on each seat, the start ply and the level of each move. */
  newGame: Record<string, { players: number; seats: string[]; startPly: number; levels: number[] }>;
  /** The saved games of the host after the restart. */
  games: { id: string; status: string; end: string | null }[];
  gamesBefore: { id: string; status: string; end: string | null }[];
}

export interface Rig {
  players: Player[];
  toxi: Toxi;
  runId: string;
}

export async function resetFaults(rig: Rig): Promise<void> {
  await rig.toxi.reset();
  for (const p of rig.players) await p.netem.clear();
}

async function playOneEach(rig: Rig, note: (m: string) => void, count: { played: number }): Promise<void> {
  await Promise.all(
    rig.players.filter((p) => !p.down).map(async (p) => {
      try {
        const m = await p.g!.playOne();
        if (m !== null) {
          count.played++;
          note(`${p.id} played ${m}`);
        }
      } catch (e) {
        note(`${p.id} could not play: ${String(e).slice(0, 160)}`);
      }
    }),
  );
}

/**
 * After a forced desync: both sides show `over(desync)`; the host takes the offer from the common position, challenges with it, the guest accepts, and the
 * players play on from there. Nothing is computed from the code under test: the plies that both sides confirmed before the forged move are known from the
 * histories that were equal then, and the new game must start with exactly that prefix.
 */
async function restartFromCommon(rig: Rig, final: Snap[], forgedPly: number, note: (m: string) => void, count: { played: number }, swapGuestAndAi: boolean): Promise<Restart> {
  const [pa, pb] = rig.players as [Player, Player];
  const over: Restart['over'] = {};
  const offers: Restart['offers'] = {};
  for (const p of rig.players) {
    const s = final.find((x) => x.player === p.id)!;
    const g = s.view.game as ({ phase: string; commonPly?: number | null; cause?: string | null } & Record<string, unknown>) | null;
    over[p.id] = { state: s.state, commonPly: g?.phase === 'over' ? (g.commonPly ?? null) : null, cause: g?.phase === 'over' ? (g.cause ?? null) : null, history: s.history };
    const o = (await p.g!.offers()).common;
    offers[p.id] = o === null ? null : { ply: o.ply, start: o.start };
    note(`${p.id} after the desync: ${s.state}, commonPly ${over[p.id]!.commonPly}, cause ${over[p.id]!.cause}, offer from the common position ${o === null ? 'none' : `ply ${o.ply}`}`);
  }
  const gamesBefore = await pa.g!.listGames();
  const { offer, seats, result } = await pa.g!.restart('common', swapGuestAndAi);
  const challengeSeats = seats.map((x) => (x.kind === 'contact' ? 'contact' : x.kind === 'ai' ? 'ai' : 'me'));
  note(`host challenges from the common position${swapGuestAndAi ? ' with the guest and the AI on each other\'s seats' : ''}: ${result}${offer === null ? '' : ` (start of ${offer.ply} moves, seats ${challengeSeats.join('/')})`}`);
  const after: Restart['after'] = {};
  const newGame: Restart['newGame'] = {};
  const base: Restart = { confirmedBefore: forgedPly, over, offers, challengeSeats, challenge: result, after, newGame, games: [], gamesBefore };
  if (result !== 'sent') return base;
  await until('the guest sees the challenge', 60_000, async () => ((await pb.g!.view()) as View).incoming.length > 0);
  await pb.g!.answer(pb.contactId!, true);
  note('guest accepted the new game');
  await until('both sides play the new game', 150_000, async () => {
    const v = await Promise.all(rig.players.map(async (p) => (await p.g!.view()) as View));
    return v.every((x) => x.game?.phase === 'playing');
  });
  const start = offer!.ply;
  const target = start + 4;
  // plies of the new game are counted from the start position; `count.played` is not reset, the new game's moves are the ones after `start`
  const end = Date.now() + 90_000;
  for (;;) {
    await playOneEach(rig, () => undefined, count);
    const hs = await Promise.all(rig.players.map((p) => p.g!.history()));
    if (hs.every((h) => h.length >= target) && hs.slice(1).every((h) => sameHistory(h, hs[0]!))) break;
    if (Date.now() > end) {
      note(`the new game did not reach ${target} plies in 90 s (plies ${hs.map((h) => h.length).join('/')})`);
      break;
    }
    await sleep(300);
  }
  await sleep(1_000);
  for (const p of rig.players) {
    after[p.id] = await p.g!.history();
    const g = ((await p.g!.view()) as View).game as { players?: number; seats?: { who: string }[]; startPly?: number; levels?: number[] } | null;
    newGame[p.id] = { players: g?.players ?? 0, seats: (g?.seats ?? []).map((x) => x.who), startPly: g?.startPly ?? -1, levels: [...(g?.levels ?? [])] };
    note(`${p.id} sees the new game with seats ${newGame[p.id]!.seats.join('/')}`);
  }
  note(`new game: histories ${Object.entries(after).map(([id, h]) => `${id} ${h.length} plies`).join(', ')}, start of ${start} moves`);
  return { ...base, after, newGame, games: await pa.g!.listGames() };
}

/**
 * One game with one fault (or none). Steps: fresh pages; challenge and accept; two moves without a fault; fault on for its window while the players keep
 * playing; fault off; play on until `targetPlies` plies stand on both sides or `recoverMs` ran out; snapshot; leave.
 */
/** What a game of three people adds to a scenario (three-player.spec.ts). */
export interface MeshOptions {
  /** The guests on seat 1 (the lead guest) and seat 2; the host, player a, is on seat 0. Default b, c. A function decides after the pairing, from what the players are (their fingerprints). */
  guests?: [PlayerId, PlayerId] | ((rig: Rig) => [PlayerId, PlayerId]);
  /** The player that a one-sided fault hits. Default: the host. */
  victim?: PlayerId;
  /** Wait this long for all three sides to play (default 150 s); with `tolerateNoStart` a game that does not start is reported as it stands, not thrown. */
  startMs?: number;
  tolerateNoStart?: boolean;
  /** Runs once the pages are loaded and before the challenge: sets what the modified build of a player does (for example the glare). */
  setup?: (rig: Rig, note: (m: string) => void) => Promise<void>;
  /** Runs after the settled final state was taken and before the game is left: what the scenario does next (for example the game with the AI after a kill). Writes its facts. */
  epilogue?: (rig: Rig, note: (m: string) => void, facts: Record<string, string>, final: Snap[]) => Promise<void>;
}
export interface ScenarioOptions {
  targetPlies?: number;
  recoverMs?: number;
  ai?: AiGame;
  name?: string;
  mesh?: MeshOptions;
}

export async function runScenario(rig: Rig, fault: Fault | null, opts: ScenarioOptions = {}): Promise<Outcome> {
  const timeline: string[] = [];
  const t0 = Date.now();
  try {
    return await scenarioBody(rig, fault, opts, timeline, t0);
  } catch (e) {
    // a scenario that throws leaves its timeline and what both pages show, so that the cause can be read without a rerun
    const snaps = await Promise.allSettled(rig.players.map((p) => Promise.race([snap(p), sleep(10_000).then(() => Promise.reject(new Error('no answer within 10 s')))])));
    const dir = `/results/${rig.runId}`;
    mkdirSync(dir, { recursive: true });
    const name = opts.name ?? fault?.name ?? 'baseline';
    writeFileSync(`${dir}/${name}.error.json`, JSON.stringify({ scenario: name, error: String(e), timeline, players: snaps.map((x) => (x.status === 'fulfilled' ? x.value : { error: String(x.reason) })) }, null, 2));
    throw e;
  }
}

async function scenarioBody(rig: Rig, fault: Fault | null, opts: ScenarioOptions, timeline: string[], t0: number): Promise<Outcome> {
  const ai = opts.ai ?? null;
  const mesh = opts.mesh ?? null;
  const targetPlies = opts.targetPlies ?? (ai || mesh ? 12 : 8);
  const recoverMs = opts.recoverMs ?? 120_000;
  const name = opts.name ?? fault?.name ?? 'baseline';
  const note = (m: string): void => {
    timeline.push(`${((Date.now() - t0) / 1000).toFixed(1).padStart(6)} s  ${m}`);
  };
  const [pa, pb] = rig.players as [Player, Player];
  const byId = (id: PlayerId): Player => rig.players.find((p) => p.id === id)!;
  const guests = mesh ? (typeof mesh.guests === 'function' ? mesh.guests(rig) : (mesh.guests ?? ['b', 'c'])).map(byId) : [pb];
  const victim = mesh?.victim !== undefined ? byId(mesh.victim) : pa;
  const count = { played: 0 };
  await resetFaults(rig);
  await Promise.all(rig.players.map((p) => freshPage(p)));
  note(`${rig.players.length === 3 ? 'all three' : 'both'} pages loaded and online`);

  // the leftovers of an earlier scenario: a game that is still saved as running would block the challenge
  for (const p of rig.players) for (const r of await p.g!.listGames()) if (r.status === 'running') await p.g!.leave(r.id).catch(() => undefined);
  await mesh?.setup?.(rig, note);

  const seatsOf = ai ? ` of three, the guest on seat ${ai.guestSeat}, the AI (strength ${ai.strength}) on seat ${3 - ai.guestSeat}` : mesh ? ` of three people, ${guests[0]!.id.toUpperCase()} on seat 1 (lead guest) and ${guests[1]!.id.toUpperCase()} on seat 2` : ' of two';
  const challenge = (): Promise<unknown> => (mesh ? pa.g!.challengeMesh(pa.contacts[guests[0]!.id]!, pa.contacts[guests[1]!.id]!) : pa.g!.challenge(pa.contactId!, 0, ai ?? undefined));
  await until('A can challenge the guests (they are online)', 90_000, async () => (await challenge()) === 'sent', 2_000).catch(async () => {
    note(`challenge result: ${await challenge()}`);
    throw new Error('the challenge was not sent');
  });
  note(`challenge sent (a game${seatsOf})`);
  for (const g of guests) {
    await until(`${g.id.toUpperCase()} sees the challenge`, 60_000, async () => ((await g.g!.view()) as View).incoming.length > 0);
    await g.g!.answer(mesh ? g.contacts.a! : g.contactId!, true);
    note(`${g.id.toUpperCase()} accepted`);
  }
  const allPhase = async (phase: string): Promise<boolean> => (await Promise.all(rig.players.map(async (p) => ((await p.g!.view()) as View).game?.phase === phase))).every(Boolean);
  let started = true;
  if (mesh?.tolerateNoStart) {
    // the game may not start at all (a glare that the game layer cannot use); report what the sides show after `startMs`, or when every side ended
    const end = Date.now() + (mesh.startMs ?? 150_000);
    while (!(await allPhase('playing')) && !(await allPhase('over')) && Date.now() < end) await sleep(1_000);
    started = await allPhase('playing');
    if (!started) note(`the game did not start within ${Math.round(((mesh.startMs ?? 150_000) - Math.max(0, end - Date.now())) / 1000)} s: ${(await Promise.all(rig.players.map(async (p) => `${p.id.toUpperCase()} ${stateText((await p.g!.view()) as View)}`))).join(', ')}`);
  } else {
    await until('all sides play', mesh?.startMs ?? 150_000, async () => allPhase('playing'));
  }
  if (started) note(`all sides playing (${(await Promise.all(rig.players.map(async (p) => `${p.id.toUpperCase()} ${stateText((await p.g!.view()) as View)}`))).join(', ')})`);

  const live = (): Player[] => rig.players.filter((p) => !p.down);
  const lengths = async (): Promise<number[]> => Promise.all(live().map(async (p) => (await p.g!.history()).length));
  const agreeAt = (n: number) => async (): Promise<boolean> => {
    const hs = await Promise.all(live().map((p) => p.g!.history()));
    return hs.every((h) => h.length >= n) && hs.slice(1).every((h) => sameHistory(h, hs[0]!));
  };
  // a move that a player could not play is worth a line, once per distinct text: `playOne` rejects when the game layer refuses the move
  const seenErrors = new Set<string>();
  const noteErrors = (m: string): void => {
    if (m.includes('could not play') && !seenErrors.has(m.replace(/^\S+ /, ''))) {
      seenErrors.add(m.replace(/^\S+ /, ''));
      note(m);
    }
  };
  const drive = async (what: string, timeoutMs: number, done: () => Promise<boolean>): Promise<boolean> => {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      await playOneEach(rig, noteErrors, count);
      if (await done()) return true;
      await sleep(300);
    }
    note(`${what}: not done within ${Math.round(timeoutMs / 1000)} s (plies ${(await lengths()).join('/')})`);
    return false;
  };

  if (started) await drive('clean start', 60_000, agreeAt(2));
  if (started) note(`two plies agreed without a fault (plies ${(await lengths()).join('/')})`);

  let during: Snap[] | null = null;
  const facts: Record<string, string> = {};
  if (fault !== null) {
    const ctx: FaultContext = {
      toxi: rig.toxi,
      netem: Object.fromEntries(rig.players.map((p) => [p.id, p.netem])),
      pages: Object.fromEntries(rig.players.map((p) => [p.id, p.g!])),
      players: rig.players.map((p) => p.id),
      victim: victim.id,
      facts,
      log: note,
      contactOf: (of, peer) => byId(of).contacts[peer] ?? null,
      kill: async (id) => {
        const p = byId(id);
        p.down = true; // the controller plays no more for this player, and its page is gone with the container
        await stopPlayer(id);
        note(`${id}: container stopped (docker stop)`);
      },
      restart: async (id) => {
        const p = byId(id);
        await startPlayer(id);
        note(`${id}: container started (docker start), netem sidecar restarted`);
        // the browser comes back with the same profile: connect again, wait until the forwarders and the browser answer, load a fresh page and go online
        let again: Player | null = null;
        await until(`${id} answers on the DevTools port`, 120_000, async () => {
          try {
            again = await connectPersistentPlayer(id);
            return true;
          } catch {
            return false;
          }
        }, 1_000);
        p.browser = again!.browser;
        p.ctx = again!.ctx;
        p.page = null;
        p.netem = again!.netem;
        await until(`${id} netem agent answers`, 60_000, async () => (await p.netem.clear().then(() => true, () => false)), 1_000);
        ctx.pages[id] = await freshPage(p); // the proxy of the page that died with the container is replaced
        p.down = false;
        note(`${id}: page loaded and online again with the stored profile`);
      },
    };
    note(`fault ${fault.name} on for ${fault.windowMs / 1000} s${mesh ? ` (victim ${victim.id.toUpperCase()})` : ''}: ${fault.meaning}`);
    // `start` may take time (a fault that clicks and waits): the players keep playing meanwhile
    const started = fault.start(ctx);
    try {
      await Promise.all([started, drive('during the fault', fault.windowMs, async () => false)]); // plays for the whole window
    } finally {
      await started.catch(() => undefined);
      await fault.stop(ctx);
    }
    note(`fault ${fault.name} off (plies ${(await lengths()).join('/')})`);
    during = await Promise.all(live().map(snap));
  }

  // a game that is over on both sides cannot recover: stop waiting
  const bothOver = async (): Promise<boolean> => (await Promise.all(rig.players.map(async (p) => ((await p.g!.view()) as View).game?.phase === 'over'))).every(Boolean);
  const ok = await drive('recovery', started ? recoverMs : 0, async () => (await agreeAt(targetPlies)()) || (await bothOver()));
  note((await bothOver()) ? 'the game is over on both sides' : ok ? `${targetPlies} plies agreed on both sides` : 'the sides did not reach the target');
  // one more look after a quiet second, so that a state that is about to change is not mistaken for the final one
  await sleep(1_000);
  if (ai || mesh) {
    // The AI moves on its own after the drivers stop, and a message sent just before the fault ended can still be in a TCP retransmit timer. So wait until both sides are over,
    // or calm with equal histories for 2 s, for at most 20 s; a state that does not settle in that time is what the verdict then reports.
    const t1 = Date.now();
    let since = 0;
    for (;;) {
      const [v, h] = await Promise.all([Promise.all(rig.players.map(async (p) => (await p.g!.view()) as View)), Promise.all(rig.players.map((p) => p.g!.history()))]);
      // a player whose page shows no game (killed, not resumed) does not count
      const inGame = v.map((x, i) => [x, h[i]!] as const).filter(([x]) => x.game !== null);
      // in a game of three people a pause (every player in a game waits at a seat that nobody plays) is a settled state too
      const paused = mesh !== null && inGame.every(([x]) => x.game?.phase === 'waiting-for-opponent') && inGame.slice(1).every(([, x]) => sameHistory(x, inGame[0]![1]));
      const settled = paused || inGame.every(([x]) => x.game?.phase === 'over') || (inGame.every(([x]) => calm(x)) && inGame.slice(1).every(([, x]) => sameHistory(x, inGame[0]![1])));
      if (settled) since = since === 0 ? Date.now() : since;
      else since = 0;
      if (since !== 0 && Date.now() - since >= 2_000) break;
      if (Date.now() - t1 > 20_000) {
        note(`the sides did not settle within 20 s (plies ${h.map((x) => x.length).join('/')})`);
        break;
      }
      await sleep(250);
    }
    note(`settled after ${((Date.now() - t1) / 1000).toFixed(1)} s`);
  }
  const final = await Promise.all(rig.players.map(snap));
  for (const p of rig.players) note(`final ${p.id}: ${final.find((s) => s.player === p.id)!.state}`);
  const verdict = classify(final, targetPlies);
  note(`verdict: ${verdict.class} (${verdict.detail})`);
  note(`moves played by the players: ${count.played}; histories hold ${final.map((f) => f.history.length).join(' and ')}`);
  const sent = Object.fromEntries(await Promise.all(rig.players.map(async (p) => [p.id, await p.g!.stats()] as const)));
  note(`messages sent: ${Object.entries(sent).map(([id, x]) => `${id} ${x.sent} (${x.copies} copies)`).join(', ')}`);

  await mesh?.epilogue?.(rig, note, facts, final);
  const restart = fault?.proves === 'desync-restart' || fault?.proves === 'ai-forgery' ? await restartFromCommon(rig, final, Number(facts.forgedPly), note, count, fault.proves === 'ai-forgery') : null;

  for (const p of mesh ? rig.players : [pa]) await p.g!.leave().catch(() => undefined); // in a game of three people one LEAVE ends the game of all; the others only clear a stored game
  await sleep(500);
  // the AI seat owns every ply whose number is the seat modulo three (spec, "Seat binding": the seat of a ply is the ply modulo the player count)
  const aiSeat = ai ? ((3 - ai.guestSeat) as Seat) : null;
  const aiMovesIn = (h: number[]): number => h.filter((_, ply) => ply % 3 === aiSeat).length;
  const aiStats = Object.fromEntries(await Promise.all(rig.players.map(async (p) => [p.id, await p.g!.aiStats()] as const)));
  if (ai) note(`AI driver: ${Object.entries(aiStats).map(([id, x]) => `${id} asked ${x.asked}, answered ${x.answered}`).join('; ')}; the histories hold ${final.map((f) => aiMovesIn(f.history)).join(' and ')} AI moves`);
  const outcome: Outcome = {
    scenario: name, fault: fault?.name ?? null, ai: ai && aiSeat !== null ? { ...ai, aiSeat, aiMoves: aiMovesIn(final[0]!.history) } : null,
    mesh: mesh ? { guests: [guests[0]!.id, guests[1]!.id], victim: victim.id } : null, aiStats,
    targetPlies, timeline, facts, played: count.played, sent, restart, during, final, verdict,
  };
  const dir = `/results/${rig.runId}`;
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}/${name}.json`, JSON.stringify(outcome, null, 2));
  return outcome;
}
