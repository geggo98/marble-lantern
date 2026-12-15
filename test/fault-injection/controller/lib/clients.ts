// Clients of the two fault interfaces: the HTTP API of toxiproxy and the line protocol of the netem agent (netem.zsh serve-one, behind socat).
import net from 'node:net';

export type PlayerId = 'a' | 'b' | 'c';

/** Toxiproxy's HTTP API (https://github.com/Shopify/toxiproxy#http-api). */
export class Toxi {
  constructor(private readonly base = process.env.TOXIPROXY_API ?? 'http://toxiproxy:8474') {}

  private async call(method: string, path: string, body?: unknown): Promise<unknown> {
    const r = await fetch(`${this.base}${path}`, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? null : JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    const text = await r.text();
    if (!r.ok) throw new Error(`toxiproxy ${method} ${path}: HTTP ${r.status} ${text}`);
    return text === '' ? null : JSON.parse(text);
  }

  /** Enables every proxy and removes every toxic. */
  reset(): Promise<unknown> {
    return this.call('POST', '/reset');
  }
  setEnabled(player: PlayerId, enabled: boolean): Promise<unknown> {
    return this.call('POST', `/proxies/signal-${player}`, { enabled });
  }
  addToxic(player: PlayerId, t: { name: string; type: string; stream: 'upstream' | 'downstream'; attributes: Record<string, number> }): Promise<unknown> {
    return this.call('POST', `/proxies/signal-${player}/toxics`, { ...t, toxicity: 1 });
  }
  removeToxic(player: PlayerId, name: string): Promise<unknown> {
    return this.call('DELETE', `/proxies/signal-${player}/toxics/${name}`);
  }
  toxics(player: PlayerId): Promise<unknown> {
    return this.call('GET', `/proxies/signal-${player}/toxics`);
  }
}

/** The netem agent of one player: one command per line, one reply line (`ok ...` or `error ...`). */
export class Netem {
  constructor(private readonly host: string, private readonly port = 9000) {}

  send(command: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const s = net.connect(this.port, this.host);
      let buf = '';
      const timer = setTimeout(() => {
        s.destroy();
        reject(new Error(`netem agent ${this.host}: no reply to "${command}" within 15 s`));
      }, 15_000);
      s.on('connect', () => s.write(`${command}\n`));
      s.on('data', (d) => {
        buf += d.toString('utf8');
        const nl = buf.indexOf('\n');
        if (nl >= 0) {
          clearTimeout(timer);
          s.end();
          const line = buf.slice(0, nl);
          line.startsWith('ok') ? resolve(line) : reject(new Error(`netem agent ${this.host}: ${line}`));
        }
      });
      s.on('error', (e) => {
        clearTimeout(timer);
        reject(e);
      });
    });
  }
  apply = (profile: string): Promise<string> => this.send(`apply ${profile}`);
  clear = (): Promise<string> => this.send('clear');
}
