// The build define `__ML_ONLINE_APP_URL__` of vite.config.ts: what the build gives the app as the address of the online version.
// Oracle: the owner's requirement of 2026-12-19 (see online-app-url.ts): the variable ML_ONLINE_APP_URL is read from the environment of the web build; invalid = the build fails loudly; unset = no
// link; the link belongs to the OFFLINE build (the one without a signal URL, github.io), the network build is the destination and never links to itself.
// Contribution: covers the three outcomes of the define in vite.config.ts (unset, valid in an offline build, valid in a signal-URL build) and the throw of an invalid value.
import { afterEach, describe, expect, it } from 'vitest';
import config from '../vite.config.ts';

const ENV = ['ML_ONLINE_APP_URL', 'VITE_ML_SIGNAL_URL'] as const;
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
afterEach(() => {
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

/** The `define` of the config for a build with this environment. */
function defineFor(env: Partial<Record<(typeof ENV)[number], string>>): Record<string, string> {
  for (const k of ENV) delete process.env[k];
  Object.assign(process.env, env);
  const resolved = (config as unknown as (e: { mode: string; command: string }) => { define: Record<string, string> })({ mode: 'production', command: 'build' });
  return resolved.define;
}

describe('__ML_ONLINE_APP_URL__ in vite.config.ts', () => {
  it('unset: the empty string, so the build shows no link', () => {
    expect(defineFor({}).__ML_ONLINE_APP_URL__).toBe('""');
  });
  it('empty: the same as unset', () => {
    expect(defineFor({ ML_ONLINE_APP_URL: '' }).__ML_ONLINE_APP_URL__).toBe('""');
  });
  it('valid in an offline build: the normalised address, as a JSON string literal', () => {
    expect(defineFor({ ML_ONLINE_APP_URL: 'https://play.example.test' }).__ML_ONLINE_APP_URL__).toBe('"https://play.example.test/"');
  });
  it('valid in a signal-URL build: the empty string (the network build is the destination and links to nothing)', () => {
    expect(defineFor({ ML_ONLINE_APP_URL: 'https://play.example.test/', VITE_ML_SIGNAL_URL: 'wss://signal.example.test/v2/ws' }).__ML_ONLINE_APP_URL__).toBe('""');
  });
  it('invalid: the config throws, also in a signal-URL build (a wrong value is never silently dropped)', () => {
    expect(() => defineFor({ ML_ONLINE_APP_URL: 'http://play.example.test/' })).toThrow(/ML_ONLINE_APP_URL/);
    expect(() => defineFor({ ML_ONLINE_APP_URL: 'http://play.example.test/', VITE_ML_SIGNAL_URL: 'wss://signal.example.test/v2/ws' })).toThrow(/ML_ONLINE_APP_URL/);
  });
});
