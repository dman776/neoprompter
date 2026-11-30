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
  /** The version of following this NeoPrompter can be followed in, or null when it is not sharing. */
  follow: number | null;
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

/** What asking a NeoPrompter at an address (`GET /api/status`) came back with. */
export type ProbeResult =
  | { kind: 'ok'; id: string; name: string; version: string; auth: boolean; follow: number | null }
  | { kind: 'needsToken' }
  | { kind: 'unreachable' };
/** Asks the NeoPrompter at an address who it is; injected, so discovery stays headless. */
export type PeerProbe = (address: string, port: number, token: string) => Promise<ProbeResult>;

/** What adding a Peer by address came to, in words Preferences can show. */
export type AddManualResult =
  { ok: true; view: DiscoveryView } | { ok: false; needsToken?: boolean; message: string };

/** What Preferences gets back from adding a Peer by address: the new Peers view, or why not. */
export type AddManualPeerResult =
  { ok: true; view: PeersView } | { ok: false; needsToken?: boolean; message: string };

/** A Peer as Preferences shows it. */
export interface PeerView {
  id: string;
  name: string;
  address: string;
  /** The port its API listens on, which following needs. */
  port: number;
  version: string;
  auth: boolean;
  /** This app can follow it now: it shares, in a version this app speaks. */
  followable: boolean;
  /** In plain words, for the Peers list. */
  followNote: string;
  /** Added by address, not found on the network; the Operator can remove it. */
  manual?: boolean;
}

/** What Preferences shows in Network > Peers: discovery, plus who follows this NeoPrompter. */
export interface PeersView extends DiscoveryView {
  /** Computer names of the NeoPrompters following this one now. */
  followers: string[];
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
  /** Other NeoPrompters may follow this one. False while this one follows another. */
  sharing: boolean;
  /** This NeoPrompter is following another, so it is not a Master meanwhile. */
  followingAnother: boolean;
  /** Sharing can be switched on: an access token is set. */
  canShare: boolean;
  /** Why the network cannot be searched, in plain words; null while it can. */
  error: string | null;
  peers: PeerView[];
}

