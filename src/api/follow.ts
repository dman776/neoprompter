import type { Core, FollowView, NotificationColor } from '../core';
import { FOLLOW_PROTOCOL, MAX_COMPUTER_NAME } from '../discovery/settings';
import type { EventStream, Route } from './index';

export const MAX_FOLLOWERS = 8;
export const DEFAULT_HEARTBEAT_MS = 1000;
/** A Slave extrapolates from the last state, so a new one is only needed when the reading differs
 * from where that prediction puts it by more than this many Script lines. */
const JUMP_LINES = 0.05;

export interface FollowDeps {
  core: Core;
  /** Sharing is on (and so a token is set); both routes answer 403 while it is not. */
  isSharing(): boolean;
  /** This Master, for the hello a Slave reads first. */
  identity(): { id: string; name: string };
  maxFollowers?: number;
  heartbeatMs?: number;
  /** The clock for `at` and for predicting the Slave's extrapolation (tests pass the core's). */
  now?: () => number;
  /** Called with the followers' names whenever someone connects or leaves. */
  onFollowersChanged?(names: string[]): void;
}

/** A Producer's message, as the API accepted it: the text, and the color and display time if given. */
export interface ForwardedNotification {
  text: string;
  color?: NotificationColor;
  durationMs?: number;
}

export interface FollowRoutes {
  routes: Route[];
  /** Names of the NeoPrompters following now, in the order they came. */
  followers(): string[];
  /**
   * Passes a Producer's message on: every follower gets a `notify` event, and raises a Notification
   * of its own. Nothing is sent once sharing is off, or to a follower that has gone.
   */
  notify(notification: ForwardedNotification): void;
  /** Says goodbye to every follower and ends their streams (the app is closing, or the API moved). */
  closeAll(reason: string): void;
}

/** The names a Slave gives itself are shown to the Operator, so keep them short and plain. */
function followerName(header: string | string[] | undefined): string {
  const raw = (Array.isArray(header) ? header[0] : header) ?? '';
  const name = raw
    .replace(/[\u0000-\u001f]+/g, ' ')
    .trim()
    .slice(0, MAX_COMPUTER_NAME)
    .trim();
  return name || 'Another NeoPrompter';
}

const sameReading = (a: FollowView, b: FollowView) =>
  a.revision === b.revision &&
  a.mode === b.mode &&
  a.playing === b.playing &&
  a.direction === b.direction &&
  a.speedLevel === b.speedLevel;
const lineIndex = (v: FollowView) => v.anchor.line + v.anchor.fraction;

/**
 * What a Master shares with the NeoPrompters that follow it (ADR 0007): its loaded Script as data
 * and a stream of where it reads. Both are read-only, and the server's token and address checks
 * apply before either route runs.
 */
export function createFollowRoutes(deps: FollowDeps): FollowRoutes {
  const { core } = deps;
  const now = deps.now ?? Date.now;
  const heartbeatMs = deps.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
  const maxFollowers = deps.maxFollowers ?? MAX_FOLLOWERS;
  const followers: Array<{ name: string; stream: EventStream; bye(reason: string): void }> = [];
  const changed = () => deps.onFollowersChanged?.(followers.map((f) => f.name));

  const script: Route = {
    method: 'GET',
    path: '/api/script',
    handler(_req, res) {
      if (!deps.isSharing()) return res.json(403, { error: 'Sharing is off' });
      const state = core.getState();
      res.json(200, {
        protocol: FOLLOW_PROTOCOL,
        revision: state.scriptRevision,
        name: state.script.name,
        lines: state.script.lines,
      });
    },
  };

  const follow: Route = {
    method: 'GET',
    path: '/api/follow',
    handler(req, res) {
      if (!deps.isSharing()) return res.json(403, { error: 'Sharing is off' });
      if (req.query.get('protocol') !== String(FOLLOW_PROTOCOL)) {
        return res.json(400, {
          error: `Unsupported follow protocol. Ask with ?protocol=${FOLLOW_PROTOCOL}.`,
          supported: FOLLOW_PROTOCOL,
        });
      }
      if (followers.length >= maxFollowers) {
        return res.json(503, {
          error: `Already followed by ${maxFollowers} NeoPrompters, which is the most.`,
        });
      }

      const stream = res.stream();
      let last: { view: FollowView; at: number } | null = null;
      const sendState = () => {
        const view = core.getFollowView();
        const at = now();
        last = { view, at };
        stream.send('state', { ...view, at });
      };
      const bye = (reason: string) => {
        stream.send('bye', { reason });
        stream.end();
      };
      /** Only what a Slave could not work out for itself: a change, or a jump from its prediction. */
      const onCoreChange = () => {
        if (!deps.isSharing()) return bye('Sharing was switched off');
        const view = core.getFollowView();
        if (last && sameReading(last.view, view)) {
          const predicted = lineIndex(last.view) + (last.view.rate * (now() - last.at)) / 1000;
          if (Math.abs(lineIndex(view) - predicted) <= JUMP_LINES) return;
        }
        sendState();
      };

      const entry = { name: followerName(req.headers['x-neoprompter-name']), stream, bye };
      followers.push(entry);
      changed();
      const unsubscribe = core.subscribe(onCoreChange);
      const heartbeat = setInterval(() => {
        if (!deps.isSharing()) return bye('Sharing was switched off');
        sendState();
      }, heartbeatMs);
      stream.onClose(() => {
        clearInterval(heartbeat);
        unsubscribe();
        const at = followers.indexOf(entry);
        if (at >= 0) {
          followers.splice(at, 1);
          changed();
        }
      });

      const state = core.getState();
      stream.send('hello', {
        protocol: FOLLOW_PROTOCOL,
        masterId: deps.identity().id,
        name: deps.identity().name,
        revision: state.scriptRevision,
        mode: state.mode,
      });
      sendState();
    },
  };

  return {
    routes: [script, follow],
    followers: () => followers.map((f) => f.name),
    notify(notification) {
      if (!deps.isSharing()) return;
      followers.forEach((f) => f.stream.send('notify', notification));
    },
    closeAll(reason) {
      [...followers].forEach((f) => f.bye(reason));
    },
  };
}
