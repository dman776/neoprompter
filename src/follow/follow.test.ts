import { describe, expect, it } from 'vitest';
import type { Command } from '../core';
import { createFollowClient, type MasterRef } from './index';
import { createFakeScheduler, createFakeTransport, sampleScript } from './fakes';
import { createMemoryFollowSettingsStore } from './settings';

const FOH: MasterRef = {
  id: 'master-1',
  name: 'FOH Mac',
  address: '192.168.1.20',
  port: 4780,
  token: 'abc',
};
const hello = { protocol: 1, masterId: 'master-1', name: 'FOH Mac', revision: 1, mode: 'run' };
const state = (over: Record<string, unknown> = {}) => ({
  revision: 1,
  mode: 'run',
  playing: false,
  direction: 'forward',
  speedLevel: 3,
  anchor: { line: 0, fraction: 0 },
  rate: 0,
  at: 1000,
  ...over,
});
/** A promise chain of a few awaits has settled. */
const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

function setup(saved?: Parameters<typeof createMemoryFollowSettingsStore>[0]) {
  const transport = createFakeTransport();
  const scheduler = createFakeScheduler();
  const store = createMemoryFollowSettingsStore(saved);
  const dispatched: Command[] = [];
  const notices: string[] = [];
  const client = createFollowClient({
    transport,
    scheduler,
    store,
    dispatch: (c) => dispatched.push(c),
    notify: (text) => notices.push(text),
    ownName: () => 'Stage-PC',
  });
  /** Follow FOH and let it connect, hear hello and get its first state. */
  async function connected(master = FOH) {
    const done = client.follow(master);
    await settle();
    transport.streams.at(-1)!.emit('hello', hello);
    await settle();
    transport.streams.at(-1)!.emit('state', state());
    await settle();
    await done;
    return transport.streams.at(-1)!;
  }
  const types = () => dispatched.map((c) => c.type);
  return { transport, scheduler, store, dispatched, notices, client, connected, types };
}

describe('the follow client: connecting', () => {
  it('opens the stream with the token and gives its own name', async () => {
    const { transport, client } = setup();
    void client.follow(FOH);
    await settle();
    expect(transport.streams).toHaveLength(1);
    expect(transport.streams[0].master).toMatchObject({
      address: '192.168.1.20',
      port: 4780,
      token: 'abc',
    });
    expect(transport.streams[0].ownName).toBe('Stage-PC');
  });

  it('fetches the Script after hello, starts following, then sends the first state', async () => {
    const { client, connected, dispatched, transport } = setup();
    await connected();
    expect(transport.scriptFetches).toHaveLength(1);
    expect(dispatched).toEqual([
      { type: 'startFollowing', name: 'FOH Mac', script: sampleScript },
      {
        type: 'followState',
        state: {
          mode: 'run',
          playing: false,
          direction: 'forward',
          speedLevel: 3,
          anchor: { line: 0, fraction: 0 },
          rate: 0,
        },
      },
    ]);
    expect(client.getView()).toEqual({
      status: 'following',
      master: { id: 'master-1', name: 'FOH Mac' },
      reason: null,
    });
  });

  it('sends each state the Master sends as it comes, without the revision and the clock', async () => {
    const { connected, dispatched } = setup();
    const stream = await connected();
    stream.emit('state', state({ playing: true, rate: 0.5, anchor: { line: 3, fraction: 0.25 } }));
    await settle();
    expect(dispatched.at(-1)).toEqual({
      type: 'followState',
      state: {
        mode: 'run',
        playing: true,
        direction: 'forward',
        speedLevel: 3,
        anchor: { line: 3, fraction: 0.25 },
        rate: 0.5,
      },
    });
  });

  it('fetches the Script again when the revision changes, and shows it before the state', async () => {
    const { connected, transport, dispatched } = setup();
    const stream = await connected();
    transport.scriptResult = {
      ok: true,
      revision: 2,
      script: { name: 'Sermon', lines: ['One', 'Two!'] },
    };
    stream.emit('state', state({ revision: 2, anchor: { line: 1, fraction: 0 } }));
    await settle();
    expect(transport.scriptFetches).toHaveLength(2);
    expect(dispatched.slice(-2)).toEqual([
      { type: 'followScript', script: { name: 'Sermon', lines: ['One', 'Two!'] } },
      expect.objectContaining({ type: 'followState' }),
    ]);
  });

  it('does not fetch the Script again for the same revision', async () => {
    const { connected, transport } = setup();
    const stream = await connected();
    stream.emit('state', state());
    stream.emit('state', state());
    await settle();
    expect(transport.scriptFetches).toHaveLength(1);
  });

  it('leaves the Script alone while the Master edits, and fetches it once it is back in Run mode', async () => {
    const { connected, transport, dispatched } = setup();
    const stream = await connected();
    transport.scriptResult = { ok: true, revision: 5, script: { name: 'Sermon', lines: ['x'] } };
    stream.emit('state', state({ mode: 'edit', revision: 3 }));
    stream.emit('state', state({ mode: 'edit', revision: 4 }));
    await settle();
    expect(transport.scriptFetches).toHaveLength(1);
    expect(dispatched.at(-1)).toMatchObject({ type: 'followState', state: { mode: 'edit' } });
    stream.emit('state', state({ mode: 'run', revision: 5 }));
    await settle();
    expect(transport.scriptFetches).toHaveLength(2);
    expect(dispatched.at(-2)).toMatchObject({ type: 'followScript' });
  });

  it('does not act on a state that comes before hello', async () => {
    const { client, transport, dispatched } = setup();
    void client.follow(FOH);
    await settle();
    transport.streams[0].emit('state', state());
    await settle();
    expect(dispatched).toEqual([]);
    expect(transport.scriptFetches).toHaveLength(0);
  });

  it('treats a hello from a different NeoPrompter as lost, and tries again', async () => {
    const { client, transport, scheduler } = setup();
    void client.follow(FOH);
    await settle();
    transport.streams[0].emit('hello', { ...hello, masterId: 'someone-else' });
    await settle();
    expect(client.getView().status).toBe('lost');
    expect(client.getView().reason).toContain('different NeoPrompter');
    expect(transport.streams[0].closed).toBe(true);
    expect(scheduler.pending()).toBe(1);
  });

  it('refuses a Master that speaks a newer follow protocol, and does not try again', async () => {
    const { client, transport, scheduler } = setup();
    void client.follow(FOH);
    await settle();
    transport.streams[0].emit('hello', { ...hello, protocol: 2 });
    await settle();
    expect(client.getView()).toMatchObject({ status: 'refused' });
    expect(client.getView().reason).toContain('newer version');
    expect(scheduler.pending()).toBe(0);
  });
});

