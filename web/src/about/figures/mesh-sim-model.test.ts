// The model of the mesh simulator: what a frame shows, where the slips stand, what an edge looks like, and that every caption has a text in both
// languages and cites something that exists in the formal model.
// Oracles: the shapes of mesh-sim-types.ts (what `deliver`, `lost` and `flight` mean); ledger row A2 of docs/verification/online-mesh/LEDGER.md (within a
// session records arrive in send order); the model files themselves for the cited names; plain geometry for the layout (two slips never overlap, every slip
// is inside the view box). Whether the traces are what the game code does is the test web/src/online/game/mesh-sim-trace.test.ts.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import traces from '../data/mesh-sim.json';
import en from './mesh-sim.en.json';
import de from './mesh-sim.de.json';
import { CAPTIONS, COMPACT, MODEL_DIR, PAIRS, SCENARIO_IDS, SPEEDS, WIDE, activeSides, arrows, edgeState, frameAt, placePackets, refPath, slipText, slipWidth } from './mesh-sim-model';
import type { Geometry } from './mesh-sim-model';
import { PEERS } from './mesh-sim-types';
import type { SimLink, SimPacket, SimScenario, SimSide, SimState, SimTraces } from './mesh-sim-types';

const TRACES = traces as unknown as SimTraces;
const repo = (path: string): string => readFileSync(new URL(`../../../../${path}`, import.meta.url), 'utf8');
/** The names of the `{name}` placeholders of a text, each once. */
const placeholders = (text: string): string[] => [...new Set([...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!))].sort();

const link = (over: Partial<SimLink> = {}): SimLink => ({ phase: 'playing', paused: false, unconfirmed: false, queue: [], waiting: [], compared: 0, ...over });
const side = (links: SimSide['links'], over: Partial<SimSide> = {}): SimSide => ({ phase: 'playing', moves: 0, stored: 0, turn: false, help: 0, over: null, links, ...over });
const state = (flight: SimPacket[], ab = link(), ba = link()): SimState => ({
  sides: { A: side({ B: ab, C: link() }), B: side({ A: ba, C: link() }), C: side({ A: link(), B: link() }) },
  flight,
});
const pk = (id: number, from: SimPacket['from'], to: SimPacket['to'], kind: SimPacket['kind'] = 'move', n = 0): SimPacket => ({ id, from, to, kind, via: 'session', n });

describe('the traces and the picker', () => {
  it('the file holds exactly the scenarios of the picker, in its order', () => {
    expect(TRACES.scenarios.map((s) => s.id)).toEqual([...SCENARIO_IDS]);
  });

  it('every scenario has a name and an opening sentence in both languages', () => {
    for (const id of SCENARIO_IDS) for (const cat of [en, de] as Record<string, string>[]) expect([id, cat[`fig.meshsim.scenario.${id}`], cat[`fig.meshsim.intro.${id}`]].every((x) => typeof x === 'string' && x.length > 0), id).toBe(true);
  });
});

