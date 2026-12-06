// Shared Durable Object: SQLite-backed, WebSocket Hibernation API. `core` is the signalling logic (Java/TeaVM or baseline JS).
import { DurableObject } from "cloudflare:workers";

export function makeSignalDO(getCore) {
  return class SignalDO extends DurableObject {
    async fetch(request) {
      const core = await getCore();
      const url = new URL(request.url);
      if (url.pathname === "/loop") {   // spike only: n synchronous handle+disconnect calls inside the DO, to measure in-workerd compute
        const n = +url.searchParams.get("n");
        const hex = () => [...Array(32)].map(() => "0123456789abcdef"[Math.random() * 16 | 0]).join("");
        const pool = Array.from({ length: 2000 }, hex);
        const msgs = Array.from({ length: 200 }, () => JSON.stringify({ t: "sub", tokens: [...new Set(Array.from({ length: 200 }, () => pool[Math.random() * pool.length | 0]))] }));
        const p0 = performance.now();
        for (let i = 0; i < n; i++) { const id = "L" + i; core.handle(id, msgs[i % msgs.length], 1000); core.disconnect(id); }
        const total = performance.now() - p0;
        const ts = new Float64Array(Math.min(n, 20000));
        for (let i = 0; i < ts.length; i++) { const id = "M" + i, a = performance.now(); core.handle(id, msgs[i % msgs.length], 1000); core.disconnect(id); ts[i] = (performance.now() - a) * 1000; }
        ts.sort();
        return new Response("timer delta ms: " + total.toFixed(0) + "; per call us (in workerd, performance.now): median " + ts[ts.length >> 1].toFixed(1) + " p99 " + ts[Math.floor(ts.length * 0.99)].toFixed(1) + " max " + ts[ts.length - 1].toFixed(0));
      }
      if (request.headers.get("Upgrade") !== "websocket") {
        return new Response("ok " + core.handle("probe", '{"t":"sub","tokens":[]}', Date.now()));
      }
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ id: crypto.randomUUID() });   // survives hibernation
      return new Response(null, { status: 101, webSocket: client });
    }
    async webSocketMessage(ws, message) {
      const core = await getCore();
      const id = ws.deserializeAttachment().id;
      ws.send(core.handle(id, message, Date.now()));
    }
    async webSocketClose(ws, code) {
      const core = await getCore();
      core.disconnect(ws.deserializeAttachment().id);
      ws.close(code);
    }
  };
}

export function makeWorker() {
  return {
    async fetch(request, env) {
      return env.SIGNAL.get(env.SIGNAL.idFromName("room")).fetch(request);
    },
  };
}
