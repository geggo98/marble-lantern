// Init script of the browser tests of the online mode (playwright.online.config.ts): it runs in every page before the page's own scripts and
// records what the page does with the network and with other tabs. Playwright serialises the function, so it must not use anything outside itself.
//
// What it records (all on `window`, read by the tests with `page.evaluate`):
//   __wsCount / __sockets   the WebSocket constructor calls and the sockets themselves (to read `readyState`), without the development server's hot-reload socket
//   __pcCount / __pcs / __pcConfigs   the RTCPeerConnection constructor calls, the connections, their configurations as JSON
//   __sent                  every frame handed to `WebSocket.send`: `{ at, t, rs }` with `at` from `performance.now()`, `t` the message type and `rs` the socket's `readyState`
//                           at that moment (a frame on a socket with `rs` 2 or 3 is discarded by the browser and never reaches the service)
//   __wire                  the identifiers that the page itself put on the wire (tokens, connection and mailbox IDs, capabilities, verifiers):
//                           the ground truth for the privacy test of criterion 44, taken from the frames and not from the code that derives them
//   __bc                    every BroadcastChannel message that the page posted: `{ name, json }`, byte arrays as base64url and hex
//   __errors                error events, unhandled rejections and console errors and warnings
//   __candidates            the remote candidates that the page added or read from a remote description
//   __locks                 every `navigator.locks.request` call: `{ name, steal, ifAvailable }`
// Limits: a page can bypass the wrappers with a reference taken before the script ran; the application code does not.
export function instrument(): void {
  const w = window as unknown as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  w.__sent = [];
  w.__sockets = [];
  w.__pcs = [];
  w.__wsCount = 0;
  w.__pcCount = 0;
  w.__pcConfigs = [];
  w.__wire = [];
  w.__bc = [];
  w.__errors = [];
  w.__candidates = [];
  w.__locks = [];

  const wireKeys = ['tokens', 'token', 'connId', 'inviteId', 'cap', 'verifier'];
  const noteWire = (msg: Record<string, unknown>): void => {
    for (const k of wireKeys) {
      const v = msg[k];
      if (typeof v === 'string' && v.length >= 16) w.__wire.push(v);
      else if (Array.isArray(v)) for (const x of v) if (typeof x === 'string' && x.length >= 16) w.__wire.push(x);
    }
  };
  const send = WebSocket.prototype.send;
  WebSocket.prototype.send = function (this: WebSocket, d: string | ArrayBuffer | Blob | ArrayBufferView<ArrayBuffer>) {
    // the development server's hot-reload socket sends its own `{"type":"ping"}` every 30 s: not a frame of the application
    try {
      if (new URL(this.url).port === location.port) return send.call(this, d);
    } catch {
      // an unparsable URL is not the hot-reload socket
    }
    let t = 'binary';
    if (typeof d === 'string') {
      try {
        if (d === '{"t":"ping"}') t = 'ping';
        else {
          const m = JSON.parse(d) as Record<string, unknown>;
          t = String(m.t);
          noteWire(m);
        }
      } catch {
        t = 'other';
      }
    }
    w.__sent.push({ at: performance.now(), t, rs: this.readyState });
    return send.call(this, d);
  };
  const WS = WebSocket;
  w.WebSocket = new Proxy(WS, {
    construct(target, args, nt) {
      const s = Reflect.construct(target, args, nt);
      // the Vite development server's own hot-reload socket goes to the page's own host and port, never to the service: it is not counted
      let own = false;
      try {
        own = new URL(String(args[0]), location.href).port === location.port;
      } catch {
        own = false;
      }
      if (!own) {
        w.__wsCount++;
        w.__sockets.push(s);
      }
      return s;
    },
  });

  const PC = RTCPeerConnection;
  w.RTCPeerConnection = new Proxy(PC, {
    construct(target, args, nt) {
      w.__pcCount++;
      w.__pcConfigs.push(JSON.stringify(args[0] ?? {}));
      const pc = Reflect.construct(target, args, nt) as RTCPeerConnection;
      w.__pcs.push(pc);
      const add = pc.addIceCandidate.bind(pc);
      pc.addIceCandidate = (c?: RTCIceCandidateInit | null) => {
        if (c && c.candidate) w.__candidates.push(c.candidate);
        return add(c as RTCIceCandidateInit);
      };
      const srd = pc.setRemoteDescription.bind(pc);
      pc.setRemoteDescription = (desc: RTCSessionDescriptionInit) => {
        for (const line of (desc.sdp ?? '').split(/\r?\n/)) if (line.startsWith('a=candidate:')) w.__candidates.push(line);
        return srd(desc);
      };
      return pc;
    },
  });

  const b64url = (b: Uint8Array): string => btoa(String.fromCharCode(...b)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
  const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  const post = BroadcastChannel.prototype.postMessage;
  BroadcastChannel.prototype.postMessage = function (this: BroadcastChannel, message: unknown) {
    try {
      const json = JSON.stringify(message, (_k, v) => (v instanceof Uint8Array ? `bytes:${b64url(v)}:${hex(v)}` : v));
      w.__bc.push({ name: this.name, json });
    } catch {
      w.__bc.push({ name: this.name, json: '"unserialisable"' });
    }
    return post.call(this, message);
  };

  if (navigator.locks) {
    const req = navigator.locks.request.bind(navigator.locks) as (...a: unknown[]) => Promise<unknown>;
    (navigator.locks as unknown as { request: (...a: unknown[]) => Promise<unknown> }).request = (...args: unknown[]) => {
      const opts = args.length >= 3 ? (args[1] as { steal?: boolean; ifAvailable?: boolean }) : {};
      w.__locks.push({ name: String(args[0]), steal: opts.steal === true, ifAvailable: opts.ifAvailable === true });
      return req(...args);
    };
  }

  window.addEventListener('error', (e) => w.__errors.push(String(e.message)));
  window.addEventListener('unhandledrejection', (e) => w.__errors.push(String((e.reason as Error | undefined)?.message ?? e.reason)));
  for (const level of ['error', 'warn'] as const) {
    const orig = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      w.__errors.push(args.map((a) => (a instanceof Error ? a.message : String(a))).join(' '));
      orig(...args);
    };
  }
}
