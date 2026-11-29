import type { Clock } from '../core/clock';
import { isPrivateAddress } from '../api';

/** What this NeoPrompter tells the network about itself. */
export interface Announcement {
  /** Per-install id, so a NeoPrompter can tell its own announcement from a Peer's. */
  id: string;
  name: string;
  port: number;
  version: string;
  /** An API token is set (the token itself is never announced). */
  auth: boolean;
}

/** Another NeoPrompter as the network reported it. */
export interface SeenPeer extends Announcement {
  addresses: string[];
}

export interface DiscoveryListener {
  seen(peer: SeenPeer): void;
  gone(id: string): void;
  error(reason: string): void;
}

/** The mDNS side, injected so discovery stays headless and testable. */
export interface DiscoveryTransport {
  announce(announcement: Announcement): Promise<void>;
  /** Sends the goodbye for the current announcement. */
  withdraw(): Promise<void>;
  browse(listener: DiscoveryListener): void;
  requery(): void;
  close(): Promise<void>;
}

/** A Peer as Preferences shows it. */
export interface PeerView {
  id: string;
  name: string;
  address: string;
  version: string;
  auth: boolean;
}

export interface DiscoveryView {
  /** Peer discovery is switched on in Preferences. */
  enabled: boolean;
  /** The Computer name the Operator typed; empty means the computer's own name is used. */
  name: string;
  /** The name Peers see for this computer: `name`, or the computer's own name when it is empty. */
  self: string;
  /** The computer's own name, which an empty Computer name falls back to. */
  defaultName: string;
  /** Why the network cannot be searched, in plain words; null while it can. */
  error: string | null;
  peers: PeerView[];
}

export * from './settings';
import {
  createMemoryDiscoverySettingsStore,
  normalizeDiscoverySettings,
  type DiscoverySettings,
  type DiscoverySettingsStore,
} from './settings';

/** Plain words for what the network said went wrong. Unknown reasons are passed on as given. */
export function describeNetworkError(reason: string): string {
  if (/EADDRINUSE/.test(reason)) {
    return 'Another program is using the network discovery port (5353).';
  }
  if (/EHOSTUNREACH|EHOSTDOWN/.test(reason)) {
    return 'The network cannot be reached. On a Mac, check that NeoPrompter may use the local network in System Settings, Privacy & Security.';
  }
  if (/ENETUNREACH|ENETDOWN|ENODEV|EADDRNOTAVAIL/.test(reason)) {
    return 'There is no network connection to search.';
  }
  if (/EACCES|EPERM/.test(reason)) {
    return 'A firewall or a permission is blocking the search.';
  }
  return reason;
}

export const DEFAULT_REQUERY_MS = 60_000;
export const DEFAULT_MISSED_ROUNDS = 3;

const isIPv4 = (a: string) => /^\d+\.\d+\.\d+\.\d+$/.test(a);

/** The address to show: a private one, IPv4 when there is one; undefined when none is private. */
function bestAddress(addresses: string[]): string | undefined {
  const usable = addresses.filter(isPrivateAddress);
  return usable.find(isIPv4) ?? usable[0];
}

