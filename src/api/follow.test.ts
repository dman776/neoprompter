import { afterEach, describe, expect, it } from 'vitest';
import { createCore, createFakeClock, type FakeClock } from '../core';
import { createApiServer, type ApiServer } from './index';
import { createFollowRoutes, type FollowRoutes } from './follow';
import { closeStreams, eventsWithin, listen, until } from './sseTestClient';

const TOKEN = 'abc';
const auth = { authorization: `Bearer ${TOKEN}` };

interface Fixture {
  core: ReturnType<typeof createCore>;
  clock: FakeClock;
  follow: FollowRoutes;
  base: string;
  sharing: { on: boolean };
  changes: string[][];
}
const servers: ApiServer[] = [];
afterEach(async () => {
  closeStreams();
  await Promise.all(servers.splice(0).map((s) => s.stop()));
});

async function setup(
  options: { heartbeatMs?: number; maxFollowers?: number } = {},
): Promise<Fixture> {
  const clock = createFakeClock();
  const core = createCore({
    clock,
    speed: 1,
    script: {
      name: 'Sermon',
      lines: ['Welcome', { runs: [{ text: 'Be bold', bold: true, color: '#ff0000' }] }, 'Amen'],
    },
  });
  core.dispatch({ type: 'setViewport', lines: 2 });
  const sharing = { on: true };
  const changes: string[][] = [];
  const follow = createFollowRoutes({
    core,
    isSharing: () => sharing.on,
    identity: () => ({ id: 'master-1', name: 'FOH Mac' }),
    now: () => clock.now(),
    heartbeatMs: options.heartbeatMs ?? 60_000,
    maxFollowers: options.maxFollowers,
    onFollowersChanged: (names) => changes.push(names),
  });
  const server = createApiServer({ core, port: 0, token: TOKEN, extraRoutes: follow.routes });
  servers.push(server);
  const { port } = await server.start();
  return { core, clock, follow, base: `http://127.0.0.1:${port}`, sharing, changes };
}

describe('the follow routes', () => {
  it('are two read routes and nothing that writes', async () => {
    const { follow, base } = await setup();
    expect(follow.routes.map((r) => `${r.method} ${r.path}`)).toEqual([
      'GET /api/script',
      'GET /api/follow',
    ]);
    for (const path of ['/api/script', '/api/follow']) {
      const res = await fetch(`${base}${path}`, { method: 'POST', headers: auth, body: '{}' });
      expect(res.status).toBe(405);
    }
  });

  it('need the token, like every route', async () => {
    const { base } = await setup();
    expect((await fetch(`${base}/api/script`)).status).toBe(401);
    expect((await fetch(`${base}/api/follow?protocol=1`)).status).toBe(401);
  });

  it('answer 403 while sharing is off', async () => {
    const { base, sharing } = await setup();
    sharing.on = false;
    const script = await fetch(`${base}/api/script`, { headers: auth });
    const follow = await fetch(`${base}/api/follow?protocol=1`, { headers: auth });
    expect([script.status, follow.status]).toEqual([403, 403]);
    expect((await script.json()).error).toContain('Sharing is off');
  });

  it('refuse a follow protocol they do not speak, and say which one they do', async () => {
    const { base } = await setup();
    for (const query of ['', '?protocol=2', '?protocol=abc']) {
      const res = await fetch(`${base}/api/follow${query}`, { headers: auth });
      expect(res.status).toBe(400);
      expect((await res.json()).supported).toBe(1);
    }
  });
});

describe('GET /api/script', () => {
  it('gives the loaded Script as data, with its styling, and its revision', async () => {
    const { base, core } = await setup();
    const res = await fetch(`${base}/api/script`, { headers: auth });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      protocol: 1,
      revision: core.getState().scriptRevision,
      name: 'Sermon',
      lines: ['Welcome', { runs: [{ text: 'Be bold', bold: true, color: '#ff0000' }] }, 'Amen'],
    });
  });

  it('gives the new Script and revision after a change', async () => {
    const { base, core } = await setup();
    core.dispatch({ type: 'editLine', line: 0, text: 'Welcome all' });
    const body = await (await fetch(`${base}/api/script`, { headers: auth })).json();
    expect(body.lines[0]).toBe('Welcome all');
    expect(body.revision).toBe(core.getState().scriptRevision);
  });
});

