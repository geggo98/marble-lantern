// When W-IOS shows (UI spec, criterion 5; ADR 0007, rows S2 and S2b): "only in a Safari tab on iOS or iPadOS, not from the Home Screen, and at most once per app start".
// Oracle: ADR 0007 row S2: the test is `isIosSafari` and `isStandalone` of web/src/pwa/pwa.ts; "The app remembers in memory only that it showed W-IOS".
import { beforeEach, describe, expect, it } from 'vitest';
import { iosWarningDue, markIosWarningShown, resetIosWarningForTests } from './ios';

const IPHONE_SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const IPHONE_CHROME = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/126.0.0.0 Mobile/15E148 Safari/604.1';
const DESKTOP_CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const env = (userAgent: string, standalone = false, extra: object = {}) => ({
  navigator: { userAgent, platform: 'iPhone', maxTouchPoints: 5, standalone: false, ...extra } as never,
  matchMedia: ((q: string) => ({ matches: standalone && q.includes('standalone') })) as never,
});

beforeEach(resetIosWarningForTests);

describe('iosWarningDue', () => {
  it('is due in a Safari tab on an iPhone', () => {
    expect(iosWarningDue(env(IPHONE_SAFARI))).toBe(true);
  });
  it('is due in a Safari tab on an iPad that reports itself as a Mac', () => {
    expect(iosWarningDue(env(DESKTOP_CHROME.replace('Chrome/126.0.0.0 ', 'Version/17.5 '), false, { platform: 'MacIntel' }))).toBe(true);
  });
  it('is not due from the Home Screen (display-mode standalone, or navigator.standalone)', () => {
    expect(iosWarningDue(env(IPHONE_SAFARI, true))).toBe(false);
    expect(iosWarningDue(env(IPHONE_SAFARI, false, { standalone: true }))).toBe(false);
  });
  it('is not due in other browsers on iOS (ADR 0007: "Other browsers on iOS and iPadOS get no W-IOS in v1") and not on a desktop', () => {
    expect(iosWarningDue(env(IPHONE_CHROME))).toBe(false);
    expect(iosWarningDue(env(DESKTOP_CHROME, false, { platform: 'MacIntel', maxTouchPoints: 0 }))).toBe(false);
  });
  it('is due at most once per app start: after it was shown it is not due again, until the page loads anew', () => {
    expect(iosWarningDue(env(IPHONE_SAFARI))).toBe(true);
    markIosWarningShown();
    expect(iosWarningDue(env(IPHONE_SAFARI))).toBe(false);
    resetIosWarningForTests(); // a new page load
    expect(iosWarningDue(env(IPHONE_SAFARI))).toBe(true);
  });
  it('asking does not mark it as shown: only the caller that shows it marks it', () => {
    iosWarningDue(env(IPHONE_SAFARI));
    expect(iosWarningDue(env(IPHONE_SAFARI))).toBe(true);
  });
});
