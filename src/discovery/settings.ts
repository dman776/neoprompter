// Pure and free of Node imports, so Preferences can use it (src/discovery/index.ts reaches the API server).

/** What the Operator can change in Preferences, Network. */
export interface DiscoverySettings {
  enabled: boolean;
  name: string;
}
export const MAX_COMPUTER_NAME = 40;
export const defaultDiscoverySettings: DiscoverySettings = { enabled: true, name: '' };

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
/** Sanitise settings read from disk or the UI: on unless switched off, a trimmed, capped name. */
export function normalizeDiscoverySettings(
  raw: Partial<DiscoverySettings> | null | undefined,
): DiscoverySettings {
  return {
    enabled: raw?.enabled !== false,
    name: typeof raw?.name === 'string' ? raw.name.trim().slice(0, MAX_COMPUTER_NAME).trim() : '',
  };
}
