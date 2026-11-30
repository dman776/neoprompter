import { describe, expect, it } from 'vitest';
import { createFakeClock } from '../core/clock';
import {
  createDiscovery,
  createMemoryDiscoverySettingsStore,
  MAX_COMPUTER_NAME,
  type DiscoverySettings,
  type ProbeResult,
} from './index';
import { createFakeTransport } from './fakeTransport';

const FOH = {
  id: 'foh-1',
  name: 'FOH-Mac',
  port: 4780,
  version: '0.4.3',
  auth: false,
  follow: null,
  addresses: ['192.168.1.20'],
};

function make(store: ReturnType<typeof createMemoryDiscoverySettingsStore>, newId = () => 'me') {
  const transport = createFakeTransport();
  const clock = createFakeClock();
  const discovery = createDiscovery({
    transport,
    clock,
    newId,
    defaultName: 'Booth',
    version: '0.4.3',
    store,
  });
  return { transport, clock, discovery, store };
}

function setup(saved?: Partial<DiscoverySettings>) {
  return make(createMemoryDiscoverySettingsStore(saved));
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
      {
        id: 'foh-1',
        name: 'FOH-Mac',
        address: '192.168.1.20',
        port: 4780,
        version: '0.4.3',
        auth: false,
        followable: false,
        followNote: expect.any(String),
      },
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
        { id: 'me', name: 'Booth', port: 4780, version: '0.4.3', auth: true, follow: null },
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
      expect(store.load()).toEqual({
        id: 'me',
        enabled: false,
        name: 'FOH',
        sharing: false,
        manual: [],
      });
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
        follow: null,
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
        follow: null,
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

  describe('the id', () => {
    it('makes one on the first run, saves it and announces it', async () => {
      const { transport, discovery, store } = setup();
      await discovery.start();
      await discovery.announce({ port: 4780, auth: false });
      expect(transport.announced[0].id).toBe('me');
      expect(store.load().id).toBe('me');
    });

    it('keeps a saved id and does not make another', async () => {
      const made: string[] = [];
      const store = createMemoryDiscoverySettingsStore({ id: 'saved-1' });
      const { transport, discovery } = make(store, () => (made.push('x'), 'other'));
      await discovery.start();
      await discovery.announce({ port: 4780, auth: false });
      expect(transport.announced[0].id).toBe('saved-1');
      expect(made).toEqual([]);
    });

    it('is the same on the next launch', async () => {
      const store = createMemoryDiscoverySettingsStore();
      const first = make(store, () => 'first');
      await first.discovery.start();
      await first.discovery.announce({ port: 4780, auth: false });
      const second = make(store, () => 'second');
      await second.discovery.start();
      await second.discovery.announce({ port: 4780, auth: false });
      expect(second.transport.announced[0].id).toBe('first');
    });

    it('cannot be changed from Preferences', async () => {
      const { discovery, store } = setup();
      await discovery.apply({ id: 'hacked' } as never);
      expect(store.load().id).toBe('me');
    });
  });

  describe('identity', () => {
    it('gives the id and the name Peers see, for the hello of a Master', async () => {
      const { discovery } = setup();
      expect(discovery.identity()).toEqual({ id: 'me', name: 'Booth' });
      await discovery.apply({ name: 'FOH Mac' });
      expect(discovery.identity()).toEqual({ id: 'me', name: 'FOH Mac' });
    });
  });

  describe('sharing', () => {
    async function running(auth: boolean, saved?: Partial<DiscoverySettings>) {
      const s = setup(saved);
      await s.discovery.start();
      await s.discovery.announce({ port: 4780, auth });
      return s;
    }

    it('is off by default, and cannot be switched on without a token', async () => {
      const { discovery } = await running(false);
      expect(discovery.getView()).toMatchObject({ sharing: false, canShare: false });
      expect((await discovery.apply({ sharing: true })).sharing).toBe(false);
    });

    it('can be switched on once a token is set, and says so on the network', async () => {
      const { transport, discovery } = await running(true);
      expect(discovery.getView().canShare).toBe(true);
      expect((await discovery.apply({ sharing: true })).sharing).toBe(true);
      expect(transport.announced.at(-1)).toMatchObject({ auth: true, follow: 1 });
      expect(transport.withdrawals).toBe(1);
    });

    it('does not announce that it can be followed while sharing is off', async () => {
      const { transport } = await running(true);
      expect(transport.announced[0].follow).toBeNull();
    });

    it('stops saying so when it is switched off', async () => {
      const { transport, discovery } = await running(true);
      await discovery.apply({ sharing: true });
      await discovery.apply({ sharing: false });
      expect(transport.announced.at(-1)).toMatchObject({ follow: null });
    });

    it('is switched off, saved off and announced without it when the token is cleared', async () => {
      const { transport, discovery, store } = await running(true);
      await discovery.apply({ sharing: true });
      await discovery.announce({ port: 4780, auth: false });
      expect(discovery.getView()).toMatchObject({ sharing: false, canShare: false });
      expect(store.load().sharing).toBe(false);
      expect(transport.announced.at(-1)).toMatchObject({ auth: false, follow: null });
    });

    it('is kept across a restart while the token is still set', async () => {
      const { transport } = await running(true, { sharing: true });
      expect(transport.announced[0]).toMatchObject({ follow: 1 });
    });

    it('is switched off at start when the token was cleared while the app was closed', async () => {
      const { transport, store } = await running(false, { sharing: true });
      expect(transport.announced[0]).toMatchObject({ follow: null });
      expect(store.load().sharing).toBe(false);
    });

    it('says nothing about it while the API is not running', async () => {
      const { transport, discovery } = await running(true, { sharing: true });
      await discovery.withdraw();
      expect(transport.withdrawals).toBe(1);
      expect(transport.announced).toHaveLength(1);
    });
  });

  describe('Peers that can be followed', () => {
    it('can follow a Peer that shares in a version it knows', () => {
      const { transport, discovery } = setup();
      discovery.start();
      transport.hear({ ...FOH, follow: 1 });
      expect(discovery.getView().peers[0]).toMatchObject({
        followable: true,
        followNote: 'Can be followed',
      });
    });

    it('says why a Peer that announces no sharing cannot be followed', () => {
      const { transport, discovery } = setup();
      discovery.start();
      transport.hear({ ...FOH, follow: null });
      const peer = discovery.getView().peers[0];
      expect(peer.followable).toBe(false);
      expect(peer.followNote).toContain('sharing is off');
      expect(peer.followNote).toContain('older');
    });

    it('says a Peer needs a newer version when it shares in one this app does not know', () => {
      const { transport, discovery } = setup();
      discovery.start();
      transport.hear({ ...FOH, follow: 2 });
      const peer = discovery.getView().peers[0];
      expect(peer.followable).toBe(false);
      expect(peer.followNote).toContain('newer version');
    });
  });

  describe('Peers: where to reach them', () => {
    it('gives the port a Peer announced, so it can be followed', () => {
      const { transport, discovery } = setup();
      discovery.start();
      transport.hear({ ...FOH, port: 4791 });
      expect(discovery.getView().peers[0].port).toBe(4791);
    });
  });

  describe('while this NeoPrompter follows another', () => {
    async function sharing() {
      const s = setup({ sharing: true });
      await s.discovery.start();
      await s.discovery.announce({ port: 4780, auth: true });
      return s;
    }

    it('stops saying it can be followed, so nobody follows a Slave', async () => {
      const { transport, discovery } = await sharing();
      expect(transport.announced.at(-1)).toMatchObject({ follow: 1 });
      await discovery.setFollowing(true);
      expect(transport.announced.at(-1)).toMatchObject({ follow: null, auth: true });
    });

    it('is not sharing, and cannot share, but keeps what the Operator chose', async () => {
      const { discovery, store } = await sharing();
      await discovery.setFollowing(true);
      expect(discovery.getView()).toMatchObject({
        sharing: false,
        canShare: false,
        followingAnother: true,
      });
      expect(store.load().sharing).toBe(true);
    });

    it('refuses to switch sharing on, and does not forget it was off', async () => {
      const { discovery, store, transport } = setup();
      await discovery.start();
      await discovery.announce({ port: 4780, auth: true });
      await discovery.setFollowing(true);
      await discovery.apply({ sharing: true });
      expect(store.load().sharing).toBe(false);
      expect(transport.announced.at(-1)?.follow).toBeNull();
    });

    it('goes back to sharing when it stops following', async () => {
      const { transport, discovery } = await sharing();
      await discovery.setFollowing(true);
      await discovery.setFollowing(false);
      expect(discovery.getView()).toMatchObject({ sharing: true, followingAnother: false });
      expect(transport.announced.at(-1)).toMatchObject({ follow: 1 });
    });

    it('says nothing new when told it is following twice', async () => {
      const { transport, discovery } = await sharing();
      await discovery.setFollowing(true);
      const count = transport.announced.length;
      await discovery.setFollowing(true);
      expect(transport.announced).toHaveLength(count);
    });
  });
});

