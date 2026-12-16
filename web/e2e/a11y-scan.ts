// The automated accessibility scan of the online screens (UI spec docs/plans/2026-12-15-online-ui.spec.md, criterion 59, open question 8:
// decided by delegation on 2026-12-16, revisit after the first runs): `@axe-core/playwright` over the part of the page that belongs to the
// online screens, with every rule that axe-core runs by default (WCAG 2.0 to 2.2 level A and AA rules and best practices; the colour contrast
// rule is among them, so it checks every colour pair of a screen in the theme that is active).
// The criterion: "no serious or critical violation". A moderate or minor one is listed in the annotation of the test, not failed.
// Limits: axe-core finds only part of the problems that a person with a screen reader or a keyboard meets; the manual tests MU1 to MU3 and the
// keyboard run of criterion 60 stay. Text over an image or a gradient is reported as "incomplete" by axe and not failed.
import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';

/** The part of the page that belongs to the online screens: its page, its dialogs and the chip. The same scope as the other criteria. */
export const ONLINE_SCOPE = 'main.ml-ol-page, [role="dialog"], .ml-ol-chip';

export interface Finding {
  readonly screen: string;
  readonly rule: string;
  readonly impact: string;
  readonly targets: string[];
}

/** A line for the failure message: screen, rule, impact, the first three nodes. */
export function line(f: Finding): string {
  return `${f.screen}: ${f.rule} (${f.impact}) at ${f.targets.slice(0, 3).join(' | ')}${f.targets.length > 3 ? ` and ${f.targets.length - 3} more` : ''}`;
}

/**
 * Runs axe over `scope` of the page and returns every violation of impact serious or critical; `others` lists the lower ones.
 * It throws when the scope matches no element, so that a screen that lost its landmark cannot pass by being empty.
 */
export async function scan(p: Page, screen: string, scope: string = ONLINE_SCOPE): Promise<{ failing: Finding[]; others: Finding[]; rulesRun: number }> {
  const present = await p.locator(scope).count();
  if (present === 0) throw new Error(`${screen}: nothing matches ${scope}, so the scan would check nothing`);
  // the colours of a dialog that still fades in are blended with the page behind it: scan the settled state, which is the one a player reads
  // (an animation that never ends, such as a spinner, is not waited for: its `finished` promise would never settle)
  await p.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))).then(() => undefined));
  const r = await new AxeBuilder({ page: p }).include(scope).analyze();
  const all = r.violations.map((v) => ({ screen, rule: v.id, impact: v.impact ?? 'unknown', targets: v.nodes.map((n) => n.target.join(' ')) }));
  const failing = all.filter((f) => f.impact === 'serious' || f.impact === 'critical');
  return { failing, others: all.filter((f) => !failing.includes(f)), rulesRun: r.passes.length + r.violations.length + r.incomplete.length };
}
