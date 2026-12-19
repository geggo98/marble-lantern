// Fails every test during which React printed an act() warning.
//
// Why: an update that React runs outside act() means the test asserted before the UI settled, or an effect updated state after the test ended.
// Such a test can pass by luck and fail under load. React reports it only through console.error, which the runner does not show for passing
// tests, so without this guard the warnings stay invisible.
// Matches both messages React 19 prints: "An update to %s inside a test was not wrapped in act(...)" and "... not wrapped in act(...)".
// There is no opt-out: fix the cause (await act, findBy/waitFor, fake timers plus act, unmount before the test ends).
import { format } from 'node:util';
import { afterEach, beforeEach } from 'vitest';

const ACT_WARNING = /not wrapped in act|inside a test was not wrapped in act/;

let seen: string[] = [];
const original = console.error;

function render(args: unknown[]): string {
  // React passes a format string with %s placeholders (the component name); format() fills them in.
  return format(...(args as [unknown, ...unknown[]]));
}

console.error = (...args: unknown[]): void => {
  const text = render(args);
  if (ACT_WARNING.test(text)) seen.push(text.split('\n')[0] ?? text);
  original.apply(console, args as []);
};

beforeEach(() => {
  seen = [];
});

afterEach(() => {
  const found = seen;
  seen = [];
  if (found.length > 0) {
    throw new Error(`React reported ${found.length} update(s) outside act() during this test:\n${found.join('\n')}`);
  }
});