describe('the follow client: losing the Master', () => {
  it('stops moving, says so once, and is lost, when it hears nothing for 3.5 seconds', async () => {
    const { connected, scheduler, dispatched, notices, client } = setup();
    await connected();
    scheduler.advance(3499);
    expect(client.getView().status).toBe('following');
    scheduler.advance(1);
    await settle();
    expect(client.getView().status).toBe('lost');
    expect(dispatched.at(-1)).toEqual({ type: 'followFreeze' });
    expect(notices).toEqual(['Lost FOH Mac']);
  });

  it('is kept alive by anything the Master sends', async () => {
    const { connected, scheduler, client } = setup();
    const stream = await connected();
    for (let i = 0; i < 5; i++) {
      scheduler.advance(3000);
      stream.emit('state', state());
      await settle();
    }
    expect(client.getView().status).toBe('following');
  });

  it('is lost when the Master says goodbye, with the reason it gave', async () => {
    const { connected, client, notices, dispatched } = setup();
    const stream = await connected();
    stream.emit('bye', { reason: 'This NeoPrompter is closing' });
    await settle();
    expect(client.getView()).toMatchObject({
      status: 'lost',
      reason: 'This NeoPrompter is closing',
    });
    expect(dispatched.at(-1)).toEqual({ type: 'followFreeze' });
    expect(notices).toEqual(['Lost FOH Mac']);
  });

  it('is lost when the stream ends without a goodbye', async () => {
    const { connected, client } = setup();
    const stream = await connected();
    stream.end();
    await settle();
    expect(client.getView().status).toBe('lost');
  });

  it('pays no attention to a stream it has already given up on', async () => {
    const { connected, client, dispatched } = setup();
    const old = await connected();
    old.end();
    await settle();
    const count = dispatched.length;
    old.emit('state', state({ playing: true, rate: 1 }));
    old.emit('bye', { reason: 'late' });
    await settle();
    expect(dispatched).toHaveLength(count);
    expect(client.getView()).toMatchObject({ status: 'lost' });
    expect(client.getView().reason).not.toBe('late');
  });

  it('closes the stream it lost', async () => {
    const { connected } = setup();
    const stream = await connected();
    stream.end();
    await settle();
    expect(stream.closed).toBe(true);
  });

  it('says it is lost once an outage, and again for the next one', async () => {
    const { connected, scheduler, notices, transport } = setup();
    const first = await connected();
    first.emit('bye', { reason: 'closing' });
    await settle();
    scheduler.advance(1000); // reconnects: the fake answers ok
    await settle();
    transport.streams.at(-1)!.emit('hello', hello);
    await settle();
    transport.streams.at(-1)!.emit('state', state());
    await settle();
    transport.streams.at(-1)!.emit('bye', { reason: 'closing again' });
    await settle();
    expect(notices).toEqual(['Lost FOH Mac', 'Lost FOH Mac']);
  });

  it('does not say it is lost over and over while it keeps failing to reconnect', async () => {
    const { connected, scheduler, notices, transport } = setup();
    const stream = await connected();
    transport.connectResult = { ok: false, status: 0, message: 'no route' };
    stream.end();
    await settle();
    for (let i = 0; i < 4; i++) {
      scheduler.advance(10_000);
      await settle();
    }
    expect(notices).toEqual(['Lost FOH Mac']);
  });
});

