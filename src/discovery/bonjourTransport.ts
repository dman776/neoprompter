import { Bonjour, type Browser, type Service } from 'bonjour-service';
import type { Announcement, DiscoveryListener, DiscoveryTransport, SeenPeer } from './index';

export const SERVICE_TYPE = 'neoprompter';

/** A Peer from the TXT record of what the network told us; null when it is not one of ours. */
function toPeer(service: Service): SeenPeer | null {
  const txt = (service.txt ?? {}) as Record<string, unknown>;
  const id = typeof txt.id === 'string' ? txt.id : '';
  if (!id) return null;
  return {
    id,
    name: typeof txt.name === 'string' && txt.name ? txt.name : service.name,
    port: service.port,
    version: typeof txt.version === 'string' ? txt.version : '',
    auth: txt.auth === '1',
    follow: followFrom(txt.follow),
    addresses: service.addresses ?? [],
  };
}

/** The version of following a Peer announced, or null when it announced none. */
function followFrom(value: unknown): number | null {
  if (typeof value === 'number' && Number.isInteger(value) && value > 0) return value;
  if (typeof value === 'string' && /^[1-9]\d*$/.test(value)) return Number(value);
  return null;
}

/** A name safe to use as a `.local` host name. */
function hostFor(name: string): string {
  const label = name.replace(/[^A-Za-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
  return `${label || 'neoprompter'}.local`;
}

/**
 * mDNS through `bonjour-service`. The library only reports a service the first time it sees it, so
 * a Peer that keeps answering is shown by opening a fresh browser on every `requery()`: it reports
 * every Peer that answers that round. A long-lived browser reports goodbyes.
 */
export function createBonjourTransport(deps: { hostname: string }): DiscoveryTransport {
  let bonjour: Bonjour | null = null;
  let listener: DiscoveryListener | null = null;
  let watching: Browser | null = null;
  let round: Browser | null = null;

  const instance = (): Bonjour =>
    (bonjour ??= new Bonjour(undefined, (e: unknown) =>
      listener?.error(e instanceof Error ? e.message : String(e)),
    ));
  const unpublish = () =>
    new Promise<void>((resolve) => (bonjour ? bonjour.unpublishAll(resolve) : resolve()));

  return {
    async announce(a: Announcement) {
      instance().publish({
        name: `${a.name} (${a.id.slice(0, 6)})`,
        type: SERVICE_TYPE,
        port: a.port,
        host: hostFor(deps.hostname),
        txt: {
          id: a.id,
          name: a.name,
          version: a.version,
          auth: a.auth ? '1' : '0',
          ...(a.follow !== null && { follow: String(a.follow) }),
        },
      });
    },
    withdraw: unpublish,
    browse(l) {
      listener = l;
      watching = instance().find({ type: SERVICE_TYPE });
      watching.on('up', (s) => {
        const p = toPeer(s);
        if (p) l.seen(p);
      });
      watching.on('down', (s) => {
        const p = toPeer(s);
        if (p) l.gone(p.id);
      });
    },
    requery() {
      if (!listener) return;
      const l = listener;
      watching?.update();
      round?.stop();
      round = instance().find({ type: SERVICE_TYPE }, (s) => {
        const p = toPeer(s);
        if (p) l.seen(p);
      });
    },
    async close() {
      round?.stop();
      watching?.stop();
      await unpublish();
      await new Promise<void>((resolve) => (bonjour ? bonjour.destroy(resolve) : resolve()));
      bonjour = null;
    },
  };
}
