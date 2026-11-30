import {
  defaultFollowSettings,
  normalizeFollowSettings,
  type FollowSettingsStore,
} from '../follow';
import { createJsonFile } from './jsonFile';

/** What a Slave remembers about following (tokens by Master id, and whether it was following), as JSON on disk. */
export function createFileFollowSettingsStore(file: string): FollowSettingsStore {
  const json = createJsonFile(file, {
    parse: normalizeFollowSettings,
    fallback: () => structuredClone(defaultFollowSettings),
  });
  return { load: json.read, save: json.write };
}