describe('the follow client: coming back', () => {
  it('retries after 1, 2, 5 and then every 10 seconds, for as long as it takes', async () => {
    const { connected, scheduler, transport } = setup();
    const stream = await connected();
    scheduler.delays.length = 0;
    transport.connectResult = { ok: false, status: 0, message: 'no route' };
    stream.end();
    await settle();
    for (let i = 0; i < 5; i++) {
      scheduler.advance(10_000);
      await settle();
    }
    // 3.5 s watchdog timers are not retries; these are
    expect(scheduler.delays.filter((d) => d >= 1000 && d !== 3500)).toEqual([
      1000, 2000, 5000, 10_000, 10_000, 10_000,
    ]);
  });

  it('carries on after a retry works: fetches the Script again and follows from the new state', async () => {
    const { connected, scheduler, transport, dispatched, client } = setup();
    const first = await connected();
    first.end();
    await settle();
    transport.scriptResult = { ok: true, revision: 9, script: { name: 'Sermon', lines: ['New'] } };
    scheduler.advance(1000);
    await settle();
    const again = transport.streams.at(-1)!;
    again.emit('hello', { ...hello, revision: 9 });
    await settle();
    again.emit('state', state({ revision: 9, anchor: { line: 0, fraction: 0.5 } }));
    await settle();
    expect(dispatched.filter((c) => c.type === 'startFollowing')).toHaveLength(1);
    expect(dispatched.slice(-2)).toEqual([
      { type: 'followScript', script: { name: 'Sermon', lines: ['New'] } },
      expect.objectContaining({ type: 'followState' }),
    ]);
    expect(client.getView().status).toBe('following');
  });

  it('starts the delays from the beginning after a good connection', async () => {
    const { connected, scheduler, transport } = setup();
    const first = await connected();
    transport.connectResult = { ok: false, status: 0, message: 'no route' };
    first.end();
    await settle();
    scheduler.advance(1000);
    await settle();
    scheduler.advance(2000);
    await settle(); // two failed retries
    transport.connectResult = { ok: true } as never;
    scheduler.advance(5000);
    await settle();
    transport.streams.at(-1)!.emit('hello', hello);
    await settle();
    transport.streams.at(-1)!.emit('state', state());
    await settle();
    scheduler.delays.length = 0;
    transport.streams.at(-1)!.end();
    await settle();
    expect(scheduler.delays).toContain(1000);
  });

  it('retries at once, at the new address, when discovery finds the Master again', async () => {
    const { connected, transport, client } = setup();
    const stream = await connected();
    transport.connectResult = { ok: false, status: 0, message: 'no route' };
    stream.end();
    await settle();
    transport.connectResult = { ok: true } as never;
    client.masterFound({ id: 'master-1', address: '192.168.1.99', port: 4790 });
    await settle();
    const attempt = transport.streams.at(-1)!;
    expect(attempt.master).toMatchObject({ address: '192.168.1.99', port: 4790, token: 'abc' });
  });

  it('does not run two retries when found just before the timer', async () => {
    const { connected, scheduler, transport, client } = setup();
    const stream = await connected();
    stream.end();
    await settle();
    const before = transport.streams.length;
    client.masterFound({ id: 'master-1', address: '192.168.1.99', port: 4790 });
    await settle();
    scheduler.advance(1000);
    await settle();
    expect(transport.streams.length).toBe(before + 1);
  });

  it('ignores a Peer that is not the one it follows, and one found while it is following', async () => {
    const { connected, transport, client } = setup();
    const stream = await connected();
    client.masterFound({ id: 'master-1', address: '192.168.1.99', port: 4790 });
    await settle();
    expect(transport.streams).toHaveLength(1);
    stream.end();
    await settle();
    client.masterFound({ id: 'someone-else', address: '192.168.1.50', port: 4780 });
    await settle();
    expect(transport.streams).toHaveLength(1);
  });
});

