import { describe, expect, it } from 'vitest';
import { createFakeClock } from '../core/clock';
import { createDiscovery } from './index';
import { createFakeTransport } from './fakeTransport';

const FOH = {
  id: 'foh-1',
  name: 'FOH-Mac',
  port: 4780,
  version: '0.4.3',
  auth: false,
  addresses: ['192.168.1.20'],
};

function setup() {
  const transport = createFakeTransport();
  const clock = createFakeClock();
  const discovery = createDiscovery({
    transport,
    clock,
    id: 'me',
    name: 'Booth',
    version: '0.4.3',
  });
  return { transport, clock, discovery };
}

describe('Peer discovery', () => {
  it('names this computer in its view', () => {
    const { discovery } = setup();
    expect(discovery.getView().self).toBe('Booth');
  });

  it('lists a Peer it hears', () => {
    const { transport, discovery } = setup();
    discovery.start();
    transport.hear(FOH);
    expect(discovery.getView().peers).toEqual([
      { id: 'foh-1', name: 'FOH-Mac', address: '192.168.1.20', version: '0.4.3', auth: false },
    ]);
  });

  it('leaves out its own announcement', () => {
    const { transport, discovery } = setup();
    discovery.start();
    transport.hear({ ...FOH, id: 'me', name: 'Booth' });
    expect(discovery.getView().peers).toEqual([]);
  });

  it('shows the IPv4 address first and ignores addresses that are not private', () => {
    const { transport, discovery } = setup();
    discovery.start();
    transport.hear({ ...FOH, addresses: ['fe80::1', '8.8.8.8', '10.0.0.7'] });
    expect(discovery.getView().peers[0].address).toBe('10.0.0.7');
  });

  it('ignores a Peer with no private address at all', () => {
    const { transport, discovery } = setup();
    discovery.start();
    transport.hear({ ...FOH, addresses: ['8.8.8.8', '203.0.113.9'] });
    expect(discovery.getView().peers).toEqual([]);
  });

  it('drops a Peer on its goodbye', () => {
    const { transport, discovery } = setup();
    discovery.start();
    transport.hear(FOH);
    transport.hearGoodbye('foh-1');
    expect(discovery.getView().peers).toEqual([]);
  });

  it('lists Peers by name', () => {
    const { transport, discovery } = setup();
    discovery.start();
    transport.hear({ ...FOH, id: 'b', name: 'Stage' });
    transport.hear({ ...FOH, id: 'a', name: 'FOH-Mac' });
    expect(discovery.getView().peers.map((p) => p.name)).toEqual(['FOH-Mac', 'Stage']);
  });

  describe('announcing', () => {
    it('announces this NeoPrompter by name, port, version and whether a token is set', async () => {
      const { transport, discovery } = setup();
      await discovery.announce({ port: 4780, auth: true });
      expect(transport.announced).toEqual([
        { id: 'me', name: 'Booth', port: 4780, version: '0.4.3', auth: true },
      ]);
    });

    it('says nothing new when asked to announce the same thing again', async () => {
      const { transport, discovery } = setup();
      await discovery.announce({ port: 4780, auth: false });
      await discovery.announce({ port: 4780, auth: false });
      expect(transport.announced).toHaveLength(1);
      expect(transport.withdrawals).toBe(0);
    });

    it('sends a goodbye for the old announcement, then announces the new port', async () => {
      const { transport, discovery } = setup();
      await discovery.announce({ port: 4780, auth: false });
      await discovery.announce({ port: 4781, auth: false });
      expect(transport.withdrawals).toBe(1);
      expect(transport.announced.map((a) => a.port)).toEqual([4780, 4781]);
    });

    it('follows the token being set', async () => {
      const { transport, discovery } = setup();
      await discovery.announce({ port: 4780, auth: false });
      await discovery.announce({ port: 4780, auth: true });
      expect(transport.announced.map((a) => a.auth)).toEqual([false, true]);
    });

    it('sends a goodbye when the API stops', async () => {
      const { transport, discovery } = setup();
      await discovery.announce({ port: 4780, auth: false });
      await discovery.withdraw();
      await discovery.withdraw();
      expect(transport.withdrawals).toBe(1);
    });

    it('says goodbye before closing when it stops', async () => {
      const { transport, discovery } = setup();
      await discovery.announce({ port: 4780, auth: false });
      await discovery.stop();
      expect(transport.withdrawals).toBe(1);
      expect(transport.closed).toBe(true);
    });
  });

  describe('Peers that go quiet', () => {
    it('asks the network again on every tick', () => {
      const { transport, clock, discovery } = setup();
      discovery.start();
      clock.advance(60_000);
      discovery.tick();
      expect(transport.requeries).toBe(1);
    });

    it('drops a Peer that has not been heard from for three rounds', () => {
      const { transport, clock, discovery } = setup();
      discovery.start();
      transport.hear(FOH);
      clock.advance(60_000);
      discovery.tick();
      clock.advance(60_000);
      discovery.tick();
      expect(discovery.getView().peers).toHaveLength(1);
      clock.advance(60_000);
      discovery.tick();
      expect(discovery.getView().peers).toEqual([]);
    });

    it('keeps a Peer that keeps answering', () => {
      const { transport, clock, discovery } = setup();
      discovery.start();
      for (let round = 0; round < 6; round++) {
        transport.hear(FOH);
        clock.advance(60_000);
        discovery.tick();
      }
      expect(discovery.getView().peers).toHaveLength(1);
    });
  });
});