describe('Peers added by address', () => {
  const MASTER: ProbeResult = {
    kind: 'ok',
    id: 'master-1',
    name: 'DQMacPro',
    version: '0.5.2',
    auth: true,
    follow: 1,
  };

  function withProbe(initial: ProbeResult = MASTER, saved?: Partial<DiscoverySettings>) {
    const store = createMemoryDiscoverySettingsStore(saved);
    const transport = createFakeTransport();
    const clock = createFakeClock();
    const asked: Array<{ address: string; port: number; token: string }> = [];
    const kept: Record<string, string> = {};
    let answer = initial;
    const discovery = createDiscovery({
      transport,
      clock,
      newId: () => 'me',
      defaultName: 'Booth',
      version: '0.5.2',
      store,
      probe: async (address, port, token) => {
        asked.push({ address, port, token });
        return answer;
      },
      tokenFor: (id) => kept[id] ?? '',
      rememberToken: (id, token) => (kept[id] = token),
    });
    return {
      discovery,
      store,
      asked,
      kept,
      transport,
      answer: (next: ProbeResult) => (answer = next),
    };
  }

  it('lists a Peer added by address, as the Peer says it is, and keeps it', async () => {
    const { discovery, store } = withProbe();
    const result = await discovery.addManual({ address: '192.168.0.112' });
    expect(result.ok).toBe(true);
    expect(discovery.getView().peers).toEqual([
      {
        id: 'master-1',
        name: 'DQMacPro',
        address: '192.168.0.112',
        port: 4780,
        version: '0.5.2',
        auth: true,
        followable: true,
        followNote: 'Can be followed',
        manual: true,
      },
    ]);
    expect(store.load().manual).toEqual([{ address: '192.168.0.112', port: 4780, id: 'master-1' }]);
  });

  it('asks again on every tick and says when the Peer stops answering', async () => {
    const { discovery, answer } = withProbe();
    await discovery.addManual({ address: '192.168.0.112', port: 4781 });
    answer({ kind: 'unreachable' });
    await discovery.tick();
    expect(discovery.getView().peers[0]).toMatchObject({
      name: 'DQMacPro',
      followable: false,
      followNote: 'Not answering',
    });
    answer(MASTER);
    await discovery.tick();
    expect(discovery.getView().peers[0]).toMatchObject({ followable: true });
  });

  it('shows saved Peers again at start, asking with the token it kept', async () => {
    const { discovery, asked, kept } = withProbe(MASTER, {
      manual: [{ address: '192.168.0.112', port: 4780, id: 'master-1' }],
    });
    kept['master-1'] = 'secret';
    await discovery.start();
    expect(asked).toEqual([{ address: '192.168.0.112', port: 4780, token: 'secret' }]);
    expect(discovery.getView().peers[0]).toMatchObject({ name: 'DQMacPro', manual: true });
  });

  it('keeps the token typed when adding, so following does not ask again', async () => {
    const { discovery, asked, kept } = withProbe();
    await discovery.addManual({ address: '192.168.0.112', token: ' secret ' });
    expect(asked[0].token).toBe('secret');
    expect(kept).toEqual({ 'master-1': 'secret' });
  });

  it('asks for the token when the Peer wants one, and adds nothing', async () => {
    const { discovery, store } = withProbe({ kind: 'needsToken' });
    const result = await discovery.addManual({ address: '192.168.0.112' });
    expect(result).toEqual({
      ok: false,
      needsToken: true,
      message: 'It needs the access token',
    });
    expect(store.load().manual).toEqual([]);
    expect(discovery.getView().peers).toEqual([]);
  });

  it('says so when nothing answers', async () => {
    const { discovery } = withProbe({ kind: 'unreachable' });
    const result = await discovery.addManual({ address: '192.168.0.112' });
    expect(result).toMatchObject({
      ok: false,
      message: expect.stringContaining('Nothing answered'),
    });
  });

  it('only accepts an IP address on the local network, and never asks otherwise', async () => {
    const { discovery, asked } = withProbe();
    for (const address of ['8.8.8.8', 'example.com', '', '192.168.0.1%en0']) {
      const result = await discovery.addManual({ address });
      expect(result.ok).toBe(false);
    }
    expect(asked).toEqual([]);
  });

  it('refuses a bad port, a repeat, and this computer itself', async () => {
    const { discovery } = withProbe();
    expect((await discovery.addManual({ address: '192.168.0.112', port: 80 })).ok).toBe(false);
    expect((await discovery.addManual({ address: '192.168.0.112' })).ok).toBe(true);
    expect((await discovery.addManual({ address: '192.168.0.112' })).ok).toBe(false);
    const self = withProbe({ ...MASTER, id: 'me' } as ProbeResult);
    expect(await self.discovery.addManual({ address: '192.168.0.113' })).toEqual({
      ok: false,
      message: 'That is this computer',
    });
  });

  it('removes a Peer added by address', async () => {
    const { discovery, store } = withProbe();
    await discovery.addManual({ address: '192.168.0.112' });
    expect(discovery.removeManual('192.168.0.112', 4780).peers).toEqual([]);
    expect(store.load().manual).toEqual([]);
  });

  it('lists a Peer once when the network finds it too', async () => {
    const { discovery, transport } = withProbe();
    await discovery.start();
    await discovery.addManual({ address: '192.168.0.112' });
    transport.hear({
      id: 'master-1',
      name: 'DQMacPro',
      port: 4780,
      version: '0.5.2',
      auth: true,
      follow: 1,
      addresses: ['192.168.0.112'],
    });
    const peers = discovery.getView().peers;
    expect(peers).toHaveLength(1);
    expect(peers[0].manual).toBeUndefined();
  });
});
