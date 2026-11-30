import { afterEach, describe, expect, it } from 'vitest';
import { createCore } from '../core';
import { createApiServer, type ApiServer } from '../api';
import { createFollowRoutes, type FollowRoutes } from '../api/follow';
import { createFollowClient, type MasterRef, type StreamEvent } from '../follow';
import { createMemoryFollowSettingsStore } from '../follow/settings';
import { createHttpFollowTransport } from './followHttp';

const TOKEN = 'abc';
const servers: ApiServer[] = [];
const closers: Array<() => void> = [];
afterEach(async () => {
  closers.splice(0).forEach((c) => c());
  await Promise.all(servers.splice(0).map((s) => s.stop()));
});

const until = async (condition: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A real Master: a core, the follow routes and a server on a free port. */
async function master(options: { sharing?: boolean; token?: string; heartbeatMs?: number } = {}) {
  const core = createCore({
    script: {
      name: 'Sermon',
      lines: Array.from({ length: 40 }, (_, i) =>
        i === 1 ? { runs: [{ text: 'Bold', bold: true }] } : `Line ${i}`,
      ),
    },
    speed: 1,
  });
  core.dispatch({ type: 'setViewport', lines: 5 });
  const sharing = { on: options.sharing ?? true };
  const follow: FollowRoutes = createFollowRoutes({
    core,
    isSharing: () => sharing.on,
    identity: () => ({ id: 'master-1', name: 'FOH Mac' }),
    heartbeatMs: options.heartbeatMs ?? 50,
  });
  const server = createApiServer({
    core,
    port: 0,
    token: options.token ?? TOKEN,
    extraRoutes: follow.routes,
  });
  servers.push(server);
  const { port } = await server.start();
  const ref: MasterRef = {
    id: 'master-1',
    name: 'FOH Mac',
    address: '127.0.0.1',
    port,
    token: TOKEN,
  };
  return { core, follow, sharing, ref, server };
}

describe('the real follow transport', () => {
  it('opens the stream, tells the Master its name, and hands over each event read as JSON', async () => {
    const { ref, follow } = await master();
    const transport = createHttpFollowTransport();
    const events: StreamEvent[] = [];
    const result = await transport.connect(ref, 'Stage-PC', {
      onEvent: (e) => events.push(e),
      onEnd: () => {},
    });
    expect(result.ok).toBe(true);
    if (result.ok) closers.push(result.close);
    await until(() => events.length >= 2);
    expect(events[0]).toMatchObject({
      event: 'hello',
      data: { protocol: 1, masterId: 'master-1' },
    });
    expect(events[1]).toMatchObject({ event: 'state', data: { playing: false } });
    expect(follow.followers()).toEqual(['Stage-PC']);
  });

  it('lets go of the Master when closed, and does not report that as the stream ending', async () => {
    const { ref, follow } = await master();
    const transport = createHttpFollowTransport();
    let ended = 0;
    const result = await transport.connect(ref, 'Stage-PC', {
      onEvent: () => {},
      onEnd: () => ended++,
    });
    if (!result.ok) throw new Error('should connect');
    await until(() => follow.followers().length === 1);
    result.close();
    await until(() => follow.followers().length === 0);
    await sleep(50);
    expect(ended).toBe(0);
  });

  it('says when the Master ends the stream, after its goodbye', async () => {
    const { ref, follow } = await master();
    const transport = createHttpFollowTransport();
    const events: string[] = [];
    let ended = false;
    const result = await transport.connect(ref, 'Stage-PC', {
      onEvent: (e) => events.push(e.event),
      onEnd: () => (ended = true),
    });
    if (result.ok) closers.push(result.close);
    await until(() => follow.followers().length === 1);
    follow.closeAll('closing');
    await until(() => ended);
    expect(events).toContain('bye');
  });

  it('reports the status and the Master’s own words when it is refused', async () => {
    const { ref, sharing } = await master();
    const transport = createHttpFollowTransport();
    const wrong = await transport.connect({ ...ref, token: 'nope' }, 'S', {
      onEvent: () => {},
      onEnd: () => {},
    });
    expect(wrong).toMatchObject({ ok: false, status: 401 });
    sharing.on = false;
    const off = await transport.connect(ref, 'S', { onEvent: () => {}, onEnd: () => {} });
    expect(off).toMatchObject({ ok: false, status: 403, message: 'Sharing is off' });
  });

  it('reports status 0 when nobody answers', async () => {
    const { ref, server } = await master();
    await server.stop();
    const transport = createHttpFollowTransport();
    const result = await transport.connect(ref, 'S', { onEvent: () => {}, onEnd: () => {} });
    expect(result).toMatchObject({ ok: false, status: 0 });
  });

  it('fetches the Script as data, with its styling and revision', async () => {
    const { ref, core } = await master();
    const transport = createHttpFollowTransport();
    const got = await transport.getScript(ref);
    expect(got.ok).toBe(true);
    if (!got.ok) return;
    expect(got.revision).toBe(core.getState().scriptRevision);
    expect(got.script.name).toBe('Sermon');
    expect(got.script.lines).toHaveLength(40);
    expect(got.script.lines[1]).toEqual({ runs: [{ text: 'Bold', bold: true }] });
  });

  it('reports why a Script was refused', async () => {
    const { ref, sharing } = await master();
    const transport = createHttpFollowTransport();
    expect(await transport.getScript({ ...ref, token: 'nope' })).toMatchObject({
      ok: false,
      status: 401,
    });
    sharing.on = false;
    expect(await transport.getScript(ref)).toMatchObject({ ok: false, status: 403 });
    await servers[0].stop();
    expect(await transport.getScript(ref)).toMatchObject({ ok: false, status: 0 });
  });
});

describe('a Slave and a Master over real HTTP', () => {
  /** A real Slave core fed by the follow client through the real transport. */
  function slave() {
    const core = createCore({ script: { name: 'Mine', lines: ['a', 'b'] } });
    core.dispatch({ type: 'setViewport', lines: 5 });
    const notices: string[] = [];
    const client = createFollowClient({
      transport: createHttpFollowTransport(),
      scheduler: {
        after: (ms, fn) => {
          const t = setTimeout(fn, ms);
          return () => clearTimeout(t);
        },
      },
      store: createMemoryFollowSettingsStore(),
      dispatch: (c) => core.dispatch(c),
      notify: (text) => notices.push(text),
      ownName: () => 'Stage-PC',
      retryMs: [100],
    });
    closers.push(() => void client.stop());
    return { core, client, notices };
  }

  it('shows the Master’s Script and keeps up with where it reads', async () => {
    const m = await master();
    const s = slave();
    await s.client.follow(m.ref);
    await until(
      () => s.core.getState().following !== null && s.client.getView().status === 'following',
    );
    expect(s.core.getState().script.name).toBe('Sermon');
    expect(s.core.getState().mode).toBe('run');

    m.core.dispatch({ type: 'setMode', mode: 'run' });
    m.core.dispatch({ type: 'setSpeed', level: 8 }); // 4 lines per second
    m.core.dispatch({ type: 'play' });
    await sleep(1500);
    const masterLine = m.core.getFollowView();
    const slaveLine = s.core.getFollowView();
    const seconds =
      Math.abs(
        masterLine.anchor.line +
          masterLine.anchor.fraction -
          (slaveLine.anchor.line + slaveLine.anchor.fraction),
      ) / Math.abs(masterLine.rate);
    expect(masterLine.playing).toBe(true);
    expect(slaveLine.playing).toBe(true);
    expect(seconds).toBeLessThan(0.25);
  });

  it('shows a changed Script and holds while the Master edits', async () => {
    const m = await master();
    const s = slave();
    await s.client.follow(m.ref);
    await until(() => s.client.getView().status === 'following');
    m.core.dispatch({ type: 'setMode', mode: 'run' });
    m.core.dispatch({ type: 'setUnlocked', unlocked: true });
    m.core.dispatch({ type: 'liveFix', line: 3, text: 'Fixed live' });
    await until(() => s.core.getState().script.lines[3] === 'Fixed live');
    m.core.dispatch({ type: 'setMode', mode: 'edit' });
    await until(() => s.core.getState().following?.masterEditing === true);
    m.core.dispatch({ type: 'editLine', line: 4, text: 'half typed' });
    await sleep(200);
    expect(s.core.getState().script.lines[4]).toBe('Line 4');
  });

  it('says it lost the Master, stays where it was, and carries on when the Master is back', async () => {
    const m = await master();
    const s = slave();
    await s.client.follow(m.ref);
    await until(() => s.client.getView().status === 'following');
    m.core.dispatch({ type: 'setMode', mode: 'run' });
    m.core.dispatch({ type: 'scrollBy', lines: 8 });
    await until(() => s.core.getState().position > 0);
    m.follow.closeAll('This NeoPrompter is closing');
    await until(() => s.client.getView().status === 'lost');
    expect(s.notices).toEqual(['Lost FOH Mac']);
    const held = s.core.getState().position;
    await sleep(150);
    expect(s.core.getState().position).toBe(held);
    await until(() => s.client.getView().status === 'following', 5000);
    expect(s.core.getState().following?.name).toBe('FOH Mac');
  });
});
