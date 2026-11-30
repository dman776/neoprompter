/** What a Slave remembers about following, in `follow-settings.json`. */
export interface FollowSettings {
  /** The access token to use for each Master, by the id it announces. */
  tokens: Record<string, string>;
  /** The Master it was following when it last stopped or quit; null when it was not following. */
  following: { id: string; name: string } | null;
}
export const defaultFollowSettings: FollowSettings = { tokens: {}, following: null };

export interface FollowSettingsStore {
  load(): FollowSettings;
  save(settings: FollowSettings): void;
}
export function createMemoryFollowSettingsStore(
  initial?: Partial<FollowSettings>,
): FollowSettingsStore {
  let s = normalizeFollowSettings(initial);
  return { load: () => structuredClone(s), save: (n) => (s = structuredClone(n)) };
}

/** Sanitise what was read from disk: only string tokens for string ids, a following with both. */
export function normalizeFollowSettings(raw: unknown): FollowSettings {
  const given = (raw ?? {}) as Partial<{ tokens: unknown; following: unknown }>;
  const tokens: Record<string, string> = {};
  if (given.tokens && typeof given.tokens === 'object' && !Array.isArray(given.tokens)) {
    for (const [id, token] of Object.entries(given.tokens)) {
      if (id && typeof token === 'string' && token) tokens[id] = token;
    }
  }
  const f = given.following as { id?: unknown; name?: unknown } | null | undefined;
  const following =
    f && typeof f.id === 'string' && f.id && typeof f.name === 'string'
      ? { id: f.id, name: f.name }
      : null;
  return { tokens, following };
}