export * from './settings';
import {
  createMemoryDiscoverySettingsStore,
  FOLLOW_PROTOCOL,
  MAX_MANUAL_PEERS,
  normalizeDiscoverySettings,
  type DiscoveryChange,
  type DiscoverySettingsStore,
  type ManualPeer,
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

/** What the Peers list says about following a Peer, from the `follow` version it announced. */
function followState(follow: number | null): { followable: boolean; followNote: string } {
  if (follow === FOLLOW_PROTOCOL) return { followable: true, followNote: 'Can be followed' };
  if (follow !== null && follow > FOLLOW_PROTOCOL) {
    return { followable: false, followNote: 'Needs a newer version of NeoPrompter here' };
  }
  return {
    followable: false,
    followNote: 'Cannot be followed: sharing is off, or it is an older version',
  };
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
  /** Makes this install's id, once, when none is saved. */
  newId: () => string;
  /** The computer's own name, used until the Operator types a Computer name. */
  defaultName: string;
  version: string;
  store?: DiscoverySettingsStore;
  /** How often `tick()` is called; a Peer is dropped after `missedRounds` of these in silence. */
  requeryMs?: number;
  missedRounds?: number;
  /** Asks a NeoPrompter at an address who it is. Without it, Peers cannot be added by address. */
  probe?: PeerProbe;
  /** A token saved for the Peer with this id (what following uses), or ''. */
  tokenFor?: (id: string) => string;
  /** Keeps the token the Operator typed when adding a Peer, so following does not ask again. */
  rememberToken?: (id: string, token: string) => void;
}) {
  const requeryMs = deps.requeryMs ?? DEFAULT_REQUERY_MS;
  const missedRounds = deps.missedRounds ?? DEFAULT_MISSED_ROUNDS;
  const store = deps.store ?? createMemoryDiscoverySettingsStore();
  let settings = normalizeDiscoverySettings(store.load());
  if (!settings.id) {
    settings = { ...settings, id: deps.newId() };
    store.save(settings);
  }
  /** An access token is set, as the API last said; sharing needs one. */
  let tokenSet = false;
  /** This NeoPrompter follows another: it cannot be followed, so no chains and no loops. */
  let followingAnother = false;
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
      if (p.id === settings.id) return;
      const address = bestAddress(p.addresses);
      if (!address) return;
      lastHeard.set(p.id, deps.clock.now());
      peers.set(p.id, {
        id: p.id,
        name: p.name,
        address,
        port: p.port,
        version: p.version,
        auth: p.auth,
        ...followState(p.follow),
      });
    },
    gone(id) {
      peers.delete(id);
      lastHeard.delete(id);
    },
    error(reason) {
      if (browsing) error = describeNetworkError(reason);
    },
  };

  /** What each manual Peer last said, by address and port; empty until it first answers. */
  const manualSeen = new Map<string, Omit<Extract<ProbeResult, { kind: 'ok' }>, 'kind'>>();
  /** Whether the last ask got an answer: `token` means it answered but wanted a token we lack. */
  const manualState = new Map<string, 'up' | 'down' | 'token'>();
  const keyOf = (m: { address: string; port: number }) => `${m.address}|${m.port}`;

  const manualViews = (): PeerView[] =>
    settings.manual.flatMap((m): PeerView[] => {
      const key = keyOf(m);
      const seen = manualSeen.get(key);
      const state = manualState.get(key);
      if (seen && peers.has(seen.id)) return []; // heard on the network too: that one is shown
      const base = { address: m.address, port: m.port, manual: true };
      if (!seen) {
        const note =
          state === 'token'
            ? 'Needs the access token'
            : state === 'down'
              ? 'Not answering'
              : 'Checking...';
        return [
          {
            ...base,
            id: m.id ?? `manual:${key}`,
            name: m.address,
            version: '',
            auth: state === 'token',
            followable: false,
            followNote: note,
          },
        ];
      }
      const follow =
        state === 'down'
          ? { followable: false, followNote: 'Not answering' }
          : followState(seen.follow);
      return [
        {
          ...base,
          id: seen.id,
          name: seen.name,
          version: seen.version,
          auth: seen.auth,
          ...follow,
        },
      ];
    });

  async function probeManual(m: ManualPeer): Promise<void> {
    if (!deps.probe) return;
    const key = keyOf(m);
    const token = (m.id && deps.tokenFor?.(m.id)) || '';
    let result: ProbeResult;
    try {
      result = await deps.probe(m.address, m.port, token);
    } catch {
      result = { kind: 'unreachable' };
    }
    if (!settings.manual.some((x) => keyOf(x) === key)) return; // removed while asking
    if (result.kind === 'ok') {
      const { kind: _kind, ...seen } = result;
      manualSeen.set(key, seen);
      manualState.set(key, 'up');
      if (m.id !== result.id) {
        settings = {
          ...settings,
          manual: settings.manual.map((x) => (keyOf(x) === key ? { ...x, id: result.id } : x)),
        };
        store.save(settings);
      }
    } else {
      manualState.set(key, result.kind === 'needsToken' ? 'token' : 'down');
    }
  }
  const refreshManual = () => Promise.all(settings.manual.map(probeManual)).then(() => undefined);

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
        id: settings.id,
        name: selfName(),
        version: deps.version,
        ...wanted,
        follow: settings.sharing && wanted.auth && !followingAnother ? FOLLOW_PROTOCOL : null,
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
    sharing: settings.sharing && !followingAnother,
    followingAnother,
    canShare: tokenSet && !followingAnother,
    peers: [...peers.values(), ...manualViews()].sort((a, b) => a.name.localeCompare(b.name)),
  });

  return {
    async start() {
      started = true;
      await reconcile();
      await refreshManual();
    },
    /** Saves a change from Preferences and puts it on the network at once. */
    async apply(change: DiscoveryChange): Promise<DiscoveryView> {
      const { enabled, name, sharing } = change;
      settings = normalizeDiscoverySettings({
        ...settings,
        ...(enabled !== undefined && { enabled }),
        ...(name !== undefined && { name }),
        ...(sharing !== undefined && { sharing: sharing && tokenSet && !followingAnother }),
      });
      store.save(settings);
      await reconcile();
      return view();
    },
    /** This NeoPrompter starts or stops following another one; while it does it is not a Master. */
    async setFollowing(on: boolean): Promise<void> {
      if (followingAnother === on) return;
      followingAnother = on;
      await reconcile();
    },
    /** Says where the API listens; a changed port or token gets a goodbye for the old one first. */
    async announce(next: { port: number; auth: boolean }): Promise<void> {
      tokenSet = next.auth;
      if (!next.auth && settings.sharing) {
        // Clearing the token ends sharing: there is nothing left to keep a Script private with.
        settings = { ...settings, sharing: false };
        store.save(settings);
      }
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
      const manual = refreshManual(); // started first, so the rest runs without waiting for it
      if (browsing) {
        if (error)
          await restart(); // try again; a fixed firewall needs no network event
        else {
          deps.transport.requery();
          const cutoff = deps.clock.now() - requeryMs * missedRounds;
          for (const [id, heard] of lastHeard) {
            if (heard <= cutoff) {
              peers.delete(id);
              lastHeard.delete(id);
            }
          }
        }
      }
      await manual;
    },
    /** The computer joined or left a network: the library does not notice, so start again. */
    async networkChanged(): Promise<void> {
      await restart();
      await refreshManual();
    },
    /**
     * Adds a NeoPrompter by address, for a network that blocks multicast. It only ever connects to
     * what the Operator typed, and only to a private address (the same rule as the API).
     */
    async addManual(input: {
      address: string;
      port?: number;
      token?: string;
    }): Promise<AddManualResult> {
      if (!deps.probe) return { ok: false, message: 'Adding by address is not available' };
      const address = input.address.trim().replace(/^\[(.*)\]$/, '$1');
      if (!isPrivateAddress(address) || address.includes('%')) {
        return {
          ok: false,
          message: 'Type an IP address on your local network, such as 192.168.1.20',
        };
      }
      const port = input.port ?? 4780;
      if (!Number.isInteger(port) || port < 1024 || port > 65535) {
        return { ok: false, message: 'The port is a number from 1024 to 65535' };
      }
      if (settings.manual.some((m) => m.address === address && m.port === port)) {
        return { ok: false, message: 'That address is already in the list' };
      }
      if (settings.manual.length >= MAX_MANUAL_PEERS) {
        return { ok: false, message: `The list holds ${MAX_MANUAL_PEERS}: remove one first` };
      }
      const token = (input.token ?? '').trim();
      let result: ProbeResult;
      try {
        result = await deps.probe(address, port, token);
      } catch {
        result = { kind: 'unreachable' };
      }
      if (result.kind === 'unreachable') {
        return {
          ok: false,
          message: `Nothing answered at ${address}:${port}. Check the address, and that NeoPrompter is running there.`,
        };
      }
      if (result.kind === 'needsToken') {
        return {
          ok: false,
          needsToken: true,
          message: token ? 'It did not accept that access token' : 'It needs the access token',
        };
      }
      if (result.id === settings.id) return { ok: false, message: 'That is this computer' };
      const { kind: _kind, ...seen } = result;
      const key = keyOf({ address, port });
      manualSeen.set(key, seen);
      manualState.set(key, 'up');
      settings = { ...settings, manual: [...settings.manual, { address, port, id: result.id }] };
      store.save(settings);
      if (token) deps.rememberToken?.(result.id, token);
      return { ok: true, view: view() };
    },
    /** Takes a manual Peer out of the list. */
    removeManual(address: string, port: number): DiscoveryView {
      const key = keyOf({ address, port });
      settings = { ...settings, manual: settings.manual.filter((m) => keyOf(m) !== key) };
      store.save(settings);
      manualSeen.delete(key);
      manualState.delete(key);
      return view();
    },
    /** Says goodbye, then closes the transport. */
    async stop() {
      started = false;
      wanted = null;
      await reconcile();
    },
    /** This NeoPrompter as a Master presents itself: its id and the name Peers see. */
    identity: () => ({ id: settings.id, name: selfName() }),
    getView: view,
  };
}
