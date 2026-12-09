// R3-4; expected value from signal/README.md "Open work" (Supply-chain entries for signal/), signal-worker spec "Code that must still follow" and ADR 0004 "Consequences"; contributes no coverage (config check).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/** The text block of the npm entry for `directory`, or null. Entries start with `  - package-ecosystem:`. */
function npmEntry(text: string, directory: string): string | null {
  const blocks = text.split(/^ {2}- (?=package-ecosystem:)/m).slice(1);
  return blocks.find((b) => /^package-ecosystem:\s*npm\s*$/m.test(b) && new RegExp(`^\\s+directory:\\s*"${directory}"\\s*$`, 'm').test(b)) ?? null;
}

describe('Dependabot tracks the signalling Worker', () => {
  const text = readFileSync(fileURLToPath(new URL('../../.github/dependabot.yml', import.meta.url)), 'utf8');

  it('has an npm entry for /signal with a 14-day cooldown', () => {
    const entry = npmEntry(text, '/signal');
    expect(entry).not.toBeNull();
    expect(entry).toMatch(/cooldown:\s*\n\s+default-days:\s*14\s*$/m);
  });

  it('gives the spike directory no entry', () => {
    expect(text).not.toMatch(/^\s+directory:.*spike-teavm/m);
  });
});
