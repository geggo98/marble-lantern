/**
 * Which Playwright config runs which online spec. The offline site's playwright.config.ts serves `vite preview` of the offline build; the specs of the online mode
 * need the harness server and the local signalling service of playwright.online.config.ts and fail against the offline build.
 * Oracle: the header of playwright.online.config.ts ("The offline site's playwright.config.ts serves `vite preview` and ignores this spec") and the header of
 * e2e/online-contacts.spec.ts ("The site must be built with a signal URL"): the offline build that the default config serves has none, so the spec fails there (6 tests, measured on
 * 2026-12-17) and belongs to the online config, whose global setup builds the app with one. So every `e2e/online-*.spec.ts` belongs to exactly one config:
 * the one in whose `testMatch` of the online config it stands, and the default config ignores exactly the specs that the online config matches.
 * Contribution: closes no branch (config files have none); it pins the partition, so that a new online spec that one of the two configs forgets fails here, not as a red
 * default e2e run.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import defaultConfig from '../playwright.config';

const e2eDir = new URL('../e2e/', import.meta.url);
const onlineSource = readFileSync(new URL('../playwright.online.config.ts', import.meta.url), 'utf8');
// matches:  testMatch: /online-(transport|activation|ui)\.spec\.ts/,   ->  the pattern between the slashes
const testMatch = /^\s*testMatch:\s*\/(?<pattern>.+)\/,\s*$/m.exec(onlineSource)?.groups?.['pattern'];
const specs = readdirSync(e2eDir).filter((f) => /^online-.*\.spec\.ts$/.test(f)).sort();

describe('playwright configs: the online specs', () => {
  it('the online config names its specs by one testMatch pattern, and there are specs to check', () => {
    expect(testMatch, 'testMatch of playwright.online.config.ts').toBeDefined();
    expect(specs.length).toBeGreaterThanOrEqual(9);
  });

  it('the default config ignores exactly the online specs that the online config runs', () => {
    const online = new RegExp(testMatch!);
    const ignore = defaultConfig.testIgnore;
    expect(ignore, 'testIgnore of playwright.config.ts is one pattern').toBeInstanceOf(RegExp);
    const wrong = specs.filter((f) => (ignore as RegExp).test(`/e2e/${f}`) !== online.test(`/e2e/${f}`));
    expect(wrong, 'specs that are ignored by the default config without being matched by the online config, or the other way round').toEqual([]);
  });

  it('online-contacts.spec.ts needs the signal-URL build of the online config: that config runs it, the default config ignores it', () => {
    expect(specs).toContain('online-contacts.spec.ts');
    expect((defaultConfig.testIgnore as RegExp).test('/e2e/online-contacts.spec.ts')).toBe(true);
    expect(new RegExp(testMatch!).test('/e2e/online-contacts.spec.ts')).toBe(true);
  });

  it('no spec of e2e/ runs in neither config: a spec that the default config ignores is matched by the online config', () => {
    const online = new RegExp(testMatch!);
    const ignore = defaultConfig.testIgnore as RegExp;
    const all = readdirSync(e2eDir).filter((f) => /\.spec\.ts$/.test(f));
    expect(all.length).toBeGreaterThan(specs.length); // the offline specs are in the list too, or the check below sees nothing
    const orphans = all.filter((f) => ignore.test(`/e2e/${f}`) && !online.test(`/e2e/${f}`));
    expect(orphans, 'ignored by the default config and not matched by the online config').toEqual([]);
  });
});
