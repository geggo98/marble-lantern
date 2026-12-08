/**
 * storageRisk (P2 spec, "Persistence request and storage risk"; criterion 11). Expected values: the four results of the spec; the iPhone Safari user agent
 * string is a real one (iOS 18, Safari 18), not produced by the code; `persisted()` answers come from fakes written from the Storage Standard
 * (a promise of a boolean). The function reads only: the fakes record any call to `persist` and fail the test.
 */
import { describe, expect, it, vi } from 'vitest';
import { storageRisk } from './storage-risk.ts';

const IPHONE_SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const DESKTOP_CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const IOS_CHROME = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0.6723.90 Mobile/15E148 Safari/604.1';
const none = () => ({ matches: false });

describe('criterion 11: storageRisk', () => {
  it('iPhone Safari in a tab is ios-safari-tab, whatever persisted() says', async () => {
    const persisted = vi.fn(async () => true);
    expect(await storageRisk({ navigator: { userAgent: IPHONE_SAFARI, storage: { persisted } }, matchMedia: none })).toBe('ios-safari-tab');
  });
  it('iPhone Safari from the home screen (standalone) is judged by persisted()', async () => {
    expect(await storageRisk({ navigator: { userAgent: IPHONE_SAFARI, standalone: true, storage: { persisted: async () => true } }, matchMedia: none })).toBe('persisted');
    expect(await storageRisk({ navigator: { userAgent: IPHONE_SAFARI, storage: { persisted: async () => false } }, matchMedia: () => ({ matches: true }) })).toBe('not-persisted');
  });
  it('a browser that is not Safari on iOS gets persisted and not-persisted from persisted()', async () => {
    expect(await storageRisk({ navigator: { userAgent: DESKTOP_CHROME, storage: { persisted: async () => true } }, matchMedia: none })).toBe('persisted');
    expect(await storageRisk({ navigator: { userAgent: DESKTOP_CHROME, storage: { persisted: async () => false } }, matchMedia: none })).toBe('not-persisted');
    expect(await storageRisk({ navigator: { userAgent: IOS_CHROME, storage: { persisted: async () => false } }, matchMedia: none })).toBe('not-persisted'); // Chrome on iOS: no W-IOS in v1
  });
  it('without the Storage API, or when it throws or rejects, it is unknown', async () => {
    expect(await storageRisk({ navigator: { userAgent: DESKTOP_CHROME }, matchMedia: none })).toBe('unknown');
    expect(await storageRisk({ navigator: { userAgent: DESKTOP_CHROME, storage: {} }, matchMedia: none })).toBe('unknown');
    expect(await storageRisk({ navigator: { userAgent: DESKTOP_CHROME, storage: { persisted: async () => { throw new Error('x'); } } }, matchMedia: none })).toBe('unknown');
    expect(await storageRisk({ navigator: { userAgent: DESKTOP_CHROME, storage: { persisted: () => { throw new Error('x'); } } }, matchMedia: none })).toBe('unknown');
  });
  it('works without matchMedia', async () => {
    expect(await storageRisk({ navigator: { userAgent: IPHONE_SAFARI } })).toBe('ios-safari-tab');
  });
  it('reads only: it never calls persist or writes storage', async () => {
    const persist = vi.fn();
    const persisted = vi.fn(async () => false);
    await storageRisk({ navigator: { userAgent: DESKTOP_CHROME, storage: { persist, persisted } as never }, matchMedia: none });
    expect(persist).not.toHaveBeenCalled();
    expect(persisted).toHaveBeenCalledTimes(1);
  });
});