describe('the follow client: being refused', () => {
  it('says the token was not accepted, and does not try again', async () => {
    const { client, transport, scheduler } = setup();
    transport.connectResult = { ok: false, status: 401, message: 'Missing or wrong token' };
    await client.follow(FOH);
    expect(client.getView().status).toBe('refused');
    expect(client.getView().reason).toContain('token');
    expect(scheduler.pending()).toBe(0);
  });

  it('says it needs a newer version when the Master answers 400, and does not try again', async () => {
    const { client, transport, scheduler } = setup();
    transport.connectResult = { ok: false, status: 400, message: 'Unsupported follow protocol' };
    await client.follow(FOH);
    expect(client.getView()).toMatchObject({ status: 'refused' });
    expect(client.getView().reason).toContain('newer version');
    expect(scheduler.pending()).toBe(0);
  });

  it.each([
    [403, 'sharing is off'],
    [503, 'followers'],
    [0, 'reach'],
  ])('keeps trying after a %i, and says why', async (status, word) => {
    const { client, transport, scheduler } = setup();
    transport.connectResult = { ok: false, status, message: 'x' };
    await client.follow(FOH);
    expect(client.getView().status).toBe('lost');
    expect(client.getView().reason).toContain(word);
    expect(scheduler.pending()).toBe(1);
  });

  it('does not say "Lost" for a Master it never reached', async () => {
    const { client, transport, notices } = setup();
    transport.connectResult = { ok: false, status: 0, message: 'no route' };
    await client.follow(FOH);
    expect(notices).toEqual([]);
  });

  it('refuses when the Script is refused after hello, and stops moving', async () => {
    const { client, transport, dispatched } = setup();
    void client.follow(FOH);
    await settle();
    transport.scriptResult = { ok: false, status: 401, message: 'Missing or wrong token' };
    transport.streams[0].emit('hello', hello);
    await settle();
    expect(client.getView().status).toBe('refused');
    expect(dispatched).toEqual([]);
  });

  it('can be followed again with a new token after a refusal', async () => {
    const { client, transport } = setup();
    transport.connectResult = { ok: false, status: 401, message: 'no' };
    await client.follow(FOH);
    transport.connectResult = { ok: true } as never;
    void client.follow({ ...FOH, token: 'right' });
    await settle();
    expect(transport.streams.at(-1)!.master.token).toBe('right');
  });
});

describe('the follow client: switching and stopping', () => {
  it('stops following: puts back what the Slave had, closes the stream, forgets the timers', async () => {
    const { connected, client, dispatched, scheduler } = setup();
    const stream = await connected();
    await client.stop();
    expect(dispatched.at(-1)).toEqual({ type: 'stopFollowing' });
    expect(stream.closed).toBe(true);
    expect(client.getView()).toEqual({ status: 'idle', master: null, reason: null });
    expect(scheduler.pending()).toBe(0);
  });

  it('stops while lost, and no retry comes after', async () => {
    const { connected, client, scheduler, transport } = setup();
    const stream = await connected();
    stream.end();
    await settle();
    await client.stop();
    const before = transport.streams.length;
    scheduler.advance(60_000);
    await settle();
    expect(transport.streams).toHaveLength(before);
  });

  it('does nothing when told to stop and it is not following', async () => {
    const { client, dispatched } = setup();
    await client.stop();
    expect(dispatched).toEqual([]);
  });

  it('does nothing after stop, even for a Script still on its way', async () => {
    const { client, transport, dispatched } = setup();
    let release = () => {};
    transport.scriptGate = new Promise<void>((r) => (release = r));
    void client.follow(FOH);
    await settle();
    transport.streams[0].emit('hello', hello);
    await settle();
    await client.stop();
    release();
    await settle();
    expect(dispatched.filter((c) => c.type !== 'stopFollowing')).toEqual([]);
    expect(client.getView().status).toBe('idle');
  });

  it('follows another Master: closes the first and starts the new one, keeping what the Slave had', async () => {
    const { connected, client, transport, dispatched } = setup();
    const first = await connected();
    const lobby = { ...FOH, id: 'master-2', name: 'Lobby', address: '192.168.1.30' };
    void client.follow(lobby);
    await settle();
    expect(first.closed).toBe(true);
    transport.streams.at(-1)!.emit('hello', { ...hello, masterId: 'master-2', name: 'Lobby' });
    await settle();
    expect(dispatched.filter((c) => c.type === 'startFollowing').at(-1)).toMatchObject({
      name: 'Lobby',
    });
    expect(dispatched.filter((c) => c.type === 'stopFollowing')).toEqual([]);
  });

  it('opens one stream when asked to follow the same Master twice', async () => {
    const { client, transport } = setup();
    void client.follow(FOH);
    void client.follow(FOH);
    await settle();
    expect(transport.streams).toHaveLength(1);
  });
});

