// The dialog "Continue this game?" belongs to the eager shell and imports nothing of the online mode (UI spec, "StartDialog in the eager shell" and criterion 80, the static part).
// Oracle: criterion 80: "`StartDialog` imports nothing from `web/src/online/` or `web/src/online-shell/` (static test)"; the same rule for the step control, which the dialog renders.
// The test reads the source text; the planted import shows that the matcher can fail.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/** The module specifiers of every `import` and `export … from` of a source, `import type` included (criterion 80 names no exception). */
function specifiers(text: string): string[] {
  return [...text.matchAll(/(?:^|\n)\s*(?:import|export)\s[^;]*?from\s*(['"])(.+?)\1|(?:^|\n)\s*import\s*(['"])(.+?)\3|import\(\s*(['"])(.+?)\5\s*\)/g)].map((m) => m[2] ?? m[4] ?? m[6] ?? '');
}
const online = (spec: string): boolean => /(^|\/)online(-shell)?(\/|$)/.test(spec);

describe('StartDialog imports nothing of the online mode (criterion 80)', () => {
  it('the matcher finds a planted import of the online tiers in each spelling', () => {
    const planted = `import { probeConsent } from '../online/contacts/store';\nimport type { X } from '../online-shell/play-slots';\nconst m = await import('../online/ui/local-entry');\nexport { Y } from "../online/gate.ts";\nimport '../online-shell/x';`;
    expect(specifiers(planted).filter(online)).toHaveLength(5);
  });
  it.each(['StartDialog.tsx', 'StepControl.tsx'])('%s has no import from web/src/online/ or web/src/online-shell/', (file) => {
    const found = specifiers(readFileSync(resolve(__dirname, file), 'utf8'));
    expect(found.length).toBeGreaterThan(3); // the matcher sees the imports of the file at all
    expect(found.filter(online)).toEqual([]);
  });
});
