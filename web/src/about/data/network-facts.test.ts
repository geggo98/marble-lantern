// Topic 8 (network) rests on data/network-facts.json: every number and date in its catalogs cites a line of a repository document.
// The test reads each cited line and checks that it holds the needle and the value, so that a document that moves its lines or changes a
// number fails here. It also checks the other direction: every {n:} value and every date of both catalogs has a row, and a catalog holds no
// bare number outside markup, code and identifiers such as P1 or A18. So a number cannot enter the page without a source.
// Oracle: the documents themselves (docs/online-mode.md, the specs, the model's README.md and LEDGER.md); no expected value comes from code.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import data from './network-facts.json';
import en from '../i18n/en/network.json';
import de from '../i18n/de/network.json';
import { SCENARIO_IDS } from '../figures/mesh-sim-model';

interface Row {
  id: string;
  value?: number;
  date?: string;
  needle: string;
  source: { doc: string; line: number };
}

const REPO = fileURLToPath(new URL('../../../../', import.meta.url));
const rows = data.rows as Row[];
const lineOf = (doc: string, line: number): string => readFileSync(`${REPO}${doc}`, 'utf8').split('\n')[line - 1] ?? '';
const CATALOGS: Record<'en' | 'de', Record<string, string>> = { en, de };

/** The {n:} values of a catalog, with the key that holds each. */
const numbers = (c: Record<string, string>): { key: string; value: number }[] =>
  Object.entries(c).flatMap(([key, text]) => [...text.matchAll(/\{n:(?<v>[^{}|]+)\}/g)].map((m) => ({ key, value: Number(m.groups!['v']) })));

/** The text a reader sees as prose: without {…} tokens (a source chip may name a dated file) and without `code`. */
const prose = (text: string): string => text.replace(/`[^`]*`/g, ' ').replace(/\{[a-z]+:[^{}]*\}/g, ' ');

/** ISO dates in the prose of a catalog, with the key that holds each. */
const dates = (c: Record<string, string>): { key: string; date: string }[] =>
  Object.entries(c).flatMap(([key, text]) => [...prose(text).matchAll(/\b\d{4}-\d{2}-\d{2}\b/g)].map((m) => ({ key, date: m[0] })));

/** Digits that a reader sees and no row backs: everything outside {…} tokens and `code`, minus identifiers (P1, A18, F1) and ISO dates. */
const bareDigits = (text: string): string[] =>
  (prose(text)
    .replace(/\b\d{4}-\d{2}-\d{2}\b/g, ' ')
    .replace(/\b[A-Z]{1,2}\d+\b/g, ' ')
    .match(/\d+/g) ?? []);

describe('network-facts.json', () => {
  describe.each(rows.map((r) => [`${r.id} (${r.source.doc}:${r.source.line})`, r] as const))('%s', (_name, r) => {
    it('cites a line of the repository that holds the needle', () => {
      const text = lineOf(r.source.doc, r.source.line);
      expect(text, `${r.source.doc}:${r.source.line} is empty or missing`).not.toBe('');
      expect(text, `${r.source.doc}:${r.source.line} must state "${r.needle}"`).toContain(r.needle);
    });

    it('has a needle that states the value of the row as the document writes it (en-US digits)', () => {
      const shown = r.value !== undefined ? r.value.toLocaleString('en-US') : r.date;
      expect(shown, `${r.id} has neither value nor date`).toBeDefined();
      expect(r.needle, `the needle of ${r.id} must contain ${shown}`).toContain(shown!);
    });
  });

  it('has distinct ids', () => {
    expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length);
  });

  it('has no row that the English catalog does not use', () => {
    const used = new Set(numbers(en).map((n) => n.value));
    const usedDates = new Set(dates(en).map((d) => d.date));
    const stale = rows.filter((r) => (r.value !== undefined ? !used.has(r.value) : !usedDates.has(r.date!))).map((r) => r.id);
    expect(stale).toEqual([]);
  });
});

describe.each(['en', 'de'] as const)('catalog %s of topic network', (lang) => {
  const c = CATALOGS[lang];

  it('cites a row for every {n:} value', () => {
    const backed = new Set(rows.flatMap((r) => (r.value === undefined ? [] : [r.value])));
    const seen = numbers(c);
    expect(seen.length, 'numbers seen').toBeGreaterThan(10);
    expect(seen.filter((n) => !backed.has(n.value)).map((n) => `${n.key}: ${n.value} has no row in network-facts.json`)).toEqual([]);
  });

  it('cites a row for every date', () => {
    const backed = new Set(rows.flatMap((r) => (r.date === undefined ? [] : [r.date])));
    const seen = dates(c);
    expect(seen.length, 'dates seen').toBeGreaterThan(0);
    expect(seen.filter((d) => !backed.has(d.date)).map((d) => `${d.key}: ${d.date} has no row in network-facts.json`)).toEqual([]);
  });

  it('holds no bare number: each one is {n:}, a date with a row, code or an identifier', () => {
    const bare = Object.entries(c).flatMap(([key, text]) => bareDigits(text).map((d) => `${key}: ${d}`));
    expect(bare).toEqual([]);
  });

  it('names as many scenarios as the simulator has (eight, mesh-sim-model.ts SCENARIO_IDS)', () => {
    expect(SCENARIO_IDS).toHaveLength(8);
    expect(c['sec.simulator.p1']).toContain(lang === 'en' ? 'eight scenarios' : 'acht Szenarien');
  });
});
