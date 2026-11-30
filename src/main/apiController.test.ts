import { afterEach, describe, expect, it } from 'vitest';
import { createCore, createFakeClock } from '../core';
import { createMemoryApiSettingsStore } from '../api';
import { createMemoryQuickMessageStore } from '../api/producer';
import { createApiController } from './apiController';
import { createDiscovery, createMemoryDiscoverySettingsStore } from '../discovery';
import { createFakeTransport } from '../discovery/fakeTransport';
import { closeStreams, eventsWithin, listen } from '../api/sseTestClient';

const controllers: Array<ReturnType<typeof createApiController>> = [];
afterEach(async () => {
  closeStreams();
  await Promise.all(controllers.splice(0).map((c) => c.stop()));
});

let PORT = 47930;
async function setup() {
  PORT += 3; // a fresh port each time, so no keep-alive connection reaches an old server
  const controller = createApiController(
    createCore({ clock: createFakeClock() }),
    createMemoryApiSettingsStore({ port: PORT, token: 'abc' }),
    createMemoryQuickMessageStore([{ text: 'Wrap up', color: 'red' }]),
    () => ({ en0: [{ address: '192.168.1.20', family: 'IPv4', internal: false }] }),
  );
  controllers.push(controller);
  await controller.startup();
  return controller;
}
const basic = (password: string) => ({
  authorization: `Basic ${Buffer.from(`:${password}`).toString('base64')}`,
});

