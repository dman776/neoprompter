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
  /** This computer's name, as Peers see it. */
  self: string;
  peers: PeerView[];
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
  name: string;
  version: string;
  /** How often `tick()` is called; a Peer is dropped after `missedRounds` of these in silence. */
  requeryMs?: number;
  missedRounds?: number;
}) {
  const requeryMs = deps.requeryMs ?? DEFAULT_REQUERY_MS;
  const missedRounds = deps.missedRounds ?? DEFAULT_MISSED_ROUNDS;
  const peers = new Map<string, PeerView>();
  const lastHeard = new Map<string, number>();
  let announced: { port: number; auth: boolean } | null = null;

  async function withdraw(): Promise<void> {
    if (!announced) return;
    announced = null;
    await deps.transport.withdraw();
  }

  return {
    start() {
      deps.transport.browse({
        seen(p) {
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
        error: () => undefined,
      });
    },
    /** Announces this NeoPrompter; a changed port or token gets a goodbye for the old one first. */
    async announce(next: { port: number; auth: boolean }): Promise<void> {
      if (announced?.port === next.port && announced.auth === next.auth) return;
      await withdraw();
      announced = next;
      await deps.transport.announce({
        id: deps.id,
        name: deps.name,
        version: deps.version,
        ...next,
      });
    },
    withdraw,
    /** Asks the network who is there and forgets Peers that have gone quiet. Called on an interval. */
    tick() {
      deps.transport.requery();
      const cutoff = deps.clock.now() - requeryMs * missedRounds;
      for (const [id, heard] of lastHeard) {
        if (heard <= cutoff) {
          peers.delete(id);
          lastHeard.delete(id);
        }
      }
    },
    /** Says goodbye, then closes the transport. */
    async stop() {
      await withdraw();
      await deps.transport.close();
    },
    getView: (): DiscoveryView => ({
      self: deps.name,
      peers: [...peers.values()].sort((a, b) => a.name.localeCompare(b.name)),
    }),
  };
}
