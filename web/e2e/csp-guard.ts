// A listener for Content Security Policy violations in the browser tests (task of 2026-12-09, "a Content Security Policy for the whole app").
// The app page carries a policy in a <meta> element (tooling/csp.ts). A test that runs the app under it must fail when the browser blocks
// anything, because a blocked request or script is a broken feature or a policy that is too narrow.
//
// Two sources, both collected without delay:
//  1. the `securitypolicyviolation` event of the document (CSP3, https://www.w3.org/TR/CSP3/#violation-events), installed as an init script, so it is in
//     place before the first script of every page and frame of the page or context;
//  2. the browser's console error text for a violation ("Refused to ..."): Chromium prints one for every violation, also one that happens in a worker,
//     where the event fires on the worker's own global scope and an init script of the page cannot see it.
// What it cannot see: a violation in a worker that the browser does not forward to the page's console; Firefox and WebKit word the console text
// differently (the event still works there).
import { expect } from '@playwright/test';
import type { BrowserContext, ConsoleMessage, Page } from '@playwright/test';

export interface CspViolation {
  /** 'event' (securitypolicyviolation) or 'console' (the browser's own message). */
  source: 'event' | 'console';
  /** e.g. "script-src-elem"; empty for a console line. */
  directive: string;
  /** e.g. "inline", "eval", a URL; empty for a console line. */
  blocked: string;
  detail: string;
}

const MARK = '__ML_CSP_VIOLATION__';
const CONSOLE_TEXT = /Content[ -]Security[ -]Policy|^Refused to /i;

function installListener(): void {
  document.addEventListener(
    'securitypolicyviolation',
    (e) => {
      // a console line is the one channel that reaches Playwright synchronously from every frame
      console.error('__ML_CSP_VIOLATION__' + JSON.stringify({ directive: e.effectiveDirective, blocked: e.blockedURI, detail: `${e.violatedDirective} at ${e.sourceFile}:${e.lineNumber}` }));
    },
    true,
  );
}

export class CspGuard {
  readonly violations: CspViolation[] = [];
  constructor(target: Page | BrowserContext) {
    void target.addInitScript(installListener);
    target.on('console', (m: ConsoleMessage) => this.onConsole(m));
  }
  private onConsole(m: ConsoleMessage): void {
    const text = m.text();
    if (text.startsWith(MARK)) {
      const o = JSON.parse(text.slice(MARK.length)) as { directive: string; blocked: string; detail: string };
      this.violations.push({ source: 'event', ...o });
    } else if (m.type() === 'error' && CONSOLE_TEXT.test(text)) {
      this.violations.push({ source: 'console', directive: '', blocked: '', detail: text });
    }
  }
  /** Fails when the browser blocked anything since the guard was installed. */
  expectNone(): void {
    expect(this.violations, 'Content Security Policy violations').toEqual([]);
  }
}

const registered: CspGuard[] = [];
/** A guard whose result `expectNoRegisteredViolations` checks, for tests that create their pages in a helper. */
export function guard(target: Page | BrowserContext): CspGuard {
  const g = new CspGuard(target);
  registered.push(g);
  return g;
}
/** Checks and forgets every guard made by `guard`; call it from `test.afterEach`. */
export function expectNoRegisteredViolations(): void {
  const all = registered.splice(0);
  for (const g of all) g.expectNone();
}