describe('the follow client: what it remembers', () => {
  it('keeps the token for that Master, and that it is following, once it works', async () => {
    const { connected, store } = setup();
    await connected();
    expect(store.load()).toEqual({
      tokens: { 'master-1': 'abc' },
      following: { id: 'master-1', name: 'FOH Mac' },
    });
  });

  it('keeps nothing for a token that was refused', async () => {
    const { client, transport, store } = setup();
    transport.connectResult = { ok: false, status: 401, message: 'no' };
    await client.follow(FOH);
    expect(store.load()).toEqual({ tokens: {}, following: null });
  });

  it('keeps other Masters’ tokens, and forgets only that it is following, when it stops', async () => {
    const { connected, client, store } = setup({ tokens: { 'master-9': 'zzz' } });
    await connected();
    await client.stop();
    expect(store.load()).toEqual({
      tokens: { 'master-9': 'zzz', 'master-1': 'abc' },
      following: null,
    });
  });

  it('tells whoever is listening about every change of state', async () => {
    const { client, connected } = setup();
    const seen: string[] = [];
    client.subscribe((v) => seen.push(v.status));
    await connected();
    await client.stop();
    expect(seen).toEqual(['connecting', 'following', 'idle']);
  });
});

describe('the follow client: resuming after a restart', () => {
  const SAVED = {
    tokens: { 'master-1': 'abc' },
    following: { id: 'master-1', name: 'FOH Mac' },
  };

  it('looks for the Master it was following, says so, and does not connect yet', () => {
    const { client, transport, scheduler, dispatched, notices } = setup(SAVED);
    expect(client.resumeSaved()).toBe(true);
    expect(client.getView()).toEqual({
      status: 'lost',
      master: { id: 'master-1', name: 'FOH Mac' },
      reason: 'Looking for FOH Mac',
    });
    expect(transport.streams).toHaveLength(0);
    expect(scheduler.pending()).toBe(0);
    expect(dispatched).toEqual([]);
    expect(notices).toEqual([]);
  });

  it('connects when discovery finds it, at the address found, with the saved token', async () => {
    const { client, transport, dispatched, notices } = setup(SAVED);
    client.resumeSaved();
    client.masterFound({ id: 'master-1', address: '192.168.1.77', port: 4785 });
    await settle();
    expect(transport.streams[0].master).toEqual({
      id: 'master-1',
      name: 'FOH Mac',
      address: '192.168.1.77',
      port: 4785,
      token: 'abc',
    });
    transport.streams[0].emit('hello', hello);
    await settle();
    transport.streams[0].emit('state', state());
    await settle();
    expect(client.getView().status).toBe('following');
    expect(dispatched[0]).toMatchObject({ type: 'startFollowing', name: 'FOH Mac' });
    expect(notices).toEqual([]);
  });

  it('ignores a Peer that is not the one it was following', async () => {
    const { client, transport } = setup(SAVED);
    client.resumeSaved();
    client.masterFound({ id: 'someone-else', address: '192.168.1.50', port: 4780 });
    await settle();
    expect(transport.streams).toHaveLength(0);
  });

  it('does not resume without the token, and forgets it was following', () => {
    const { client, store } = setup({ tokens: {}, following: SAVED.following });
    expect(client.resumeSaved()).toBe(false);
    expect(client.getView().status).toBe('idle');
    expect(store.load().following).toBeNull();
  });

  it('does not resume when it was not following', () => {
    const { client } = setup({ tokens: SAVED.tokens, following: null });
    expect(client.resumeSaved()).toBe(false);
    expect(client.getView().status).toBe('idle');
  });

  it('follows at once when the Operator asks for that Master while it is still looking', async () => {
    const { client, transport } = setup(SAVED);
    client.resumeSaved();
    void client.follow({ ...FOH, address: '192.168.1.20', port: 4780, token: 'abc' });
    await settle();
    expect(transport.streams).toHaveLength(1);
    expect(transport.streams[0].master.address).toBe('192.168.1.20');
  });

  it('stops looking, and forgets it, when the Operator stops', async () => {
    const { client, store, transport, scheduler } = setup(SAVED);
    client.resumeSaved();
    await client.stop();
    expect(client.getView().status).toBe('idle');
    expect(store.load().following).toBeNull();
    client.masterFound({ id: 'master-1', address: '192.168.1.77', port: 4785 });
    await settle();
    expect(transport.streams).toHaveLength(0);
    expect(scheduler.pending()).toBe(0);
  });
});

