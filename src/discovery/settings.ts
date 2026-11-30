// Pure and free of Node imports, so Preferences can use it (src/discovery/index.ts reaches the API server).

/** What the Operator can change in Preferences, Network. */
export interface DiscoverySettings {
  /** Random, made once per install: how Peers tell this NeoPrompter from another, across restarts. */
  id: string;
  enabled: boolean;
  name: string;
  /** Let other NeoPrompters follow this one. Off until switched on, and only with an access token. */
  sharing: boolean;
  /** NeoPrompters the Operator added by address, for a network that blocks multicast. */
  manual: ManualPeer[];
}
/** A Peer added by address. The id is learned the first time it answers, and lets its token be found. */
export interface ManualPeer {
  address: string;
  port: number;
  id?: string;
}
export const MAX_MANUAL_PEERS = 8;
/** What Preferences may change. The id is never one of them. */
export type DiscoveryChange = Partial<Pick<DiscoverySettings, 'enabled' | 'name' | 'sharing'>>;
/** The version of following this app speaks, announced as `follow` while sharing. */
export const FOLLOW_PROTOCOL = 1;
export const MAX_COMPUTER_NAME = 40;
export const defaultDiscoverySettings: DiscoverySettings = {
  id: '',
  enabled: true,
  name: '',
  sharing: false,
  manual: [],
};

export interface DiscoverySettingsStore {
  load(): DiscoverySettings;
  save(settings: DiscoverySettings): void;
}
export function createMemoryDiscoverySettingsStore(
  initial?: Partial<DiscoverySettings>,
): DiscoverySettingsStore {
  let s = normalizeDiscoverySettings(initial);
  return { load: () => ({ ...s }), save: (n) => (s = { ...n }) };
}
/** Sanitise settings read from disk or the UI: on unless switched off, a trimmed, capped name, sharing only when asked for. */
export function normalizeDiscoverySettings(
  raw: Partial<DiscoverySettings> | null | undefined,
): DiscoverySettings {
  return {
    id: typeof raw?.id === 'string' ? raw.id.trim().slice(0, 64) : '',
    enabled: raw?.enabled !== false,
    name: typeof raw?.name === 'string' ? raw.name.trim().slice(0, MAX_COMPUTER_NAME).trim() : '',
    sharing: raw?.sharing === true,
    manual: normalizeManualPeers(raw?.manual),
  };
}

/** The saved manual Peers that have a text address and a usable port, without repeats, up to the limit. */
export function normalizeManualPeers(raw: unknown): ManualPeer[] {
  if (!Array.isArray(raw)) return [];
  const out: ManualPeer[] = [];
  for (const item of raw as Array<Partial<ManualPeer> | null>) {
    const address = typeof item?.address === 'string' ? item.address.trim().slice(0, 64) : '';
    const port = item?.port;
    if (!address || typeof port !== 'number' || !Number.isInteger(port)) continue;
    if (port < 1024 || port > 65535) continue;
    if (out.some((m) => m.address === address && m.port === port)) continue;
    const id = typeof item?.id === 'string' && item.id ? item.id.slice(0, 64) : undefined;
    out.push({ address, port, ...(id && { id }) });
    if (out.length === MAX_MANUAL_PEERS) break;
  }
  return out;
}
