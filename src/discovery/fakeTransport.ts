import type { Announcement, DiscoveryListener, DiscoveryTransport, SeenPeer } from './index';

/** A transport for tests: records what discovery asked of it and lets a test play the network. */
export interface FakeTransport extends DiscoveryTransport {
  announced: Announcement[];
  withdrawals: number;
  requeries: number;
  closed: boolean;
  browses: number;
  /** The next announce rejects with this message, once. */
  rejectNextAnnounce: string | null;
  hear(peer: SeenPeer): void;
  hearGoodbye(id: string): void;
  fail(reason: string): void;
}

export function createFakeTransport(): FakeTransport {
  let listener: DiscoveryListener | null = null;
  const t: FakeTransport = {
    announced: [],
    withdrawals: 0,
    requeries: 0,
    closed: false,
    browses: 0,
    rejectNextAnnounce: null,
    async announce(a) {
      if (t.rejectNextAnnounce) {
        const reason = t.rejectNextAnnounce;
        t.rejectNextAnnounce = null;
        throw new Error(reason);
      }
      t.announced.push(a);
    },
    async withdraw() {
      t.withdrawals += 1;
    },
    browse(l) {
      listener = l;
      t.browses += 1;
      t.closed = false;
    },
    requery() {
      t.requeries += 1;
    },
    async close() {
      t.closed = true;
    },
    hear: (peer) => listener?.seen(peer),
    hearGoodbye: (id) => listener?.gone(id),
    fail: (reason) => listener?.error(reason),
  };
  return t;
}
