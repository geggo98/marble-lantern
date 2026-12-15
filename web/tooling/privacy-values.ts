/**
 * Vite plugin of the privacy notice page (layer 3 of ADR 0007) and the operator's details; and the release check of `scripts/web/build.zsh`.
 *
 * Origin: UI spec docs/plans/2026-12-15-online-ui.spec.md, "Texts and languages", rule 10, and open question 10 (the operator's details may not enter the
 * repository; the environment variable `ML_PRIVACY_VALUES_FILE` names a JSON file outside its working tree).
 * What it does: `virtual:privacy-page` serves the sections "English" and "Deutsch" of `docs/online-privacy-page.md` (not "For maintainers") with each placeholder in
 * angle brackets replaced by the value of that language; the online catalogs `web/src/online/i18n/{en,de}.json` get the same replacement when they are loaded.
 * The replacement happens at build time, so that no chunk of a release holds a placeholder (the release check looks for them). Without a values file the text
 * keeps its placeholders and the plugin prints one warning.
 * Deviation from the spec: the spec also names a virtual module `virtual:privacy-values` that the page and the catalog would use at run time. A run-time lookup would leave
 * every placeholder in the chunk, where the release check must find none, so the values are applied at build time and that module does not exist.
 * Limits: the values are text, never HTML. A values file with a missing placeholder leaves that placeholder visible; the release check fails for it.
 */
import { readFileSync } from 'node:fs';
import { relative, resolve, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';
import { applyValues, parsePrivacyPage, placeholdersOf } from './privacy-page.ts';
import type { PrivacyValues } from './privacy-page.ts';

const PAGE_ID = 'virtual:privacy-page';
const RESOLVED = `\0${PAGE_ID}`;
const DEFAULT_MD = fileURLToPath(new URL('../../docs/online-privacy-page.md', import.meta.url));
const CATALOG = /\/web\/src\/online\/i18n\/(en|de)\.json$/;

/** Reads the values file: an object of placeholders (with their angle brackets) to `{ en, de }`. Throws with the file name when it cannot be read or has the wrong shape. */
export function readValues(file: string): PrivacyValues {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`privacy values: cannot read ${file}: ${(e as Error).message}`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error(`privacy values: ${file} must hold a JSON object`);
  for (const [k, v] of Object.entries(parsed)) {
    const o = v as { en?: unknown; de?: unknown } | null;
    if (!/^<[a-z]+(?: [a-z]+)*>$/.test(k) || typeof o?.en !== 'string' || typeof o?.de !== 'string') {
      throw new Error(`privacy values: ${file}: the entry ${JSON.stringify(k)} must map a placeholder in angle brackets to { "en": text, "de": text }`);
    }
  }
  return parsed as PrivacyValues;
}

export interface PluginOptions {
  /** Default: the environment variable `ML_PRIVACY_VALUES_FILE`. */
  valuesFile?: string | undefined;
  markdownPath?: string;
  warn?: (message: string) => void;
}

export function privacyValuesPlugin(options: PluginOptions = {}): Plugin {
  const file = 'valuesFile' in options ? options.valuesFile : process.env.ML_PRIVACY_VALUES_FILE;
  const values: PrivacyValues | null = file ? readValues(file) : null;
  const warn = options.warn ?? ((m: string) => console.warn(m));
  const quiet = process.env.VITEST !== undefined && options.warn === undefined; // the test runner stays silent; a test that wants the warning passes `warn`
  let warned = false;
  const warnOnce = (): void => {
    if (values !== null || warned) return;
    warned = true;
    if (!quiet) warn('privacy values: ML_PRIVACY_VALUES_FILE is not set; the privacy notice and the consent texts show their placeholders (<operator name> and so on). Do not publish this build.');
  };
  const md = (): string => readFileSync(options.markdownPath ?? DEFAULT_MD, 'utf8');
  const fill = (text: string, lang: 'en' | 'de'): string => (values ? applyValues(text, lang, values) : text);

  return {
    name: 'marble-lantern-privacy-values',
    enforce: 'pre',
    buildStart() {
      warnOnce();
    },
    resolveId(id) {
      return id === PAGE_ID ? RESOLVED : undefined;
    },
    load(id) {
      if (id !== RESOLVED) return undefined;
      warnOnce();
      const page = parsePrivacyPage(md());
      const out = { en: [] as unknown[], de: [] as unknown[] };
      for (const lang of ['en', 'de'] as const) {
        for (const s of page[lang]) {
          // `raw` stays out: it serves the consent hash only
          const blocks = JSON.parse(fill(JSON.stringify(s.blocks), lang)) as unknown[];
          out[lang].push({ n: s.n, title: s.title, blocks });
        }
      }
      return `export default ${JSON.stringify(out)};`;
    },
    transform(code, id) {
      const m = CATALOG.exec(id.split('?')[0]!);
      if (!m || values === null) return undefined;
      const lang = m[1] as 'en' | 'de';
      const catalog = JSON.parse(code) as Record<string, string>;
      for (const k of Object.keys(catalog)) catalog[k] = fill(catalog[k]!, lang);
      return { code: JSON.stringify(catalog), map: null };
    },
  };
}

export interface ReleaseInput {
  valuesFile: string | undefined;
  repoRoot: string;
  /** The text of `docs/online-privacy-page.md` and the source text of the two online catalogs. */
  pageMarkdown: string;
  catalogs: string[];
  /** The JavaScript chunks of the build output. */
  chunks: string[];
}

/** The release check of `scripts/web/build.zsh` for a build with a signal URL: the four failures of rule 10, as readable lines. An empty list means it passed. */
export function releaseProblems(input: ReleaseInput): string[] {
  const problems: string[] = [];
  const known = [...new Set(placeholdersOf([input.pageMarkdown, ...input.catalogs].join('\n')))];
  if (!input.valuesFile) {
    problems.push('ML_PRIVACY_VALUES_FILE is not set: a build with a signal URL needs the operator\'s details (UI spec, "Texts and languages", rule 10)');
  } else {
    const rel = relative(resolve(input.repoRoot), resolve(input.valuesFile));
    if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))) problems.push(`the values file ${input.valuesFile} lies inside the repository working tree ${input.repoRoot}`);
    else {
      try {
        const values = readValues(input.valuesFile);
        for (const p of known) if (values[p] === undefined) problems.push(`the values file has no value for ${p}`);
      } catch (e) {
        problems.push((e as Error).message);
      }
    }
  }
  if (input.chunks.length === 0) problems.push('the build output has no chunk to scan (the scan would find nothing)');
  input.chunks.forEach((chunk, i) => {
    for (const p of known) if (chunk.includes(p)) problems.push(`chunk ${i} still holds the placeholder ${p}`);
  });
  return problems;
}