describe('API controller', () => {
  it('reports where the Producer page can be opened', async () => {
    const c = await setup();
    expect(c.getView().producerUrls).toEqual([`http://192.168.1.20:${PORT}/`]);
    const next = await c.apply({ port: PORT + 1, token: 'abc' });
    expect(next.producerUrls).toEqual([`http://192.168.1.20:${PORT + 1}/`]);
  });

  it('serves a changed list of Quick messages on the Producer page, behind the token', async () => {
    const c = await setup();
    expect(c.getQuickMessages()).toEqual([{ text: 'Wrap up', color: 'red' }]);
    expect(
      await c.setQuickMessages([{ text: '  Slow down ', color: 'amber' }, 'Pause', 'Pause', '']),
    ).toEqual([{ text: 'Slow down', color: 'amber' }, { text: 'Pause' }]);
    const url = `http://127.0.0.1:${PORT}/api/quick-messages`;
    expect((await fetch(url)).status).toBe(401);
    const res = await fetch(url, { headers: basic('abc') });
    expect(await res.json()).toEqual({
      messages: [{ text: 'Slow down', color: 'amber' }, { text: 'Pause' }],
    });
  });

  it('keeps asking for the new token after it changes', async () => {
    const c = await setup();
    await c.apply({ port: PORT, token: 'new' });
    const url = `http://127.0.0.1:${PORT}/`;
    expect((await fetch(url, { headers: basic('abc') })).status).toBe(401);
    expect((await fetch(url, { headers: basic('new') })).status).toBe(200);
  });

  describe('announcing to Peers', () => {
    function withDiscovery(port: number, token: string) {
      const calls: string[] = [];
      const discovery = {
        announce: async (a: { port: number; auth: boolean }) => {
          calls.push(`announce ${a.port} auth=${a.auth}`);
        },
        withdraw: async () => {
          calls.push('withdraw');
        },
      };
      const controller = createApiController(
        createCore({ clock: createFakeClock() }),
        createMemoryApiSettingsStore({ port, token }),
        createMemoryQuickMessageStore(),
        () => ({}),
        undefined,
        discovery,
      );
      controllers.push(controller);
      return { controller, calls };
    }

    it('announces once the API is listening, on its port, and says whether a token is set', async () => {
      const { controller, calls } = withDiscovery((PORT += 3), 'abc');
      await controller.startup();
      expect(calls).toEqual([`announce ${PORT} auth=true`]);
    });

    it('announces the new port after the port changes', async () => {
      const { controller, calls } = withDiscovery((PORT += 3), '');
      await controller.startup();
      await controller.apply({ port: PORT + 1, token: '' });
      expect(calls.at(-1)).toBe(`announce ${PORT + 1} auth=false`);
    });

    it('announces the token being set without a restart', async () => {
      const { controller, calls } = withDiscovery((PORT += 3), '');
      await controller.startup();
      await controller.apply({ port: PORT, token: 'x' });
      expect(calls.at(-1)).toBe(`announce ${PORT} auth=true`);
    });

    it('says goodbye instead of announcing when the API cannot start', async () => {
      const { controller: first } = withDiscovery((PORT += 3), '');
      await first.startup();
      const { controller, calls } = withDiscovery(PORT, '');
      await controller.startup(); // the port is taken
      expect(calls).toEqual(['withdraw']);
    });

    it('says goodbye when the app stops', async () => {
      const { controller, calls } = withDiscovery((PORT += 3), '');
      await controller.startup();
      await controller.stop();
      expect(calls.at(-1)).toBe('withdraw');
    });
  });

  describe('sharing with Slaves', () => {
    const auth = { authorization: 'Bearer abc' };
    function sharing(flag = { on: true }, port = (PORT += 3), token = 'abc') {
      const core = createCore({ clock: createFakeClock() });
      const controller = createApiController(
        core,
        createMemoryApiSettingsStore({ port, token }),
        createMemoryQuickMessageStore(),
        () => ({}),
        undefined,
        undefined,
        {
          isSharing: () => flag.on,
          identity: () => ({ id: 'master-1', name: 'FOH Mac' }),
          heartbeatMs: 20,
        },
      );
      controllers.push(controller);
      return { controller, core, flag, base: `http://127.0.0.1:${port}` };
    }

    describe('passing the Producer’s messages on', () => {
      const send = (base: string, body: unknown) =>
        fetch(`${base}/api/notify`, {
          method: 'POST',
          headers: { ...auth, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });

      it('sends a message the Producer posted to every connected follower', async () => {
        const { controller, base } = sharing();
        await controller.startup();
        const a = await listen(base);
        const b = await listen(base);
        await a.next();
        await b.next();
        expect(
          (await send(base, { text: 'Wrap up', color: 'amber', durationMs: 3000 })).status,
        ).toBe(202);
        for (const s of [a, b]) {
          const seen = (await eventsWithin(s, 300)).find((e) => e.event === 'notify');
          expect(seen?.data).toEqual({ text: 'Wrap up', color: 'amber', durationMs: 3000 });
        }
      });

      it('still shows it on this NeoPrompter too', async () => {
        const { controller, core, base } = sharing();
        await controller.startup();
        await send(base, { text: 'Wrap up' });
        expect(core.getState().notifications.map((n) => n.text)).toEqual(['Wrap up']);
      });

      it('does not pass on a Notification raised inside the app', async () => {
        const { controller, core, base } = sharing();
        await controller.startup();
        const a = await listen(base);
        await a.next();
        core.dispatch({ type: 'notify', text: 'New script added: Sunday' });
        const seen = await eventsWithin(a, 300);
        expect(seen.some((e) => e.event === 'notify')).toBe(false);
      });

      it('does not pass on a message that was rejected', async () => {
        const { controller, base } = sharing();
        await controller.startup();
        const a = await listen(base);
        await a.next();
        expect((await send(base, { text: '   ' })).status).toBe(400);
        expect((await eventsWithin(a, 300)).some((e) => e.event === 'notify')).toBe(false);
      });

      it('sends nothing, and still works, with nobody following', async () => {
        const { controller, base } = sharing();
        await controller.startup();
        expect((await send(base, { text: 'Hi' })).status).toBe(202);
      });
    });

    it('serves the Script only while sharing is on', async () => {
      const { controller, flag, base } = sharing();
      await controller.startup();
      expect((await fetch(`${base}/api/script`, { headers: auth })).status).toBe(200);
      flag.on = false;
      expect((await fetch(`${base}/api/script`, { headers: auth })).status).toBe(403);
    });

    it('serves no Script at all when it is not given a way to share', async () => {
      const c = await setup();
      expect((await fetch(`http://127.0.0.1:${PORT}/api/script`, { headers: auth })).status).toBe(
        404,
      );
      expect(c.getFollowers()).toEqual([]);
    });

    it('lists the followers by name', async () => {
      const { controller, base } = sharing();
      await controller.startup();
      const stream = await listen(base, { 'x-neoprompter-name': 'Stage-PC' });
      await stream.next();
      expect(controller.getFollowers()).toEqual(['Stage-PC']);
    });

    it('says goodbye to followers when the app stops', async () => {
      const { controller, base } = sharing();
      await controller.startup();
      const stream = await listen(base);
      await stream.next();
      await controller.stop();
      const seen = await eventsWithin(stream, 300);
      expect(seen.find((e) => e.event === 'bye')?.data.reason).toContain('closing');
      expect(seen.at(-1)?.event).toBe('__end');
    });

    it('says goodbye to followers when the port changes, and keeps serving on the new one', async () => {
      const { controller, base } = sharing();
      await controller.startup();
      const stream = await listen(base);
      await stream.next();
      await controller.apply({ port: PORT + 1, token: 'abc' });
      const seen = await eventsWithin(stream, 300);
      expect(seen.find((e) => e.event === 'bye')?.data.reason).toContain('port');
      const next = await fetch(`http://127.0.0.1:${PORT + 1}/api/script`, { headers: auth });
      expect(next.status).toBe(200);
    });

    it('lets followers go when the token is cleared, because that ends sharing', async () => {
      const transport = createFakeTransport();
      const discovery = createDiscovery({
        transport,
        clock: createFakeClock(),
        newId: () => 'me',
        defaultName: 'FOH Mac',
        version: '1',
        store: createMemoryDiscoverySettingsStore(),
      });
      await discovery.start();
      const port = (PORT += 3);
      const controller = createApiController(
        createCore({ clock: createFakeClock() }),
        createMemoryApiSettingsStore({ port, token: 'abc' }),
        createMemoryQuickMessageStore(),
        () => ({}),
        undefined,
        discovery,
        {
          isSharing: () => discovery.getView().sharing,
          identity: () => ({ id: 'me', name: 'FOH Mac' }),
          heartbeatMs: 20,
        },
      );
      controllers.push(controller);
      await controller.startup();
      await discovery.apply({ sharing: true });
      const stream = await listen(`http://127.0.0.1:${port}`);
      expect((await stream.next())?.event).toBe('hello');
      await controller.apply({ port, token: '' });
      const seen = await eventsWithin(stream, 400);
      expect(seen.find((e) => e.event === 'bye')?.data.reason).toContain('Sharing');
    });
  });
});
