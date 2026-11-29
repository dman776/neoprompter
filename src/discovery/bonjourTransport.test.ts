import { describe, expect, it } from 'vitest';
import { createBonjourTransport } from './bonjourTransport';
import type { SeenPeer } from './index';

/** Two transports in one process, talking over the real network stack's multicast loopback. */
describe('bonjour transport (real multicast loopback)', () => {
  it('lets one NeoPrompter find another and hear its goodbye', async () => {
    const a = createBonjourTransport({ hostname: 'Booth-A' });
    const b = createBonjourTransport({ hostname: 'Booth-B' });
    const heard: SeenPeer[] = [];
    const gone: string[] = [];
    a.browse({ seen: (p) => heard.push(p), gone: (id) => gone.push(id), error: () => undefined });
    await b.announce({ id: 'bbbbbb-1', name: 'FOH Mac', port: 4790, version: '9.9.9', auth: true });

    await waitFor(() => heard.some((p) => p.id === 'bbbbbb-1'));
    const peer = heard.find((p) => p.id === 'bbbbbb-1')!;
    expect(peer).toMatchObject({ name: 'FOH Mac', port: 4790, version: '9.9.9', auth: true });
    expect(peer.addresses.length).toBeGreaterThan(0);

    await b.withdraw();
    await waitFor(() => gone.includes('bbbbbb-1'));
    await a.close();
    await b.close();
  }, 15_000);
});

describe('bonjour transport heartbeat', () => {
  it('reports a Peer again on every requery, which the library alone does not', async () => {
    const a = createBonjourTransport({ hostname: 'Booth-A' });
    const b = createBonjourTransport({ hostname: 'Booth-B' });
    let hearings = 0;
    a.browse({
      seen: (p) => p.id === 'cccccc-1' && (hearings += 1),
      gone: () => undefined,
      error: () => undefined,
    });
    await b.announce({ id: 'cccccc-1', name: 'Stage', port: 4791, version: '1.0.0', auth: false });
    await waitFor(() => hearings >= 1);
    const before = hearings;
    a.requery();
    await waitFor(() => hearings > before);
    await a.close();
    await b.close();
  }, 15_000);
});

async function waitFor(condition: () => boolean, ms = 8000): Promise<void> {
  const end = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > end) throw new Error('timed out waiting for the network');
    await new Promise((r) => setTimeout(r, 50));
  }
}
