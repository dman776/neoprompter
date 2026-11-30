import type { NetworkInterfaces } from '../api/addresses';

/**
 * Notices when this computer's network changes (it joined a Wi-Fi network, changed address, left
 * one), which the mDNS library does not. Only IPv4 addresses of real interfaces count: IPv6
 * addresses rotate by themselves and loopback never changes anything for a Peer.
 */
export function createNetworkWatcher(deps: {
  interfaces: () => NetworkInterfaces;
  onChange: () => void;
}) {
  const signature = (): string => {
    const found: string[] = [];
    for (const [name, list] of Object.entries(deps.interfaces())) {
      for (const i of list ?? []) {
        const v4 = i.family === 'IPv4' || i.family === 4;
        if (v4 && !i.internal) found.push(`${name}:${i.address}`);
      }
    }
    return found.sort().join(',');
  };
  let last: string | null = null;
  return {
    /** Looks now; called on an interval. The first look only remembers. */
    check(): void {
      const now = signature();
      const changed = last !== null && now !== last;
      last = now;
      if (changed) deps.onChange();
    },
  };
}
