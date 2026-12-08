// A TCP-level forwarder for the WebSocket upgrade of the browser tests of the online mode: it passes a connection to the local signalling service and
// adds the header `CF-Connecting-IP` with a fixed documentation address (RFC 5737, TEST-NET-1). Reason: the service keys its IP pseudonym on that header,
// and a `turn` request needs a peer from ANOTHER pseudonym (P3 spec, "TURN credentials"); two browsers on one machine share the address 127.0.0.1, so a
// `turn` request would always fail with `no_peer` (relay line C) and never reach `turn_unavailable` (line A) that criterion 41 expects. A browser cannot
// set the header itself. The forwarder rewrites only the request head; everything after it is piped byte for byte, so the upgrade, the frames and the
// `Origin` check of the service are the ones of a direct connection. Test code only: nothing here ships.
import http from 'node:http';
import net from 'node:net';

export interface IpProxy {
  stop(): Promise<void>;
}

export function startIpProxy(listen: { port: number }, target: { host: string; port: number }, ip: string): Promise<IpProxy> {
  const server = http.createServer((_req, res) => {
    res.statusCode = 426; // upgrade required: only WebSocket connections are forwarded
    res.end();
  });
  const open = new Set<net.Socket>();
  server.on('upgrade', (req, client: net.Socket, head: Buffer) => {
    const up = net.connect(target.port, target.host);
    open.add(client);
    open.add(up);
    const drop = (): void => {
      client.destroy();
      up.destroy();
      open.delete(client);
      open.delete(up);
    };
    client.on('error', drop);
    up.on('error', drop);
    client.on('close', drop);
    up.on('close', drop);
    up.on('connect', () => {
      const lines = [`${req.method} ${req.url} HTTP/1.1`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        if (req.rawHeaders[i]!.toLowerCase() !== 'cf-connecting-ip') lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
      }
      lines.push(`CF-Connecting-IP: ${ip}`);
      up.write(`${lines.join('\r\n')}\r\n\r\n`);
      if (head.length > 0) up.write(head);
      up.pipe(client);
      client.pipe(up);
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(listen.port, '127.0.0.1', () =>
      resolve({
        stop: () =>
          new Promise<void>((done) => {
            for (const s of open) s.destroy();
            server.close(() => done());
          }),
      }),
    );
  });
}
