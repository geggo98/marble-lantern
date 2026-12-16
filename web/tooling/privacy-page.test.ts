// The parser of docs/online-privacy-page.md for the Vite plugin (UI spec, "Texts and languages", rule 10; criterion 77).
// Oracle: the file itself, read from disk (16 numbered headings in each language section, "For maintainers" outside the page) and the placeholder table in its
// section "For maintainers"; the semantics of `applyValues` follow the spec text: "replace each placeholder in angle brackets with the value of the active language".
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { applyValues, parsePrivacyPage, placeholdersOf } from './privacy-page.ts';

const md = readFileSync(fileURLToPath(new URL('../../docs/online-privacy-page.md', import.meta.url)), 'utf8');
const page = parsePrivacyPage(md);

describe('parsePrivacyPage', () => {
  it('finds the 16 headings of the outline in each language, numbered 1 to 16', () => {
    expect(page.en.map((s) => s.n)).toEqual(Array.from({ length: 16 }, (_, i) => i + 1));
    expect(page.de.map((s) => s.n)).toEqual(Array.from({ length: 16 }, (_, i) => i + 1));
    expect(page.en[0]!.title).toBe('At a glance');
    expect(page.de[0]!.title).toBe('Auf einen Blick');
    expect(page.en[15]!.title).toBe('Imprint');
    expect(page.de[15]!.title).toBe('Impressum');
  });
  it('leaves the section "For maintainers" out of the page', () => {
    const all = JSON.stringify(page);
    expect(all).not.toContain('For maintainers');
    expect(all).not.toContain('Placeholder | Filled in by');
  });
  it('reads the table of heading 1 with an empty header and five rows', () => {
    const t = page.en[0]!.blocks.find((b) => b.t === 'table');
    expect(t).toBeDefined();
    if (t?.t !== 'table') throw new Error('no table');
    expect(t.head).toEqual(['', '']);
    expect(t.rows.map((r) => r[0])).toEqual(['What', 'Who', 'Where', 'How long', 'Your choices']);
  });
  it('reads bullets as items and paragraphs as text, and keeps the inline marks for the component', () => {
    const s = page.en[3]!; // 4. Online mode: what happens and why
    const ul = s.blocks.find((b) => b.t === 'ul');
    if (ul?.t !== 'ul') throw new Error('no list');
    expect(ul.items.length).toBeGreaterThanOrEqual(5);
    expect(ul.items[0]).toMatch(/^\*\*The game server\*\* is a Cloudflare server\./);
    const p = s.blocks.find((b) => b.t === 'p');
    expect(p?.t === 'p' && p.text).toMatch(/^Online mode is off until you turn it on\./);
  });
  it('a section that is no language section ends the language before it, wherever it stands in the file', () => {
    const md = '## English\n\n### 1. One\n\nText en\n\n## For maintainers\n\n### 2. Not a heading of the page\n\nsecret\n\n## Deutsch\n\n### 1. Eins\n\nText de\n';
    const p = parsePrivacyPage(md);
    expect(p.en.map((s) => s.title)).toEqual(['One']);
    expect(p.de.map((s) => s.title)).toEqual(['Eins']);
    expect(JSON.stringify(p)).not.toContain('secret');
  });
  it('the raw text of a section starts at its heading line and stops before the next', () => {
    expect(page.en[1]!.raw.startsWith('### 2. Who is responsible')).toBe(true);
    expect(page.en[1]!.raw).not.toContain('### 3.');
  });
});

describe('placeholders', () => {
  it('the page names exactly the six placeholders of the maintainers table, in angle brackets', () => {
    const found = new Set<string>();
    for (const s of [...page.en, ...page.de]) for (const p of placeholdersOf(s.raw)) found.add(p);
    expect([...found].sort()).toEqual(['<app origin>', '<contact address>', '<host of the app>', '<operator name>', '<postal address>', '<supervisory authority>']);
  });
  it('placeholdersOf finds each angle-bracket placeholder once per occurrence and ignores square brackets and a comparison', () => {
    expect(placeholdersOf('a <operator name> b <contact address> c <operator name> [n].[r] [date] 1 < 2 > 0')).toEqual(['<operator name>', '<contact address>', '<operator name>']);
  });
  it('applyValues replaces by the language asked and leaves a placeholder without a value as it stands', () => {
    const values = { '<operator name>': { en: 'Op GmbH', de: 'Op GmbH (DE)' } };
    expect(applyValues('By <operator name>, <contact address>', 'en', values)).toBe('By Op GmbH, <contact address>');
    expect(applyValues('Von <operator name>', 'de', values)).toBe('Von Op GmbH (DE)');
  });
});
