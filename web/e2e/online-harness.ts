// Entry of the harness bundle that e2e/online-contacts.spec.ts builds on the fly and injects into a page of the built site: the store functions that a
// browser test needs, without any user interface (the interface is phase P6). Not part of the app and never built by it.
export { probeConsent, optIn, deleteAllOnlineData } from '../src/online/contacts/store.ts';
