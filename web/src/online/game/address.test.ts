/**
 * The address of a saved game (UI spec, gap G11, criteria 48 and 78; the game spec, "Retention of saved games", "The link of a saved game"; owner decision R4).
 * Oracle: the grammar `#g=v1.<moves>[&j=long][&p=3][&c=pass|open][&t=5]` with no `h`, `l`, `s`, `r` and no name or ID; the moves [1 to 2, 120 to 0] are the SYNC example of the game spec
 * (bytes 02 0B C0 00, base64url `AgvAAA`), written by hand. The module rule of G11: `address.ts` imports only `web/src/app/game-url.ts` and `web/src/game/variant.ts` at run time,
 * so that the local tier can build the link of a finished game without `runner.ts` and `index.ts` (the network tier).
 * Contribution: `gameAddress` of `address.ts` (the move of G11), and the import closure of that module.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { gameAddress } from './address';
import { gameAddress as reExported } from './index';
import type { OnlineGameRecord } from './types.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(HERE, '../..');
const MOVES = 'AgvAAA'; // [1 to 2, 120 to 0]

const record = (over: Partial<OnlineGameRecord> = {}): Pick<OnlineGameRecord, 'moves' | 'variant'> & { players?: 2 | 3 } => ({
  moves: MOVES,
  variant: { jump: 'adjacent', rows: 4, camps: 'closed' },
  ...over,
});

describe('gameAddress (criterion 48: moves and variant only)', () => {
  it.each<[string, Partial<OnlineGameRecord>, string]>([
    ['the default variant', {}, '#g=v1.AgvAAA'],
    ['long hops', { variant: { jump: 'long', rows: 4, camps: 'closed' } }, '#g=v1.AgvAAA&j=long'],
    ['pass-through corners', { variant: { jump: 'adjacent', rows: 4, camps: 'pass-through' } }, '#g=v1.AgvAAA&c=pass'],
    ['open corners', { variant: { jump: 'adjacent', rows: 4, camps: 'open' } }, '#g=v1.AgvAAA&c=open'],
    ['five rows', { variant: { jump: 'adjacent', rows: 5, camps: 'closed' } }, '#g=v1.AgvAAA&t=5'],
    ['everything', { variant: { jump: 'long', rows: 5, camps: 'pass-through' } }, '#g=v1.AgvAAA&j=long&c=pass&t=5'],
    ['a game of three', { players: 3 }, '#g=v1.AgvAAA&p=3'],
    ['no move', { moves: '' }, '#g=v1.'],
  ])('writes %s', (_n, over, expected) => {
    expect(gameAddress(record(over))).toBe(expected);
  });
  it('is the same function that index.ts re-exports, so the callers of P5 stay as they are', () => {
    expect(reExported).toBe(gameAddress);
  });
  // criterion 78: no contact ID, name or game ID in the address
  it('holds no marker of a contact ID, a label, a seat name or the game ID (criterion 78)', () => {
    const marked = {
      ...record(),
      id: 'MARKER-GAME-ID',
      contactIds: ['MARKER-CONTACT-ID'],
      seats: [{ kind: 'local' }, { kind: 'contact', contactId: 'MARKER-CONTACT-ID', label: 'MARKER-LABEL' }],
      help: 'MARKER-HELP',
    };
    expect(gameAddress(marked)).not.toMatch(/MARKER/);
    expect(gameAddress(marked)).toBe('#g=v1.AgvAAA');
  });
});

/** The modules that `file` imports at run time (`import type` and `export type` excluded), as absolute paths of existing sources. */
function runtimeImports(file: string): string[] {
  const text = readFileSync(file, 'utf8');
  const out: string[] = [];
  for (const m of text.matchAll(/(?:^|\n)\s*(?:import|export)(\s+type)?\s[^;]*?from\s*(['"])(.+?)\2/g)) {
    if (m[1] !== undefined) continue;
    const spec = m[3]!;
    if (!spec.startsWith('.')) continue;
    const base = resolve(dirname(file), spec);
    for (const ext of ['', '.ts', '.tsx', '/index.ts']) {
      try {
        readFileSync(base + ext);
        out.push(base + ext);
        break;
      } catch {
        // try the next spelling
      }
    }
  }
  return out;
}
function closure(entry: string): string[] {
  const seen = new Set<string>();
  const todo = [entry];
  while (todo.length) {
    const f = todo.pop()!;
    if (seen.has(f)) continue;
    seen.add(f);
    todo.push(...runtimeImports(f));
  }
  return [...seen].map((f) => f.slice(SRC.length + 1)).sort();
}

describe('the import closure of address.ts (gap G11, criterion 48)', () => {
  const files = closure(resolve(HERE, 'address.ts'));
  it('holds neither runner.ts nor index.ts of the game, nor anything of the transport', () => {
    expect(files).not.toContain('online/game/runner.ts');
    expect(files).not.toContain('online/game/index.ts');
    expect(files.filter((f) => f.startsWith('online/transport/'))).toEqual([]);
  });
  it('stays inside web/src/app/game-url.ts, web/src/game/ and the pure modules they import', () => {
    expect(files.filter((f) => f.startsWith('online/'))).toEqual(['online/game/address.ts']);
  });
  it('detects a runtime import of index.ts (the planted violation shows the test can fail)', () => {
    const planted = closure(resolve(HERE, 'index.ts'));
    expect(planted).toContain('online/game/runner.ts');
  });
});
