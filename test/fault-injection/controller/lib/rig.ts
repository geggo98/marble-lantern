/**
 * The rig of the controller: connects to the Playwright servers of the player containers, pairs the players with the SAS codes, plays a game while a
 * fault is on, and classifies what the two sides show afterwards.
 *
 * Origin: the pairing steps follow web/e2e/online-transport.spec.ts (create invite, answer, compare the six-digit codes, enter them crosswise); the
 * states checked afterwards are the phases of `GameView` (web/src/online/game/types.ts) and the rules of docs/plans/2026-12-10-online-game.spec.md.
 * Rationale: the verdict is computed from what both sides report after the fault, never from what the code under test would compute.
 * Limits: Chromium on Linux only; two players; the engine is the fake engine of the harness page.
 */
import { chromium, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import type { Harness } from '../../harness/game.ts';
import { Netem, Toxi, type PlayerId } from './clients.ts';
import type { Fault, FaultContext } from './faults.ts';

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
  contactId: string | null;
  netem: Netem;
  console: string[];
}

export async function connectPlayer(id: PlayerId): Promise<Player> {
  const browser = await chromium.connect(`ws://player-${id}:3000/`, { timeout: 60_000 });
  const ctx = await browser.newContext();
  return { id, browser, ctx, page: null, g: null, contactId: null, netem: new Netem(`player-${id}`), console: [] };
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
  await p.g.boot(SIGNAL_URL);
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

/** Pairing through the mailbox with the SAS codes, as web/e2e/online-transport.spec.ts does it; the codes are read from the other page, never computed. */
export async function pair(a: Player, b: Player): Promise<void> {
  const [ga, gb] = [await freshPage(a), await freshPage(b)];
  const { id, link } = await ga.createInvite('Bea');
  if ((await gb.answerInvite(link, 'Anna')) !== id) throw new Error('the invite ID of B differs from that of A');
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
  a.contactId = (await ga.contacts())[0]!.id;
  b.contactId = (await gb.contacts())[0]!.id;
  await Promise.all([ga.stopPairing(), gb.stopPairing()]);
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
export interface Outcome {
  scenario: string;
  fault: string | null;
  targetPlies: number;
  timeline: string[];
  /** What the fault measured while it ran. */
  facts: Record<string, string>;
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
  if (g.phase === 'playing') return `playing(${g.turn},${g.path}${g.interrupted ? ',interrupted' : ''}${g.unconfirmed ? ',unconfirmed' : ''})`;
  if (g.phase === 'over') return `over(${g.reason}${g.detail ? `/${g.detail}` : ''})`;
  if (g.phase === 'waiting-for-opponent') return `waiting-for-opponent(${g.cause})`;
  return String(g.phase);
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
  const [a, b] = s as [Snap, Snap];
  const equalHistories = sameHistory(a.history, b.history);
  const calmBoth = calm(a.view) && calm(b.view);
  const silentDivergence = !equalHistories && calmBoth;
  const recovered = equalHistories && calmBoth && a.history.length >= target;
  const detail = `A ${a.state}, ${a.history.length} plies; B ${b.state}, ${b.history.length} plies; histories ${equalHistories ? 'equal' : 'differ'}`;
  if (recovered) return { equalHistories, silentDivergence, recovered, class: 'recovered', detail };
  if (silentDivergence) return { equalHistories, silentDivergence, recovered, class: 'silent-divergence', detail };
  // the histories are equal but short, or a side shows a documented non-calm state
  if (!calmBoth) return { equalHistories, silentDivergence, recovered, class: 'documented-state', detail };
  return { equalHistories, silentDivergence, recovered, class: 'stuck-calm', detail };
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

async function playOneEach(rig: Rig, note: (m: string) => void): Promise<void> {
  await Promise.all(
    rig.players.map(async (p) => {
      try {
        const m = await p.g!.playOne();
        if (m !== null) note(`${p.id} played ${m}`);
      } catch (e) {
        note(`${p.id} could not play: ${String(e).slice(0, 160)}`);
      }
    }),
  );
}

/**
 * One game with one fault (or none). Steps: fresh pages; challenge and accept; two moves without a fault; fault on for its window while the players keep
 * playing; fault off; play on until `targetPlies` plies stand on both sides or `recoverMs` ran out; snapshot; leave.
 */
export async function runScenario(rig: Rig, fault: Fault | null, opts: { targetPlies?: number; recoverMs?: number } = {}): Promise<Outcome> {
  const targetPlies = opts.targetPlies ?? 8;
  const recoverMs = opts.recoverMs ?? 120_000;
  const name = fault?.name ?? 'baseline';
  const t0 = Date.now();
  const timeline: string[] = [];
  const note = (m: string): void => {
    timeline.push(`${((Date.now() - t0) / 1000).toFixed(1).padStart(6)} s  ${m}`);
  };
  const [pa, pb] = rig.players as [Player, Player];
  await resetFaults(rig);
  await Promise.all(rig.players.map((p) => freshPage(p)));
  note('both pages loaded and online');

  // the leftovers of an earlier scenario: a game that is still saved as running would block the challenge
  for (const p of rig.players) for (const r of await p.g!.listGames()) if (r.status === 'running') await p.g!.leave(r.id).catch(() => undefined);

  await until('A can challenge B (B is online)', 90_000, async () => (await pa.g!.challenge(pa.contactId!, 0)) === 'sent', 2_000).catch(async () => {
    note(`challenge result: ${await pa.g!.challenge(pa.contactId!, 0)}`);
    throw new Error('the challenge was not sent');
  });
  note('challenge sent');
  await until('B sees the challenge', 60_000, async () => ((await pb.g!.view()) as View).incoming.length > 0);
  await pb.g!.answer(pb.contactId!, true);
  note('B accepted');
  await until('both sides play', 150_000, async () => {
    const v = await Promise.all(rig.players.map(async (p) => (await p.g!.view()) as View));
    return v.every((x) => x.game?.phase === 'playing');
  });
  note(`both sides playing (A ${stateText((await pa.g!.view()) as View)}, B ${stateText((await pb.g!.view()) as View)})`);

  const lengths = async (): Promise<number[]> => Promise.all(rig.players.map(async (p) => (await p.g!.history()).length));
  const agreeAt = (n: number) => async (): Promise<boolean> => {
    const hs = await Promise.all(rig.players.map((p) => p.g!.history()));
    return hs.every((h) => h.length >= n) && hs.slice(1).every((h) => sameHistory(h, hs[0]!));
  };
  const drive = async (what: string, timeoutMs: number, done: () => Promise<boolean>): Promise<boolean> => {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      await playOneEach(rig, () => undefined);
      if (await done()) return true;
      await sleep(300);
    }
    note(`${what}: not done within ${Math.round(timeoutMs / 1000)} s (plies ${(await lengths()).join('/')})`);
    return false;
  };

  await drive('clean start', 60_000, agreeAt(2));
  note(`two plies agreed without a fault (plies ${(await lengths()).join('/')})`);

  let during: Snap[] | null = null;
  const facts: Record<string, string> = {};
  if (fault !== null) {
    const ctx: FaultContext = {
      toxi: rig.toxi,
      netem: Object.fromEntries(rig.players.map((p) => [p.id, p.netem])),
      pages: Object.fromEntries(rig.players.map((p) => [p.id, p.g!])),
      players: rig.players.map((p) => p.id),
      victim: pa.id,
      facts,
      log: note,
    };
    note(`fault ${fault.name} on for ${fault.windowMs / 1000} s: ${fault.meaning}`);
    // `start` may take time (a fault that clicks and waits): the players keep playing meanwhile
    const started = fault.start(ctx);
    try {
      await Promise.all([started, drive('during the fault', fault.windowMs, async () => false)]); // plays for the whole window
    } finally {
      await started.catch(() => undefined);
      await fault.stop(ctx);
    }
    note(`fault ${fault.name} off (plies ${(await lengths()).join('/')})`);
    during = await Promise.all(rig.players.map(snap));
  }

  // a game that is over on both sides cannot recover: stop waiting
  const bothOver = async (): Promise<boolean> => (await Promise.all(rig.players.map(async (p) => ((await p.g!.view()) as View).game?.phase === 'over'))).every(Boolean);
  const ok = await drive('recovery', recoverMs, async () => (await agreeAt(targetPlies)()) || (await bothOver()));
  note((await bothOver()) ? 'the game is over on both sides' : ok ? `${targetPlies} plies agreed on both sides` : 'the sides did not reach the target');
  // one more look after a quiet second, so that a state that is about to change is not mistaken for the final one
  await sleep(1_000);
  const final = await Promise.all(rig.players.map(snap));
  for (const p of rig.players) note(`final ${p.id}: ${final.find((s) => s.player === p.id)!.state}`);
  const verdict = classify(final, targetPlies);
  note(`verdict: ${verdict.class} (${verdict.detail})`);

  await pa.g!.leave().catch(() => undefined);
  await sleep(500);
  const outcome: Outcome = { scenario: name, fault: fault?.name ?? null, targetPlies, timeline, facts, during, final, verdict };
  const dir = `/results/${rig.runId}`;
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}/${name}.json`, JSON.stringify(outcome, null, 2));
  return outcome;
}