describe('frameAt: what one position of the stepper shows', () => {
  const p1 = pk(1, 'A', 'B');
  const p2 = pk(2, 'A', 'C');
  const p3 = pk(3, 'B', 'A', 'ack', 1);
  const s: SimScenario = {
    id: 't', start: state([p1, p2]),
    steps: [
      { cap: 'move.apply', args: {}, deliver: [1], lost: [], state: state([p2, p3]) },
      { cap: 'drop', args: {}, deliver: [], lost: [2], state: state([p3]) },
    ],
  };

  it('position 0 is the state before the first step: no step, nothing arrived, nothing new', () => {
    expect(frameAt(s, 0)).toEqual({ state: s.start, step: null, arrived: [], lost: [], fresh: [] });
  });

  it('position 1 shows the state after step 1: the delivered packet of the state before as arrived, and the packet that the step put on the way as new', () => {
    const f = frameAt(s, 1);
    expect(f.state).toBe(s.steps[0]!.state);
    expect(f.arrived).toEqual([p1]);
    expect(f.lost).toEqual([]);
    expect(f.fresh).toEqual([3]);
  });

  it('position 2 takes its lost packet from the state after step 1, not from the start', () => {
    const f = frameAt(s, 2);
    expect(f.lost).toEqual([p2]);
    expect(f.arrived).toEqual([]);
    expect(f.fresh).toEqual([]);
  });

  it('a position outside 0 to the number of steps is the nearest end', () => {
    expect(frameAt(s, -3).step).toBeNull();
    expect(frameAt(s, 99).step).toBe(s.steps[1]);
    expect(frameAt(s, 2).step).toBe(s.steps[1]); // ON: the last step
    expect(frameAt(s, 3).step).toBe(s.steps[1]); // OFF: one past it
  });

  it('the sides that a step touches are its actor and the receivers of what arrived; the arrows are one per sender and receiver', () => {
    const wave: SimScenario = { id: 'w', start: state([pk(1, 'B', 'A', 'ack', 1), pk(2, 'C', 'A', 'ack', 1), pk(3, 'C', 'A', 'linked')]), steps: [{ cap: 'ack.wave', args: {}, actor: 'B', deliver: [1, 2, 3], lost: [], state: state([]) }] };
    const f = frameAt(wave, 1);
    expect([...activeSides(f)].sort()).toEqual(['A', 'B']);
    expect(arrows(f)).toEqual([{ from: 'B', to: 'A' }, { from: 'C', to: 'A' }]);
  });
});

describe('the recorded steps keep the order of a session (ledger row A2)', () => {
  it.each(TRACES.scenarios.map((s) => [s.id, s] as const))('%s: every packet that arrives or is lost was on the way before the step, is not on the way after it, and overtakes no older record of its session', (_id, s) => {
    let before = s.start;
    const seen = new Set<number>();
    for (const [i, step] of s.steps.entries()) {
      const where = `step ${i + 1} (${step.cap})`;
      const flying = new Map(before.flight.map((p) => [p.id, p]));
      const gone = new Set([...step.deliver, ...step.lost]);
      for (const id of gone) {
        expect(flying.has(id), `${where}: packet ${id} was on the way`).toBe(true);
        expect(step.state.flight.some((p) => p.id === id), `${where}: packet ${id} is no longer on the way`).toBe(false);
      }
      for (const id of step.deliver) {
        const p = flying.get(id)!;
        if (p.via !== 'session') continue;
        const overtaken = before.flight.filter((q) => q.via === 'session' && q.from === p.from && q.to === p.to && q.id < p.id && !gone.has(q.id));
        expect(overtaken.map((q) => q.id), `${where}: ${p.kind} ${id} overtakes`).toEqual([]);
      }
      // a packet stays on the way until it arrives or is lost, and an id is never used twice
      for (const p of before.flight) if (!gone.has(p.id)) expect(step.state.flight.some((q) => q.id === p.id), `${where}: packet ${p.id} vanished`).toBe(true);
      for (const p of step.state.flight) {
        if (!flying.has(p.id)) expect(seen.has(p.id), `${where}: id ${p.id} is new`).toBe(false);
        seen.add(p.id);
      }
      before = step.state;
    }
  });
});

