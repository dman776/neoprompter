import { afterEach, describe, expect, it } from 'vitest';
import { createCore, createFakeClock } from '../core';
import { createMemoryApiSettingsStore } from '../api';
import { createMemoryQuickMessageStore } from '../api/producer';
import { createApiController } from './apiController';

const controllers: Array<ReturnType<typeof createApiController>> = [];
afterEach(async () => {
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
});
