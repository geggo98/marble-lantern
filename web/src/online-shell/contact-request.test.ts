// A request from the game screen to the online screens: "open the contact page of [contact]" (state 8.17) and "challenge [contact] again" (the end actions of the result card).
// Oracle: UI spec, state 8.17 ("the link to the contact page") and the gallery's end actions ("New challenge"); the routes carry no contact ID (criterion 78), so the request travels in memory.
// Contribution: kills a request that is lost when the screens mount after it, one that is taken twice, and a listener that is not told.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { onContactRequest, requestContact, takeContactRequest } from './contact-request';

afterEach(() => void takeContactRequest());

describe('contact-request', () => {
  it('keeps a request until the online screens take it, once', () => {
    requestContact({ contactId: 'c1', then: 'page' });
    expect(takeContactRequest()).toEqual({ contactId: 'c1', then: 'page' });
    expect(takeContactRequest()).toBeNull();
  });
  it('tells the listener, which is gone after it unsubscribes', () => {
    const l = vi.fn();
    const off = onContactRequest(l);
    requestContact({ contactId: 'c1', then: 'challenge' });
    expect(l).toHaveBeenCalledTimes(1);
    off();
    requestContact({ contactId: 'c2', then: 'page' });
    expect(l).toHaveBeenCalledTimes(1);
  });
  it('the newest request replaces an older one that nobody took', () => {
    requestContact({ contactId: 'c1', then: 'page' });
    requestContact({ contactId: 'c2', then: 'challenge' });
    expect(takeContactRequest()).toEqual({ contactId: 'c2', then: 'challenge' });
  });
});
