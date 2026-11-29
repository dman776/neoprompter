import { describe, expect, it } from 'vitest';
import { createFakeClock } from '../core/clock';
import {
  createDiscovery,
  createMemoryDiscoverySettingsStore,
  MAX_COMPUTER_NAME,
  type DiscoverySettings,
} from './index';
import { createFakeTransport } from './fakeTransport';

const FOH = {
  id: 'foh-1',
  name: 'FOH-Mac',
  port: 4780,
  version: '0.4.3',
  auth: false,
  addresses: ['192.168.1.20'],
};

function setup(saved?: Partial<DiscoverySettings>) {
  const transport = createFakeTransport();
  const clock = createFakeClock();
  const store = createMemoryDiscoverySettingsStore(saved);
  const discovery = createDiscovery({
    transport,
    clock,
    id: 'me',
    defaultName: 'Booth',
    version: '0.4.3',
    store,
  });
  return { transport, clock, discovery, store };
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
      await discovery.start();
      await discovery.announce({ port: 4780, auth: true });
      expect(transport.announced).toEqual([
        { id: 'me', name: 'Booth', port: 4780, version: '0.4.3', auth: true },
      ]);
    });

    it('says nothing new when asked to announce the same thing again', async () => {
      const { transport, discovery } = setup();
      await discovery.start();
      await discovery.announce({ port: 4780, auth: false });
      await discovery.announce({ port: 4780, auth: false });
      expect(transport.announced).toHaveLength(1);
      expect(transport.withdrawals).toBe(0);
    });

    it('sends a goodbye for the old announcement, then announces the new port', async () => {
      const { transport, discovery } = setup();
      await discovery.start();
      await discovery.announce({ port: 4780, auth: false });
      await discovery.announce({ port: 4781, auth: false });
      expect(transport.withdrawals).toBe(1);
      expect(transport.announced.map((a) => a.port)).toEqual([4780, 4781]);
    });

    it('follows the token being set', async () => {
      const { transport, discovery } = setup();
      await discovery.start();
      await discovery.announce({ port: 4780, auth: false });
      await discovery.announce({ port: 4780, auth: true });
      expect(transport.announced.map((a) => a.auth)).toEqual([false, true]);
    });

    it('sends a goodbye when the API stops', async () => {
      const { transport, discovery } = setup();
      await discovery.start();
      await discovery.announce({ port: 4780, auth: false });
      await discovery.withdraw();
      await discovery.withdraw();
      expect(transport.withdrawals).toBe(1);
    });

    it('says goodbye before closing when it stops', async () => {
      const { transport, discovery } = setup();
      await discovery.start();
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

  describe('settings', () => {
    it('is on by default and goes by the computer name', () => {
      const { discovery } = setup();
      expect(discovery.getView()).toMatchObject({
        enabled: true,
        name: '',
        self: 'Booth',
        defaultName: 'Booth',
      });
    });

    it('loads a saved name and a saved off state', () => {
      const { transport, discovery } = setup({ enabled: false, name: 'FOH' });
      discovery.start();
      expect(discovery.getView()).toMatchObject({ enabled: false, name: 'FOH', self: 'FOH' });
      expect(transport.browses).toBe(0);
    });

    it('trims a Computer name, and a blank one goes back to the computer name', async () => {
      const { discovery } = setup();
      expect((await discovery.apply({ name: '  Stage left  ' })).self).toBe('Stage left');
      expect((await discovery.apply({ name: '   ' })).self).toBe('Booth');
    });

    it('caps the length of a Computer name', async () => {
      const { discovery } = setup();
      const view = await discovery.apply({ name: 'x'.repeat(MAX_COMPUTER_NAME + 20) });
      expect(view.self).toHaveLength(MAX_COMPUTER_NAME);
    });

    it('saves what it was given', async () => {
      const { discovery, store } = setup();
      await discovery.apply({ name: 'FOH', enabled: false });
      expect(store.load()).toEqual({ enabled: false, name: 'FOH' });
    });

    it('announces under a new name after a goodbye for the old one', async () => {
      const { transport, discovery } = setup();
      discovery.start();
      await discovery.announce({ port: 4780, auth: false });
      await discovery.apply({ name: 'FOH' });
      expect(transport.withdrawals).toBe(1);
      expect(transport.announced.map((a) => a.name)).toEqual(['Booth', 'FOH']);
    });

    it('says nothing new when the name did not change', async () => {
      const { transport, discovery } = setup();
      discovery.start();
      await discovery.announce({ port: 4780, auth: false });
      await discovery.apply({ name: '' });
      expect(transport.announced).toHaveLength(1);
      expect(transport.withdrawals).toBe(0);
    });
  });

  describe('switched off', () => {
    async function running() {
      const s = setup();
      s.discovery.start();
      await s.discovery.announce({ port: 4780, auth: true });
      s.transport.hear(FOH);
      return s;
    }

    it('says goodbye, stops listening and forgets the Peers', async () => {
      const { transport, discovery } = await running();
      const view = await discovery.apply({ enabled: false });
      expect(transport.withdrawals).toBe(1);
      expect(transport.closed).toBe(true);
      expect(view.peers).toEqual([]);
    });

    it('sends and asks for nothing at all', async () => {
      const { transport, clock, discovery } = await running();
      await discovery.apply({ enabled: false });
      const quiet = { ...transport, announced: [...transport.announced] };
      clock.advance(60_000);
      discovery.tick();
      await discovery.announce({ port: 4781, auth: false });
      await discovery.apply({ name: 'FOH' });
      expect(transport.requeries).toBe(quiet.requeries);
      expect(transport.announced).toEqual(quiet.announced);
      expect(transport.browses).toBe(1);
    });

    it('does not announce or listen when it starts off', async () => {
      const { transport, discovery } = setup({ enabled: false });
      discovery.start();
      await discovery.announce({ port: 4780, auth: false });
      expect(transport.announced).toEqual([]);
      expect(transport.browses).toBe(0);
    });

    it('announces the latest port and name again when switched back on', async () => {
      const { transport, discovery } = await running();
      await discovery.apply({ enabled: false });
      await discovery.announce({ port: 4781, auth: false });
      await discovery.apply({ name: 'FOH', enabled: true });
      expect(transport.browses).toBe(2);
      expect(transport.announced.at(-1)).toEqual({
        id: 'me',
        name: 'FOH',
        port: 4781,
        version: '0.4.3',
        auth: false,
      });
    });

    it('says nothing when switched off and the API stops', async () => {
      const { transport, discovery } = await running();
      await discovery.apply({ enabled: false });
      await discovery.withdraw();
      expect(transport.withdrawals).toBe(1);
    });
  });

  describe('when the network cannot be searched', () => {
    async function running() {
      const s = setup();
      await s.discovery.start();
      await s.discovery.announce({ port: 4780, auth: true });
      s.transport.hear(FOH);
      return s;
    }

    it('says there is no error while all is well', async () => {
      const { discovery } = await running();
      expect(discovery.getView().error).toBeNull();
    });

    it('says why when another program holds the discovery port', async () => {
      const { transport, discovery } = await running();
      transport.fail('bind EADDRINUSE 0.0.0.0:5353');
      expect(discovery.getView().error).toContain('5353');
    });

    it('points at the local network permission when macOS refuses the route', async () => {
      const { transport, discovery } = await running();
      transport.fail('send EHOSTUNREACH 224.0.0.251:5353');
      expect(discovery.getView().error).toContain('System Settings');
    });

    it('says plainly when there is no network', async () => {
      const { transport, discovery } = await running();
      transport.fail('send ENETUNREACH 224.0.0.251:5353');
      expect(discovery.getView().error).toContain('no network');
    });

    it('passes on any other reason as it was given', async () => {
      const { transport, discovery } = await running();
      transport.fail('something odd');
      expect(discovery.getView().error).toBe('something odd');
    });

    it('keeps the Peers it has and the settings it has', async () => {
      const { transport, discovery } = await running();
      transport.fail('bind EADDRINUSE 0.0.0.0:5353');
      expect(discovery.getView()).toMatchObject({ enabled: true, self: 'Booth' });
      expect(discovery.getView().peers).toHaveLength(1);
    });

    it('shows an announce that failed instead of throwing', async () => {
      const { transport, discovery } = setup();
      await discovery.start();
      transport.rejectNextAnnounce = 'send EHOSTUNREACH 224.0.0.251:5353';
      await discovery.announce({ port: 4780, auth: false });
      expect(discovery.getView().error).toContain('System Settings');
    });

    it('tries again on the next tick, with the latest port, name and token', async () => {
      const { transport, clock, discovery } = await running();
      transport.fail('bind EADDRINUSE 0.0.0.0:5353');
      clock.advance(60_000);
      await discovery.tick();
      expect(transport.browses).toBe(2);
      expect(transport.announced.at(-1)).toEqual({
        id: 'me',
        name: 'Booth',
        port: 4780,
        version: '0.4.3',
        auth: true,
      });
      expect(discovery.getView().error).toBeNull();
    });

    it('does not restart on a tick when nothing is wrong', async () => {
      const { transport, clock, discovery } = await running();
      clock.advance(60_000);
      await discovery.tick();
      expect(transport.browses).toBe(1);
      expect(transport.requeries).toBe(1);
    });

    it('shows the error again when the retry fails too', async () => {
      const { transport, clock, discovery } = await running();
      transport.fail('bind EADDRINUSE 0.0.0.0:5353');
      transport.rejectNextAnnounce = 'bind EADDRINUSE 0.0.0.0:5353';
      clock.advance(60_000);
      await discovery.tick();
      expect(discovery.getView().error).toContain('5353');
    });

    it('clears the error when a Peer is heard', async () => {
      const { transport, discovery } = await running();
      transport.fail('bind EADDRINUSE 0.0.0.0:5353');
      transport.hear({ ...FOH, id: 'stage', name: 'Stage' });
      expect(discovery.getView().error).toBeNull();
    });

    it('ignores an error when switched off', async () => {
      const { transport, discovery } = await running();
      await discovery.apply({ enabled: false });
      transport.fail('bind EADDRINUSE 0.0.0.0:5353');
      expect(discovery.getView().error).toBeNull();
    });

    it('clears the error when switched off', async () => {
      const { transport, discovery } = await running();
      transport.fail('bind EADDRINUSE 0.0.0.0:5353');
      await discovery.apply({ enabled: false });
      expect(discovery.getView().error).toBeNull();
    });
  });

  describe('when the network changes', () => {
    async function running() {
      const s = setup();
      await s.discovery.start();
      await s.discovery.announce({ port: 4780, auth: true });
      s.transport.hear(FOH);
      return s;
    }

    it('says goodbye on the old network, starts again and announces again', async () => {
      const { transport, discovery } = await running();
      await discovery.networkChanged();
      expect(transport.withdrawals).toBe(1);
      expect(transport.browses).toBe(2);
      expect(transport.announced).toHaveLength(2);
      expect(transport.announced.at(-1)).toMatchObject({ port: 4780, auth: true });
    });

    it('forgets the Peers, which may not be on the new network', async () => {
      const { discovery } = await running();
      await discovery.networkChanged();
      expect(discovery.getView().peers).toEqual([]);
    });

    it('does nothing when switched off', async () => {
      const { transport, discovery } = await running();
      await discovery.apply({ enabled: false });
      const browses = transport.browses;
      await discovery.networkChanged();
      expect(transport.browses).toBe(browses);
    });

    it('still starts again when the goodbye cannot be sent', async () => {
      const { transport, discovery } = await running();
      transport.withdraw = async () => {
        throw new Error('send ENETUNREACH 224.0.0.251:5353');
      };
      await discovery.networkChanged();
      expect(transport.browses).toBe(2);
    });
  });
});
