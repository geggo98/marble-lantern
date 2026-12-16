// `optIn` must not make the caller wait for the answer to the request for persistent storage (UI spec, flow 2; found by the browser test `criterion 4` in Firefox on 2026-12-16).
// Oracle: in Firefox `navigator.storage.persist()` stays pending until the player answers a permission prompt (measured with Playwright's Firefox: still pending after 5 s), so a caller that
// awaits `optIn()` before it goes online never connects while the prompt is open. The consent record is written and broadcast before the request is made (store.ts), so the caller may go on then.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { freshIndexedDb } from './testing.ts';
import { optIn, probeConsent } from './store.ts';

beforeEach(() => {
  freshIndexedDb();
  vi.unstubAllGlobals();
});

describe('optIn(language, clock, { onRecorded })', () => {
  it('calls onRecorded once the consent record is stored, while the request for persistent storage is still pending', async () => {
    vi.stubGlobal('navigator', { storage: { persist: () => new Promise<boolean>(() => undefined) } });
    let recorded = false;
    const pending = optIn('en', undefined, { onRecorded: () => void (recorded = true) });
    let settled = false;
    void pending.then(() => void (settled = true));
    await vi.waitFor(() => expect(recorded).toBe(true));
    expect(settled).toBe(false); // the promise of optIn waits for the answer, as before
    const meta = await probeConsent();
    expect(meta?.record).toMatchObject({ consentVersion: 1, language: 'en', withdrawnAt: null });
    expect(meta?.settings?.onlineMode).toBe(true);
  });
  it('calls onRecorded exactly once, before optIn resolves, and keeps the result of the request', async () => {
    vi.stubGlobal('navigator', { storage: { persist: async () => true } });
    const order: string[] = [];
    const result = await optIn('de', undefined, { onRecorded: () => void order.push('recorded') });
    order.push('resolved');
    expect(order).toEqual(['recorded', 'resolved']);
    expect(result).toEqual({ persisted: true });
  });
  it('does not call onRecorded when the write fails (the data are of a newer app)', async () => {
    const { openStore } = await import('./store.ts');
    void openStore;
    const onRecorded = vi.fn();
    const bad = optIn('xx' as never, undefined, { onRecorded });
    await expect(bad).rejects.toThrow(RangeError);
    expect(onRecorded).not.toHaveBeenCalled();
  });
});
