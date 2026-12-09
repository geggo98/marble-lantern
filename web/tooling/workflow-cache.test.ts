// R3-3; expected value from pages.yml comment ("checks every artifact against its checksum") and the Gradle user guide, Gradle Wrapper (a restored distribution is not re-hashed); contributes no coverage (config check).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const WORKFLOWS = ['ci.yml', 'pages.yml'];

/** Every path entry of every `path:` input in the workflow text (a block scalar or a single line). */
function cachedPaths(text: string): string[] {
  const out: string[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)path:\s*(.*)$/.exec(lines[i] ?? "");
    if (!m) continue;
    const indent = m[1] ?? "", rest = m[2] ?? "";
    if (rest !== "" && rest !== "|") { out.push(rest.trim()); continue; }
    for (let j = i + 1; j < lines.length; j++) {
      const l = /^(\s*)(\S.*)$/.exec(lines[j] ?? "");
      if (!l || (l[1] ?? "").length <= indent.length) break;
      out.push((l[2] ?? "").trim());
    }
  }
  return out;
}

describe('workflow caches hold only checksum-verified content', () => {
  for (const name of WORKFLOWS) {
    it(`${name} does not cache the Gradle wrapper distribution`, () => {
      const text = readFileSync(fileURLToPath(new URL(`../../.github/workflows/${name}`, import.meta.url)), 'utf8');
      const paths = cachedPaths(text);
      expect(paths).toContain('~/.gradle/caches/modules-2');
      expect(paths.filter((p) => p.includes('wrapper/dists'))).toEqual([]);
    });
  }
});