export function createDiscovery(deps: {
  transport: DiscoveryTransport;
  clock: Clock;
  id: string;
  /** The computer's own name, used until the Operator types a Computer name. */
  defaultName: string;
  version: string;
  store?: DiscoverySettingsStore;
  /** How often `tick()` is called; a Peer is dropped after `missedRounds` of these in silence. */
  requeryMs?: number;
  missedRounds?: number;
}) {
  const requeryMs = deps.requeryMs ?? DEFAULT_REQUERY_MS;
  const missedRounds = deps.missedRounds ?? DEFAULT_MISSED_ROUNDS;
  const store = deps.store ?? createMemoryDiscoverySettingsStore();
  let settings = normalizeDiscoverySettings(store.load());
  const peers = new Map<string, PeerView>();
  const lastHeard = new Map<string, number>();
  /** What the API wants announced (null while it is not listening), whether or not we are on. */
  let wanted: { port: number; auth: boolean } | null = null;
  /** What is on the network right now. */
  let announced: Announcement | null = null;
  let started = false;
  let browsing = false;
  let error: string | null = null;

  const selfName = () => settings.name || deps.defaultName;
  const listener: DiscoveryListener = {
    seen(p) {
      error = null; // hearing anyone proves the network works
      if (p.id === deps.id) return;
      const address = bestAddress(p.addresses);
      if (!address) return;
      lastHeard.set(p.id, deps.clock.now());
      peers.set(p.id, { id: p.id, name: p.name, address, version: p.version, auth: p.auth });
    },
    gone(id) {
      peers.delete(id);
      lastHeard.delete(id);
    },
    error(reason) {
      if (browsing) error = describeNetworkError(reason);
    },
  };

  async function sayGoodbye(): Promise<void> {
    if (!announced) return;
    announced = null;
    await deps.transport.withdraw();
  }

  /** Brings the network in line with the settings and what the API wants: the one place that sends. */
  async function reconcile(): Promise<void> {
    if (!started || !settings.enabled) {
      await sayGoodbye();
      error = null;
      if (browsing) {
        browsing = false;
        peers.clear();
        lastHeard.clear();
        await deps.transport.close();
      }
      return;
    }
    try {
      if (!browsing) {
        browsing = true;
        deps.transport.browse(listener);
      }
      const next: Announcement | null = wanted && {
        id: deps.id,
        name: selfName(),
        version: deps.version,
        ...wanted,
      };
      const same = announced && next && JSON.stringify(announced) === JSON.stringify(next);
      if (same || (!announced && !next)) return;
      await sayGoodbye();
      if (next) {
        announced = next;
        await deps.transport.announce(next);
      }
    } catch (e) {
      error = describeNetworkError(e instanceof Error ? e.message : String(e));
    }
  }

  /** Starts the network side again from nothing: after a network change, or to retry after an error. */
  async function restart(): Promise<void> {
    if (!started || !settings.enabled || !browsing) return;
    error = null;
    try {
      await sayGoodbye();
    } catch {
      // The old network may be gone; there is nobody to say goodbye to.
    }
    announced = null;
    browsing = false;
    peers.clear();
    lastHeard.clear();
    try {
      await deps.transport.close();
    } catch {
      // Starting again below replaces it.
    }
    await reconcile();
  }

  const view = (): DiscoveryView => ({
    enabled: settings.enabled,
    name: settings.name,
    self: selfName(),
    error,
    defaultName: deps.defaultName,
    peers: [...peers.values()].sort((a, b) => a.name.localeCompare(b.name)),
  });

  return {
    async start() {
      started = true;
      await reconcile();
    },
    /** Saves a change from Preferences and puts it on the network at once. */
    async apply(change: Partial<DiscoverySettings>): Promise<DiscoveryView> {
      settings = normalizeDiscoverySettings({ ...settings, ...change });
      store.save(settings);
      await reconcile();
      return view();
    },
    /** Says where the API listens; a changed port or token gets a goodbye for the old one first. */
    async announce(next: { port: number; auth: boolean }): Promise<void> {
      wanted = next;
      await reconcile();
    },
    /** The API stopped: say goodbye, and announce nothing until it listens again. */
    async withdraw(): Promise<void> {
      wanted = null;
      await reconcile();
    },
    /** Asks the network who is there and forgets Peers that have gone quiet. Called on an interval. */
    async tick(): Promise<void> {
      if (!browsing) return;
      if (error) return restart(); // try again; a fixed firewall needs no network event
      deps.transport.requery();
      const cutoff = deps.clock.now() - requeryMs * missedRounds;
      for (const [id, heard] of lastHeard) {
        if (heard <= cutoff) {
          peers.delete(id);
          lastHeard.delete(id);
        }
      }
    },
    /** The computer joined or left a network: the library does not notice, so start again. */
    networkChanged: restart,
    /** Says goodbye, then closes the transport. */
    async stop() {
      started = false;
      wanted = null;
      await reconcile();
    },
    getView: view,
  };
}
