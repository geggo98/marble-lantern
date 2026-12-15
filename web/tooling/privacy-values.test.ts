// The Vite plugin `privacy-values.ts` and the release check of `scripts/web/build.zsh` (UI spec, "Texts and languages", rule 10; criterion 77).
// Oracle: rule 10 of the spec: "A Vite plugin ... serves one page body per language ... as the virtual module `virtual:privacy-page`"; "without values ... every placeholder in
// angle brackets shows as it stands, and the plugin prints one warning"; "The release check ... fails in four cases: ML_PRIVACY_VALUES_FILE is unset; its path lies inside the
// repository's working tree; a placeholder in angle brackets has no value; or a chunk of the build output still holds a placeholder in angle brackets".
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { privacyValuesPlugin, releaseProblems } from './privacy-values.ts';
import { placeholdersOf } from './privacy-page.ts';

const REPO = fileURLToPath(new URL('../..', import.meta.url));
const ALL = ['<operator name>', '<postal address>', '<contact address>', '<app origin>', '<host of the app>', '<supervisory authority>'];
const valuesJson = Object.fromEntries(ALL.map((p) => [p, { en: `EN ${p.slice(1, -1)}`, de: `DE ${p.slice(1, -1)}` }]));
function valuesFile(content: unknown = valuesJson): string {
  const dir = mkdtempSync(join(tmpdir(), 'privacy-values-'));
  const file = join(dir, 'values.json');
  writeFileSync(file, JSON.stringify(content));
  return file;
}

type Hooks = {
  resolveId(id: string): unknown;
  load(id: string): unknown;
  transform(code: string, id: string): unknown;
  buildStart?(): void;
};
function plugin(options: Parameters<typeof privacyValuesPlugin>[0]): { hooks: Hooks; warnings: string[] } {
  const warnings: string[] = [];
  const p = privacyValuesPlugin({ ...options, warn: (m) => warnings.push(m) }) as unknown as Hooks;
  p.buildStart?.call({});
  return { hooks: p, warnings };
}
const pageOf = (hooks: Hooks) => {
  const id = hooks.resolveId('virtual:privacy-page') as string;
  const code = hooks.load(id) as string;
  return JSON.parse(code.replace(/^export default /, '').replace(/;$/, '')) as { en: { n: number; blocks: unknown[] }[]; de: { n: number; blocks: unknown[] }[] };
};

describe('the plugin without values (dev server and plain build)', () => {
  it('resolves the virtual module and serves 16 sections per language with every placeholder as it stands', () => {
    const { hooks } = plugin({ valuesFile: undefined });
    expect(hooks.resolveId('virtual:privacy-page')).toBeTruthy();
    expect(hooks.resolveId('./something-else')).toBeFalsy();
    const page = pageOf(hooks);
    expect(page.en).toHaveLength(16);
    expect(page.de).toHaveLength(16);
    expect(placeholdersOf(JSON.stringify(page))).toContain('<operator name>');
  });
  it('prints one warning, however often a module is loaded', () => {
    const { hooks, warnings } = plugin({ valuesFile: undefined });
    pageOf(hooks);
    pageOf(hooks);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('ML_PRIVACY_VALUES_FILE');
  });
  it('leaves the online catalogs as they are', () => {
    const { hooks } = plugin({ valuesFile: undefined });
    const json = '{"online.consent.layer1.operator":"Operator: <operator name>"}';
    expect(hooks.transform(json, '/x/web/src/online/i18n/en.json')).toBeFalsy();
  });
});

describe('the plugin with a values file', () => {
  it('serves the page in each language with the values of that language and no placeholder in angle brackets', () => {
    const { hooks, warnings } = plugin({ valuesFile: valuesFile() });
    const page = pageOf(hooks);
    const en = JSON.stringify(page.en);
    const de = JSON.stringify(page.de);
    expect(placeholdersOf(en)).toEqual([]);
    expect(placeholdersOf(de)).toEqual([]);
    expect(en).toContain('EN operator name');
    expect(en).not.toContain('DE operator name');
    expect(de).toContain('DE operator name');
    expect(warnings).toEqual([]);
  });
  it('fills the catalog of each language with its own values and only for the online catalogs', () => {
    const { hooks } = plugin({ valuesFile: valuesFile() });
    const json = '{"online.consent.layer1.operator":"Operator: <operator name>, <contact address>. Text version [n].[r] of [date]."}';
    const en = hooks.transform(json, '/x/web/src/online/i18n/en.json') as { code: string };
    const de = hooks.transform(json, '/x/web/src/online/i18n/de.json') as { code: string };
    expect(JSON.parse(en.code)['online.consent.layer1.operator']).toBe('Operator: EN operator name, EN contact address. Text version [n].[r] of [date].');
    expect(JSON.parse(de.code)['online.consent.layer1.operator']).toBe('Operator: DE operator name, DE contact address. Text version [n].[r] of [date].');
    expect(hooks.transform(json, '/x/web/src/i18n/en.json')).toBeFalsy();
  });
  it('a values file that cannot be read stops the build with the file name', () => {
    expect(() => plugin({ valuesFile: '/nonexistent/dir/values.json' })).toThrow(/values\.json/);
  });
});

describe('the release check (criterion 77, the four failures)', () => {
  const md = '### 2. Who\n`<operator name>`, `<postal address>`.';
  const base = { repoRoot: REPO, pageMarkdown: md, catalogs: ['{"a":"<contact address>"}'], chunks: ['var a="clean";'] };
  const good = valuesFile({ ...valuesJson });
  it('passes with a values file outside the repository, a value for every placeholder and clean chunks', () => {
    expect(releaseProblems({ ...base, valuesFile: good })).toEqual([]);
  });
  it('fails when the variable is unset', () => {
    expect(releaseProblems({ ...base, valuesFile: undefined }).join('\n')).toMatch(/ML_PRIVACY_VALUES_FILE is not set/);
  });
  it('fails when the path lies inside the repository working tree', () => {
    const inside = join(REPO, 'web', 'tooling', 'privacy-values.test.ts'); // any path below the root counts; the file need not be a values file for this check
    expect(releaseProblems({ ...base, valuesFile: inside }).join('\n')).toMatch(/inside the repository/);
  });
  it('fails for a placeholder without a value, and names it', () => {
    const partial = valuesFile({ '<operator name>': { en: 'x', de: 'y' } });
    const problems = releaseProblems({ ...base, valuesFile: partial }).join('\n');
    expect(problems).toContain('<postal address>');
    expect(problems).toContain('<contact address>');
    expect(problems).not.toContain('<operator name>');
  });
  it('fails when a chunk still holds a placeholder', () => {
    const problems = releaseProblems({ ...base, valuesFile: good, chunks: ['var a="clean";', 'var b="Operator: <operator name>";'] }).join('\n');
    expect(problems).toMatch(/chunk 1 .*<operator name>/);
  });
  it('a chunk of the build is not mistaken for a placeholder by an arrow function or a comparison', () => {
    expect(releaseProblems({ ...base, valuesFile: good, chunks: ['const f=(a,b)=>a<b&&b>a;if(x<y>z){}'] })).toEqual([]);
  });
  it('sees at least one chunk: an empty list of chunks is a problem, not a clean result', () => {
    expect(releaseProblems({ ...base, valuesFile: good, chunks: [] }).join('\n')).toMatch(/no chunk/);
  });
});
