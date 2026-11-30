import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createHttpPeerProbe } from './httpProbe';

const servers: Server[] = [];
afterEach(() => servers.splice(0).forEach((s) => s.close()));

async function listen(handler: Parameters<typeof createServer>[1]): Promise<number> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
}

describe('Peer probe', () => {
  const status = {
    id: 'abc',
    name: 'Booth',
    version: '0.5.2',
    auth: true,
    follow: 1,
  };

  it('reads who a NeoPrompter is from its status, sending the token', async () => {
    let sent = '';
    const port = await listen((req, res) => {
      sent = String(req.headers.authorization);
      res.setHeader('content-type', 'application/json').end(JSON.stringify(status));
    });
    expect(await createHttpPeerProbe()('127.0.0.1', port, 'secret')).toEqual({
      kind: 'ok',
      ...status,
    });
    expect(sent).toBe('Bearer secret');
  });

  it('says it needs a token when the NeoPrompter answers 401', async () => {
    const port = await listen((_req, res) => res.writeHead(401).end());
    expect(await createHttpPeerProbe()('127.0.0.1', port, '')).toEqual({ kind: 'needsToken' });
  });

  it('does not take another web server for a NeoPrompter', async () => {
    const port = await listen((_req, res) => res.end('<html></html>'));
    expect(await createHttpPeerProbe()('127.0.0.1', port, '')).toEqual({ kind: 'unreachable' });
    const json = await listen((_req, res) => res.end('{"hello":1}'));
    expect(await createHttpPeerProbe()('127.0.0.1', json, '')).toEqual({ kind: 'unreachable' });
  });

  it('says nobody answered when nothing listens', async () => {
    const port = await listen((_req, res) => res.end());
    servers.pop()!.close();
    expect(await createHttpPeerProbe()('127.0.0.1', port, '')).toEqual({ kind: 'unreachable' });
  });
});