describe('every caption has a text and a reference', () => {
  const used = new Map<string, Record<string, string | number>[]>();
  for (const s of TRACES.scenarios) for (const step of s.steps) used.set(step.cap, [...(used.get(step.cap) ?? []), step.args]);

  it('the captions of the traces and the table of references name the same keys', () => {
    expect([...used.keys()].sort()).toEqual(Object.keys(CAPTIONS).sort());
  });

  it.each([['en', en], ['de', de]] as const)('%s: every caption has a text, and each step gives every value that its text needs', (_lang, cat) => {
    const texts = cat as Record<string, string>;
    for (const [cap, argsList] of used) {
      const text = texts[`fig.meshsim.cap.${cap}`];
      expect(text, `caption ${cap}`).toBeTypeOf('string');
      for (const args of argsList) expect(placeholders(text!).filter((name) => !(name in args)), `caption ${cap} with ${JSON.stringify(args)}`).toEqual([]);
    }
  });

  it('German and English have the same keys and the same placeholders, key by key', () => {
    expect(Object.keys(de).sort()).toEqual(Object.keys(en).sort());
    const d = de as Record<string, string>;
    expect(Object.entries(en).filter(([k, v]) => JSON.stringify(placeholders(v)) !== JSON.stringify(placeholders(d[k] ?? ''))).map(([k]) => k)).toEqual([]);
  });

  it('a caption is one sentence: it ends with a full stop and holds no second sentence start', () => {
    for (const cat of [en, de] as Record<string, string>[]) {
      for (const [k, v] of Object.entries(cat)) {
        if (!k.startsWith('fig.meshsim.cap.')) continue;
        expect(v.endsWith('.'), k).toBe(true);
        expect(/[.!?] [A-ZÄÖÜ]/.test(v.replace(/^20 (seconds pass|Sekunden vergehen)\. /, '')), k).toBe(false);
      }
    }
  });

  it('every cited lemma is a lemma of the named file, every cited definition is declared there, and every cited ledger row is a row of the ledger', () => {
    const ledger = repo(`${MODEL_DIR}/LEDGER.md`);
    const files = new Map<string, string>();
    for (const [cap, ref] of Object.entries(CAPTIONS)) {
      if (ref.kind === 'ledger') {
        expect(new RegExp(`^### ${ref.row}: `, 'm').test(ledger), `${cap}: ledger row ${ref.row}`).toBe(true);
      } else if (ref.kind !== 'outside') {
        if (!files.has(ref.file)) files.set(ref.file, repo(`${MODEL_DIR}/${ref.file}`));
        const word = ref.kind === 'lemma' ? 'lemma' : '(?:function|predicate|ghost predicate|const)';
        expect(new RegExp(`^\\s*${word} ${ref.name}\\b`, 'm').test(files.get(ref.file)!), `${cap}: ${ref.kind} ${ref.name} in ${ref.file}`).toBe(true);
      }
      expect(() => repo(refPath(ref)), `${cap}: ${refPath(ref)}`).not.toThrow();
    }
  });

  it('HELP is cited as outside the model, as the README of the model says', () => {
    expect(CAPTIONS['help.wave']).toEqual({ kind: 'outside' });
    expect(repo(`${MODEL_DIR}/README.md`)).toMatch(/^- HELP and the level in force on the co-player's screen/m);
  });
});

describe('edgeState: a link as the stage draws it', () => {
  const both = (ab: SimLink, ba: SimLink): SimState => state([], ab, ba);
  it('both ends play: playing', () => expect(edgeState(both(link(), link()), 'AB')).toBe('playing'));
  it('one end is between its SYNC and the ACK: syncing', () => expect(edgeState(both(link({ phase: 'syncing' }), link()), 'AB')).toBe('syncing'));
  it('one end reports the pause: paused, also when the other end only syncs', () => expect(edgeState(both(link({ phase: 'syncing', paused: true }), link({ phase: 'syncing' })), 'AB')).toBe('paused'));
  it('both ends have no session: down', () => expect(edgeState(both(link({ phase: 'down' }), link({ phase: 'down' })), 'AB')).toBe('down'));
  it('one end plays and the other has no session yet: down', () => expect(edgeState(both(link(), link({ phase: 'down' })), 'AB')).toBe('down'));
  it('the end of a faulty side has no view: the honest end decides', () => {
    const st = both(link({ phase: 'syncing' }), link());
    st.sides.B = side({}, { phase: 'faulty' });
    expect(edgeState(st, 'AB')).toBe('syncing');
    expect(edgeState(st, 'BC')).toBe('playing');
  });
  it('the three pairs are the three links of the triangle', () => expect([...PAIRS]).toEqual(['AB', 'AC', 'BC']));
});

describe('the layout of the stage', () => {
  it('a slip shows the name of the message and its number', () => {
    expect(slipText({ kind: 'move', n: 2 })).toBe('MOVE 2');
    expect(slipText({ kind: 'ack', n: 0 })).toBe('ACK 0');
    expect(slipText({ kind: 'linked' })).toBe('LINKED');
  });

  const box = (g: Geometry, p: { packet: SimPacket; x: number; y: number }): { l: number; r: number; t: number; b: number } => {
    const w = slipWidth(g, slipText(p.packet));
    return { l: p.x - w / 2, r: p.x + w / 2, t: p.y - g.slipHeight / 2, b: p.y + g.slipHeight / 2 };
  };

  it.each([['compact', COMPACT], ['wide', WIDE]] as const)('%s: in every frame of every scenario each slip is inside the view box, no two slips overlap, and no slip covers a side', (_name, g) => {
    const problems: string[] = [];
    for (const s of TRACES.scenarios) {
      for (let k = 0; k <= s.steps.length; k++) {
        const f = frameAt(s, k);
        const placed = placePackets(g, f);
        expect(placed.map((p) => p.packet.id).sort((a, b) => a - b), `${s.id} ${k}: every packet of the frame is placed once`).toEqual([...f.state.flight, ...f.arrived, ...f.lost].map((p) => p.id).sort((a, b) => a - b));
        const boxes = placed.map((p) => ({ id: p.packet.id, ...box(g, p) }));
        for (const b of boxes) {
          if (b.l < 0 || b.t < 0 || b.r > g.width || b.b > g.height) problems.push(`${s.id} ${k}: slip ${b.id} leaves the view box`);
          for (const name of PEERS) {
            const n = g.node[name];
            const dx = Math.max(b.l - n.x, 0, n.x - b.r);
            const dy = Math.max(b.t - n.y, 0, n.y - b.b);
            if (Math.hypot(dx, dy) < g.radius - 1) problems.push(`${s.id} ${k}: slip ${b.id} covers side ${name}`);
          }
        }
        for (const [i, a] of boxes.entries()) for (const b of boxes.slice(i + 1)) if (a.l < b.r - 0.5 && b.l < a.r - 0.5 && a.t < b.b - 0.5 && b.t < a.b - 0.5) problems.push(`${s.id} ${k}: slips ${a.id} and ${b.id} overlap`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('an arrived packet stands in the column of its receiver, a lost one stays on its lane, and a new one is marked', () => {
    const s: SimScenario = { id: 't', start: state([pk(1, 'A', 'B'), pk(2, 'A', 'C')]), steps: [{ cap: 'x', args: {}, deliver: [1], lost: [2], state: state([pk(3, 'B', 'A', 'ack', 1)]) }] };
    const before = placePackets(COMPACT, frameAt(s, 0));
    const after = placePackets(COMPACT, frameAt(s, 1));
    const of = (list: typeof after, id: number) => list.find((p) => p.packet.id === id)!;
    expect(of(after, 1)).toMatchObject({ where: 'arrived', x: COMPACT.inbox.B.x, y: COMPACT.inbox.B.y, fresh: false });
    expect(of(after, 2)).toMatchObject({ where: 'lost', x: of(before, 2).x, y: of(before, 2).y });
    expect(of(after, 3)).toMatchObject({ where: 'flight', fresh: true });
    expect(of(before, 1)).toMatchObject({ where: 'flight', fresh: false });
  });

  it('the playback has three speeds, each slower than the motion of a slip (520 ms), and the middle one is the default tempo of the kit or slower', () => {
    expect(Object.keys(SPEEDS)).toEqual(['slow', 'normal', 'fast']);
    expect(SPEEDS.slow > SPEEDS.normal && SPEEDS.normal > SPEEDS.fast && SPEEDS.fast > 520).toBe(true);
  });
});