describe('the follow client: a Producer message from the Master', () => {
  const notices = (dispatched: Command[]) => dispatched.filter((c) => c.type === 'notify');

  it('raises a Notification of its own, with the color and display time the Master sent', async () => {
    const { connected, dispatched } = setup();
    const stream = await connected();
    stream.emit('notify', { text: 'Wrap up', color: 'red', durationMs: 4000 });
    await settle();
    expect(notices(dispatched)).toEqual([
      { type: 'notify', text: 'Wrap up', color: 'red', durationMs: 4000 },
    ]);
  });

  it('raises it with just the text when that is all there was', async () => {
    const { connected, dispatched } = setup();
    const stream = await connected();
    stream.emit('notify', { text: 'Hi' });
    await settle();
    expect(notices(dispatched)).toEqual([{ type: 'notify', text: 'Hi' }]);
  });

  it('keeps the Master alive and does not disturb following', async () => {
    const { connected, scheduler, client } = setup();
    const stream = await connected();
    scheduler.advance(3000);
    stream.emit('notify', { text: 'Hi' });
    scheduler.advance(3000);
    await settle();
    expect(client.getView().status).toBe('following');
  });

  it('ignores one that comes before hello', async () => {
    const { client, transport, dispatched } = setup();
    void client.follow(FOH);
    await settle();
    transport.streams[0].emit('notify', { text: 'Early' });
    await settle();
    expect(notices(dispatched)).toEqual([]);
  });

  it.each([
    ['no text', {}],
    ['text that is not text', { text: 42 }],
    ['empty text', { text: '   ' }],
    ['not an object', 'Hi'],
    ['nothing', null],
  ])('ignores one with %s', async (_name, data) => {
    const { connected, dispatched } = setup();
    const stream = await connected();
    stream.emit('notify', data);
    await settle();
    expect(notices(dispatched)).toEqual([]);
  });

  it('drops a color or display time that is not what it should be, and keeps the text', async () => {
    const { connected, dispatched } = setup();
    const stream = await connected();
    stream.emit('notify', { text: 'Hi', color: 7, durationMs: 'soon' });
    stream.emit('notify', { text: 'Again', durationMs: -5 });
    stream.emit('notify', { text: 'Once more', durationMs: Number.POSITIVE_INFINITY });
    await settle();
    expect(notices(dispatched)).toEqual([
      { type: 'notify', text: 'Hi' },
      { type: 'notify', text: 'Again' },
      { type: 'notify', text: 'Once more' },
    ]);
  });

  it('cuts a text that is longer than a Notification may be', async () => {
    const { connected, dispatched } = setup();
    const stream = await connected();
    stream.emit('notify', { text: 'x'.repeat(900) });
    await settle();
    expect((notices(dispatched)[0] as { text: string }).text).toHaveLength(500);
  });

  it('pays no attention to a stream it has given up on', async () => {
    const { connected, dispatched } = setup();
    const old = await connected();
    old.end();
    await settle();
    old.emit('notify', { text: 'Late' });
    await settle();
    expect(notices(dispatched)).toEqual([]);
  });

  it('shows nothing once it has stopped following', async () => {
    const { connected, client, dispatched } = setup();
    const stream = await connected();
    await client.stop();
    stream.emit('notify', { text: 'After' });
    await settle();
    expect(notices(dispatched)).toEqual([]);
  });
});
