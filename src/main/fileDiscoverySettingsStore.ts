import {
  defaultDiscoverySettings,
  normalizeDiscoverySettings,
  type DiscoverySettingsStore,
} from '../discovery';
import { createJsonFile } from './jsonFile';

/** Peer discovery settings (on or off, Computer name) persisted as JSON on disk (main process only). */
export function createFileDiscoverySettingsStore(file: string): DiscoverySettingsStore {
  const json = createJsonFile(file, {
    parse: (raw) =>
      normalizeDiscoverySettings(raw as Parameters<typeof normalizeDiscoverySettings>[0]),
    fallback: () => ({ ...defaultDiscoverySettings }),
  });
  return { load: json.read, save: json.write };
}