describe('GET /api/follow', () => {
  it('says hello first, then where the Master is', async () => {
    const { base, core } = await setup();
    const stream = await listen(base);
    expect(stream.res.headers.get('content-type')).toContain('text/event-stream');
    const hello = await stream.next();
    expect(hello).toEqual({
      event: 'hello',
      data: {
        protocol: 1,
        masterId: 'master-1',
        name: 'FOH Mac',
        revision: core.getState().scriptRevision,
        mode: 'edit',
      },
    });
    const state = await stream.next();
    expect(state?.event).toBe('state');
    expect(state?.data).toMatchObject({
      revision: core.getState().scriptRevision,
      mode: 'edit',
      playing: false,
      direction: 'forward',
      anchor: { line: 0, fraction: -4 }, // the lead-in, before the first line
      rate: 0,
    });
    expect(typeof state?.data.at).toBe('number');
  });

  it('sends a new state when the Master plays, changes speed, mode or direction', async () => {
    const { base, core } = await setup();
    const stream = await listen(base);
    await stream.next();
    await stream.next();
    core.dispatch({ type: 'play' });
    expect((await stream.next())?.data).toMatchObject({ playing: true, rate: expect.any(Number) });
    core.dispatch({ type: 'setSpeed', level: 4 });
    expect((await stream.next())?.data.speedLevel).toBe(4);
    core.dispatch({ type: 'setMode', mode: 'run' });
    expect((await stream.next())?.data.mode).toBe('run');
    core.dispatch({ type: 'scrollBy', lines: 5 }); // reverse at the very start would stop at once
    await stream.next();
    core.dispatch({ type: 'play', direction: 'reverse' });
    expect((await stream.next())?.data).toMatchObject({ direction: 'reverse', playing: true });
  });

  it('sends a new state when the Script changes, with the new revision', async () => {
    const { base, core } = await setup();
    const stream = await listen(base);
    await stream.next();
    await stream.next();
    core.dispatch({ type: 'editLine', line: 0, text: 'Welcome all' });
    expect((await stream.next())?.data.revision).toBe(core.getState().scriptRevision);
  });

  it('sends a new state when the Master jumps', async () => {
    const { base, core } = await setup();
    const stream = await listen(base);
    await stream.next();
    await stream.next();
    core.dispatch({ type: 'scrollBy', lines: 5 }); // to the furthest the Script scrolls: line 1
    expect((await stream.next())?.data.anchor).toEqual({ line: 1, fraction: 0 });
  });

  it('stays quiet about a change that does not move the reading', async () => {
    const { base, core } = await setup();
    const stream = await listen(base);
    await stream.next();
    await stream.next();
    core.dispatch({ type: 'setAppearance', changes: { fontSize: 90 } });
    expect(await eventsWithin(stream, 150)).toEqual([]);
  });

  it('stays quiet while the Master moves exactly as it said it would', async () => {
    const { base, core, clock } = await setup();
    const stream = await listen(base);
    await stream.next();
    await stream.next();
    core.dispatch({ type: 'play' });
    await stream.next();
    clock.advance(500);
    core.dispatch({ type: 'setAppearance', changes: { fontSize: 90 } });
    expect(await eventsWithin(stream, 150)).toEqual([]);
  });

  it('repeats the state as a heartbeat', async () => {
    const { base } = await setup({ heartbeatMs: 20 });
    const stream = await listen(base);
    await stream.next(); // hello
    const states = (await eventsWithin(stream, 300)).filter((e) => e.event === 'state');
    expect(states.length).toBeGreaterThanOrEqual(4);
  });

  it('says goodbye and ends when sharing is switched off', async () => {
    const { base, sharing, follow } = await setup({ heartbeatMs: 20 });
    const stream = await listen(base);
    await stream.next();
    sharing.on = false;
    const seen = await eventsWithin(stream, 400);
    expect(seen.find((e) => e.event === 'bye')?.data.reason).toContain('Sharing');
    expect(seen.at(-1)?.event).toBe('__end');
    await until(() => follow.followers().length === 0);
  });

  it('says goodbye to every follower when asked to close', async () => {
    const { base, follow } = await setup();
    const a = await listen(base);
    const b = await listen(base);
    await a.next();
    await b.next();
    follow.closeAll('This NeoPrompter is closing');
    for (const s of [a, b]) {
      const seen = await eventsWithin(s, 300);
      expect(seen.find((e) => e.event === 'bye')?.data.reason).toBe('This NeoPrompter is closing');
      expect(seen.at(-1)?.event).toBe('__end');
    }
    expect(follow.followers()).toEqual([]);
  });
});

