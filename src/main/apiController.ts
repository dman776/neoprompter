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
import { createFollowRoutes } from '../api/follow';
import { FOLLOW_PROTOCOL } from '../discovery/settings';

/** What the controller tells Peer discovery: where the API is, or that it is gone. */
export interface ApiPresence {
  announce(a: { port: number; auth: boolean }): Promise<void>;
  withdraw(): Promise<void>;
}

/** What the controller needs to let other NeoPrompters follow this one (ADR 0007). */
export interface FollowSharing {
  /** Sharing is on in Preferences (which needs a token), so the follow routes may answer. */
  isSharing(): boolean;
  identity(): { id: string; name: string };
  /** Only tests change this. */
  heartbeatMs?: number;
}

/** Owns the running API server: starts it from saved settings and restarts it when they change. */
export function createApiController(
  core: Core,
  store: ApiSettingsStore,
  quickMessages: QuickMessageStore = createMemoryQuickMessageStore(),
  interfaces: () => NetworkInterfaces = os.networkInterfaces,
  version?: string,
  discovery?: ApiPresence,
  follow?: FollowSharing,
) {
  const followRoutes = follow && createFollowRoutes({ core, ...follow });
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
    followRoutes?.closeAll('The API moved to another port');
    await server?.stop();
    server = createApiServer({
      core,
      port: settings.port,
      token: settings.token,
      extraRoutes: [...createProducerRoutes(quickMessages), ...(followRoutes?.routes ?? [])],
      version,
      peerInfo:
        follow &&
        (() => ({
          ...follow.identity(),
          auth: settings.token !== '',
          follow: follow.isSharing() ? FOLLOW_PROTOCOL : null,
        })),
      // What the Producer sends here reaches the Slaves that follow this NeoPrompter as well.
      onNotify: (notification) => followRoutes?.notify(notification),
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
    /** Names of the NeoPrompters following this one now. */
    getFollowers: (): string[] => followRoutes?.followers() ?? [],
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
      followRoutes?.closeAll('This NeoPrompter is closing');
      await server?.stop();
      await discovery?.withdraw();
    },
  };
}
