// Chromium without the mDNS names for host candidates (feature `WebRtcHideLocalIpsWithMdns`).
// Origin: on 2026-12-19 the first `page.goto` of the test after a pairing test hung for 50 to 58 s (`online-ui-game.spec.ts`, criteria 58, 59 and 69 and R15, criteria 86 and 87, at the 45 s limit of
// `pairAndGoOnline`). Earlier, `online-ui-saved.spec.ts` met the same stall and worked around it with a browser per test. A sample of the browser's processes during the stall showed the network service's IO thread
// in `close()` for the whole 2 s sample (`guarded_close_np`, 1757 of 1757 samples), and `lsof` showed about 50 UDP sockets on port 5353 in that process. With the mDNS responder on, Chromium opens such a multicast
// socket per network interface for the peer connections of a page; the closing of them after the contexts have closed blocks the one IO thread, so no request of any new context leaves the browser until it is done.
// The development machine had 47 interfaces (ten `vmenet` and ten `bridge10x` from virtual machines among them).
// Measured on that machine: the pair of tests took 3.0 min with 50.5 s for the second `goto`, and 59.7 s with 7 ms for it, without the feature.
// Rationale: the browser suite tests the transport and the screens, not the browser's choice between a name and an address for a host candidate. Without the names the candidates are addresses of the interfaces,
// which the transport accepts (private addresses stay, transport spec, "Candidates"). The shipped page is not changed; only the browser of the tests is.
// Limits: Chromium only; Firefox and WebKit were not measured. On a machine with few interfaces the stall is short, so the flag does not matter there. The suite no longer runs a candidate name of the form
// `<id>.local` through the browser; the unit tests of `session.ts` cover that form (`session-bounds.test.ts`).
export const CHROMIUM_ARGS: string[] = ['--disable-features=WebRtcHideLocalIpsWithMdns'];
