// The release check of `scripts/web/build.zsh` for a build with a signal URL (UI spec, "Texts and languages", rule 10): `node tooling/privacy-release-check.ts <build directory>`.
// It fails (exit 1) when ML_PRIVACY_VALUES_FILE is unset, lies inside the repository's working tree, has no value for a placeholder in angle brackets, or when a chunk of the build output still
// holds such a placeholder. The rules are `releaseProblems()` of privacy-values.ts; this file reads the files and prints the result.
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { releaseProblems } from './privacy-values.ts';

const dir = process.argv[2];
if (!dir) {
  console.error('usage: node tooling/privacy-release-check.ts <build directory>');
  process.exit(2);
}
const web = fileURLToPath(new URL('..', import.meta.url));
const repoRoot = resolve(web, '..');
const assets = join(dir, 'assets');
const chunks = readdirSync(assets)
  .filter((f) => f.endsWith('.js'))
  .map((f) => readFileSync(join(assets, f), 'utf8'));
const problems = releaseProblems({
  valuesFile: process.env.ML_PRIVACY_VALUES_FILE || undefined,
  repoRoot,
  pageMarkdown: readFileSync(join(repoRoot, 'docs/online-privacy-page.md'), 'utf8'),
  catalogs: ['en', 'de'].map((l) => readFileSync(join(web, `src/online/i18n/${l}.json`), 'utf8')),
  chunks,
});
if (problems.length > 0) {
  for (const p of problems) console.error(`web:build: privacy values: ${p.replace(/^privacy values: /, '')}`);
  process.exit(1);
}
console.error(`web:build: privacy values ok (${chunks.length} chunks scanned, no placeholder in angle brackets left)`);
