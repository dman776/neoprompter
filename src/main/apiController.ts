import os from 'node:os';
import { producerUrls, type NetworkInterfaces } from '../api/addresses';
import {
  createApiServer,
  normalizeApiSettings,
  type ApiServer,
  type ApiSettings,
  type ApiSettingsStore,
  type ApiView,
} from '../api';
import {
  createProducerRoutes,
  createMemoryQuickMessageStore,
  MAX_QUICK_MESSAGE_LENGTH,
  MAX_QUICK_MESSAGES,
  normalizeQuickMessages,
  type QuickMessage,
  type QuickMessageStore,
} from '../api/producer';
import type { Core } from '../core';

/** What the controller tells Peer discovery: where the API is, or that it is gone. */
export interface ApiPresence {
  announce(a: { port: number; auth: boolean }): Promise<void>;
  withdraw(): Promise<void>;
}

/** Owns the running API server: starts it from saved settings and restarts it when they change. */
export function createApiController(
  core: Core,
  store: ApiSettingsStore,
  quickMessages: QuickMessageStore = createMemoryQuickMessageStore(),
  interfaces: () => NetworkInterfaces = os.networkInterfaces,
  version?: string,
  discovery?: ApiPresence,
) {
  let settings = store.load();
  let server: ApiServer | null = null;
  let error: string | null = null;

  /** Peers hear about the API only while it is listening, on its current port. */
  async function tellPeers(): Promise<void> {
    if (!discovery) return;
    if (server) await discovery.announce({ port: settings.port, auth: settings.token !== '' });
    else await discovery.withdraw();
  }

  async function startup(): Promise<void> {
    await server?.stop();
    server = createApiServer({
      core,
      port: settings.port,
      token: settings.token,
      extraRoutes: createProducerRoutes(quickMessages),
      version,
    });
    try {
      await server.start();
      error = null;
    } catch (e) {
      server = null;
      error = e instanceof Error ? e.message : String(e);
    }
    await tellPeers();
  }
  const view = (): ApiView => ({
    ...settings,
    running: server !== null,
    error,
    producerUrls: producerUrls(interfaces(), settings.port),
  });

  return {
    startup,
    getView: view,
    getQuickMessages: (): QuickMessage[] => quickMessages.load(),
    /** Saves the list the Producer page shows: trimmed, no blanks or repeats, within the limits. */
    async setQuickMessages(messages: Array<string | QuickMessage>): Promise<QuickMessage[]> {
      const clean = (normalizeQuickMessages(messages) ?? [])
        .map((m) => ({ ...m, text: m.text.slice(0, MAX_QUICK_MESSAGE_LENGTH) }))
        .slice(0, MAX_QUICK_MESSAGES);
      quickMessages.save(clean);
      return clean;
    },
    async apply(next: ApiSettings): Promise<ApiView> {
      const clean = normalizeApiSettings(next);
      const restart = clean.port !== settings.port || server === null;
      settings = clean;
      store.save(settings);
      if (restart) await startup();
      else {
        server?.setToken(settings.token);
        await tellPeers();
      }
      return view();
    },
    stop: async () => {
      await server?.stop();
      await discovery?.withdraw();
    },
  };
}
