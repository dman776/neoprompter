import type { PeerProbe, ProbeResult } from '../discovery';

/** How long a NeoPrompter has to answer before it counts as not answering. */
const ANSWER_MS = 3000;

/**
 * Asks the NeoPrompter at an address who it is, with `GET /api/status` and the token if there is one.
 * Used only for an address the Operator typed (a Peer added by hand). 401 or 403 means it answered
 * but wants a token; anything that is not a NeoPrompter's answer counts as nobody there.
 */
export function createHttpPeerProbe(): PeerProbe {
  return async (address, port, token): Promise<ProbeResult> => {
    const host = address.includes(':') ? `[${address}]` : address;
    try {
      const res = await fetch(`http://${host}:${port}/api/status`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        signal: AbortSignal.timeout(ANSWER_MS),
      });
      if (res.status === 401 || res.status === 403) return { kind: 'needsToken' };
      if (!res.ok) return { kind: 'unreachable' };
      const body = (await res.json()) as Record<string, unknown>;
      if (typeof body.id !== 'string' || !body.id) return { kind: 'unreachable' }; // not a NeoPrompter this app knows
      const follow = typeof body.follow === 'number' && body.follow > 0 ? body.follow : null;
      return {
        kind: 'ok',
        id: body.id,
        name: typeof body.name === 'string' && body.name ? body.name : address,
        version: typeof body.version === 'string' ? body.version : '',
        auth: body.auth === true,
        follow,
      };
    } catch {
      return { kind: 'unreachable' };
    }
  };
}