describe('the followers', () => {
  it('are listed by the name they give, in the order they came', async () => {
    const { base, follow } = await setup();
    const a = await listen(base, { 'x-neoprompter-name': 'Stage-PC' });
    await a.next();
    const b = await listen(base, { 'x-neoprompter-name': '  Lobby  ' });
    await b.next();
    expect(follow.followers()).toEqual(['Stage-PC', 'Lobby']);
  });

  it('get a plain name when they give none, and a short one when it is too long', async () => {
    const { base, follow } = await setup();
    const a = await listen(base);
    await a.next();
    const b = await listen(base, { 'x-neoprompter-name': 'x'.repeat(100) });
    await b.next();
    expect(follow.followers()).toEqual(['Another NeoPrompter', 'x'.repeat(40)]);
  });

  it('drop off the list when they disconnect', async () => {
    const { base, follow } = await setup();
    const a = await listen(base, { 'x-neoprompter-name': 'Stage-PC' });
    await a.next();
    a.close();
    await until(() => follow.followers().length === 0);
  });

  it('are reported to whoever asked, on every change', async () => {
    const { base, changes } = await setup();
    const a = await listen(base, { 'x-neoprompter-name': 'Stage-PC' });
    await a.next();
    a.close();
    await until(() => changes.length >= 2);
    expect(changes).toEqual([['Stage-PC'], []]);
  });

  it('are limited, with a plain refusal, until one leaves', async () => {
    const { base, follow } = await setup({ maxFollowers: 2 });
    const a = await listen(base);
    const b = await listen(base);
    await a.next();
    await b.next();
    const refused = await fetch(`${base}/api/follow?protocol=1`, { headers: auth });
    expect(refused.status).toBe(503);
    expect((await refused.json()).error).toContain('2');
    a.close();
    await until(() => follow.followers().length === 1);
    const again = await listen(base);
    expect((await again.next())?.event).toBe('hello');
  });
});

describe('passing a Producer message on to the followers', () => {
  it('sends every follower a notify event with the text, the color and the display time', async () => {
    const { base, follow } = await setup();
    const a = await listen(base);
    const b = await listen(base);
    await a.next();
    await a.next();
    await b.next();
    await b.next();
    follow.notify({ text: 'Wrap up', color: 'red', durationMs: 2000 });
    for (const s of [a, b]) {
      expect(await s.next()).toEqual({
        event: 'notify',
        data: { text: 'Wrap up', color: 'red', durationMs: 2000 },
      });
    }
  });

  it('sends only what the message had', async () => {
    const { base, follow } = await setup();
    const a = await listen(base);
    await a.next();
    await a.next();
    follow.notify({ text: 'Hi' });
    expect((await a.next())?.data).toEqual({ text: 'Hi' });
  });

  it('does nothing, and does not fail, when nobody follows', async () => {
    const { follow } = await setup();
    expect(() => follow.notify({ text: 'Hi' })).not.toThrow();
  });

  it('does not disturb the states that follow it', async () => {
    const { base, follow, core } = await setup();
    const a = await listen(base);
    await a.next();
    await a.next();
    follow.notify({ text: 'Hi' });
    await a.next();
    core.dispatch({ type: 'play' });
    expect((await a.next())?.event).toBe('state');
  });

  it('sends nothing once sharing is off', async () => {
    const { base, follow, sharing } = await setup();
    const a = await listen(base);
    await a.next();
    await a.next();
    sharing.on = false;
    follow.notify({ text: 'Hi' });
    expect(await eventsWithin(a, 150)).toEqual([]);
  });

  it('does not send a follower that has gone', async () => {
    const { base, follow } = await setup();
    const a = await listen(base);
    await a.next();
    a.close();
    await until(() => follow.followers().length === 0);
    expect(() => follow.notify({ text: 'Hi' })).not.toThrow();
  });
});
