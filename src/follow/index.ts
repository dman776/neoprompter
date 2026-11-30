import type { Command, FollowState, NotificationColor, Script } from '../core';
import { FOLLOW_PROTOCOL } from '../discovery/settings';
import type { FollowSettingsStore } from './settings';

export * from './settings';
export { createSseParser, type SseEvent } from './sse';

/** A Master to follow, as the Peers list found it, with the token the Operator gave for it. */
export interface MasterRef {
  id: string;
  name: string;
  address: string;
  port: number;
  token: string;
}

/** One event from the Master's stream, its data already read as JSON. */
export interface StreamEvent {
  event: string;
  data: unknown;
}
export interface StreamHandlers {
  onEvent(event: StreamEvent): void;
  /** The stream ended from either side, or broke. */
  onEnd(): void;
}
/** `status` is the HTTP status, or 0 when the Master could not be reached at all. */
export type ConnectResult =
  { ok: true; close(): void } | { ok: false; status: number; message: string };
export type ScriptResult =
  { ok: true; revision: number; script: Script } | { ok: false; status: number; message: string };

/** The network side, injected: `src/main/followHttp.ts` is the real one. */
export interface FollowTransport {
  /** Opens the Master's stream. Resolves when the Master has answered; events follow through `handlers`. */
  connect(master: MasterRef, ownName: string, handlers: StreamHandlers): Promise<ConnectResult>;
  getScript(master: MasterRef): Promise<ScriptResult>;
}
/** Timers, injected so a test moves time by hand. `after` returns a way to cancel. */
export interface FollowScheduler {
  after(ms: number, fn: () => void): () => void;
}

export type FollowStatus = 'idle' | 'connecting' | 'following' | 'lost' | 'refused';
export interface FollowClientView {
  status: FollowStatus;
  master: { id: string; name: string } | null;
  /** Why it is lost or refused, in plain words. */
  reason: string | null;
}

/** What starting to follow answers to Preferences: whether it is under way, and if not, why. */
export interface FollowStartResult {
  ok: boolean;
  /** A token is missing or was not accepted, so asking for one may fix it. */
  needsToken?: boolean;
  message?: string | null;
  view?: FollowClientView;
}

/** The most a Notification's text may be, as the Master's API allows it. */
const MAX_NOTIFICATION_TEXT = 500;

/** Without a word from the Master for this long (three heartbeats), it counts as lost. */
export const WATCHDOG_MS = 3500;
/** Waits between tries to reach a lost Master; the last one repeats for as long as it takes. */
export const RETRY_MS = [1000, 2000, 5000, 10_000];

export interface FollowDeps {
  transport: FollowTransport;
  scheduler: FollowScheduler;
  store: FollowSettingsStore;
  /** The core's `dispatch`. */
  dispatch(command: Command): void;
  /** Shows a Notification to the Operator. */
  notify(text: string): void;
  /** This computer's name, which the Master lists as a follower. */
  ownName(): string;
  watchdogMs?: number;
  retryMs?: number[];
}

export interface FollowClient {
  /** Follows `master`; resolves once the first try has an answer. */
  follow(master: MasterRef): Promise<void>;
  /** Stops following and puts the Slave back as it was. */
  stop(): Promise<void>;
  /**
   * After a restart: looks for the Master it was following when it last stopped (`masterFound`
   * connects once discovery has it). False when it was not following, or has no token for that
   * Master any more, in which case it forgets it was.
   */
  resumeSaved(): boolean;
  /** Discovery heard the Master again: tries at once, at the address it has now. */
  masterFound(found: { id: string; address: string; port: number }): void;
  getView(): FollowClientView;
  subscribe(listener: (view: FollowClientView) => void): () => void;
}

/** What the Master's `state` event holds, kept only when it has the shape the core needs. */
interface MasterState extends FollowState {
  revision: number;
}
function readState(data: unknown): MasterState | null {
  const d = data as Partial<MasterState> | null;
  if (!d || typeof d !== 'object') return null;
  const a = d.anchor;
  if (
    (d.mode !== 'edit' && d.mode !== 'run') ||
    typeof d.playing !== 'boolean' ||
    (d.direction !== 'forward' && d.direction !== 'reverse') ||
    typeof d.speedLevel !== 'number' ||
    typeof d.rate !== 'number' ||
    typeof d.revision !== 'number' ||
    !a ||
    typeof a.line !== 'number' ||
    typeof a.fraction !== 'number'
  ) {
    return null;
  }
  return d as MasterState;
}

/**
 * Follows a Master (ADR 0007): reads its stream, fetches its Script, and gives the core the
 * commands that make this NeoPrompter show it. It reconnects by itself, with growing waits, for as
 * long as the Operator has not stopped; only a wrong token or a protocol it does not speak ends the
 * trying, because nothing will fix those but the Operator.
 */
export function createFollowClient(deps: FollowDeps): FollowClient {
  const watchdogMs = deps.watchdogMs ?? WATCHDOG_MS;
  const retryMs = deps.retryMs ?? RETRY_MS;
  const listeners = new Set<(view: FollowClientView) => void>();

  let master: MasterRef | null = null;
  let status: FollowStatus = 'idle';
  let reason: string | null = null;
  /** Bumps to void everything still in flight: callbacks of an old stream, a Script on its way. */
  let generation = 0;
  let connection: { close(): void } | null = null;
  let cancelWatchdog = () => {};
  let cancelRetry = () => {};
  let attempt = 0;
  /** The Master whose Script the core is showing, once `startFollowing` has been sent for it. */
  let shownFor: string | null = null;
  let revision: number | null = null;
  let helloSeen = false;
  let latest: MasterState | null = null;
  let busy = false;
  let confirmed = false;
  let lostSaid = false;

  const view = (): FollowClientView => ({
    status,
    master: master ? { id: master.id, name: master.name } : null,
    reason,
  });
  function setStatus(next: FollowStatus, why: string | null): void {
    if (status === next && reason === why) return;
    status = next;
    reason = why;
    const v = view();
    listeners.forEach((l) => l(v));
  }
  function closeConnection(): void {
    generation++;
    cancelWatchdog();
    cancelWatchdog = () => {};
    try {
      connection?.close();
    } catch {
      // Already gone.
    }
    connection = null;
  }
  function armWatchdog(): void {
    cancelWatchdog();
    const id = generation;
    cancelWatchdog = deps.scheduler.after(watchdogMs, () => {
      if (id === generation && master) lost(`No word from ${master.name}`);
    });
  }
  function scheduleRetry(): void {
    cancelRetry();
    const delay = retryMs[Math.min(attempt, retryMs.length - 1)];
    attempt++;
    cancelRetry = deps.scheduler.after(delay, () => void connectOnce());
  }

  /** The Master cannot be heard: hold where it is, say so once, and keep trying. */
  function lost(why: string): void {
    if (!master) return;
    const wasFollowing = status === 'following';
    closeConnection();
    if (shownFor !== null) deps.dispatch({ type: 'followFreeze' });
    setStatus('lost', why);
    if (wasFollowing && !lostSaid) {
      lostSaid = true;
      deps.notify(`Lost ${master.name}`);
    }
    scheduleRetry();
  }
  /** Only the Operator can fix this, so stop trying. */
  function refuse(why: string): void {
    closeConnection();
    cancelRetry();
    if (shownFor !== null) deps.dispatch({ type: 'followFreeze' });
    setStatus('refused', why);
  }
  function failed(result: { status: number }): void {
    if (!master) return;
    if (result.status === 401) return refuse('The access token was not accepted');
    if (result.status === 400) return refuse('Needs a newer version of NeoPrompter to follow it');
    const name = master.name;
    lost(
      result.status === 403
        ? `${name} is not sharing: sharing is off`
        : result.status === 503
          ? `${name} already has as many followers as it allows`
          : `Cannot reach ${name}`,
    );
  }

  /** The first state has been shown on this connection: it works, so remember it. */
  function confirm(): void {
    if (confirmed || !master) return;
    confirmed = true;
    attempt = 0;
    lostSaid = false;
    setStatus('following', null);
    const saved = deps.store.load();
    deps.store.save({
      tokens: { ...saved.tokens, [master.id]: master.token },
      following: { id: master.id, name: master.name },
    });
  }

  /**
   * Shows the Master's states in order, fetching the Script first when it is not the one it has:
   * at the start, so there is something to show, and again when the Master's Script changed while
   * it is in Run mode.
   */
  async function process(): Promise<void> {
    if (busy || !master) return;
    busy = true;
    const id = generation;
    let fetchedFor: unknown = null;
    try {
      while (id === generation && (latest || revision === null || shownFor !== master.id)) {
        const next = latest;
        const needScript =
          revision === null ||
          shownFor !== master.id ||
          (next !== null && next.mode === 'run' && next.revision !== revision);
        const key = next ?? 'no state yet';
        if (needScript && fetchedFor !== key) {
          fetchedFor = key; // one fetch per state, so a Master ahead of its Script cannot loop it
          const got = await deps.transport.getScript(master);
          if (id !== generation) return;
          if (!got.ok)
            return got.status === 401 ? refuse('The access token was not accepted') : failed(got);
          revision = got.revision;
          deps.dispatch(
            shownFor === master.id
              ? { type: 'followScript', script: got.script }
              : { type: 'startFollowing', name: master.name, script: got.script },
          );
          shownFor = master.id;
          continue;
        }
        if (!next) return;
        latest = null;
        const { mode, playing, direction, speedLevel, anchor, rate } = next;
        deps.dispatch({
          type: 'followState',
          state: { mode, playing, direction, speedLevel, anchor, rate },
        });
        confirm();
      }
    } finally {
      if (id === generation) busy = false;
    }
  }

  function onEvent(event: StreamEvent): void {
    if (!master) return;
    armWatchdog();
    const data = event.data as Record<string, unknown> | null;
    switch (event.event) {
      case 'hello': {
        if (helloSeen) return;
        const protocol = data?.protocol;
        if (typeof protocol !== 'number' || protocol !== FOLLOW_PROTOCOL) {
          return refuse(
            typeof protocol === 'number' && protocol > FOLLOW_PROTOCOL
              ? 'Needs a newer version of NeoPrompter to follow it'
              : 'This version of NeoPrompter cannot follow it',
          );
        }
        if (data?.masterId !== master.id) {
          return lost(`${master.name} is a different NeoPrompter now at that address`);
        }
        helloSeen = true;
        void process();
        return;
      }
      case 'state': {
        const next = readState(event.data);
        if (!next) return;
        latest = next;
        if (helloSeen) void process();
        return;
      }
      case 'notify': {
        // A Producer's message sent to the Master: show it here too, as a Notification of its own.
        const text =
          typeof data?.text === 'string' ? data.text.trim().slice(0, MAX_NOTIFICATION_TEXT) : '';
        if (!helloSeen || !text) return;
        const { color, durationMs } = data as { color?: unknown; durationMs?: unknown };
        deps.dispatch({
          type: 'notify',
          text,
          ...(typeof color === 'string' && { color: color as NotificationColor }),
          ...(typeof durationMs === 'number' &&
            Number.isFinite(durationMs) &&
            durationMs > 0 && { durationMs }),
        });
        return;
      }
      case 'bye':
        return lost(
          typeof data?.reason === 'string' && data.reason ? data.reason : `${master.name} stopped`,
        );
    }
  }

  async function connectOnce(): Promise<void> {
    if (!master) return;
    cancelRetry();
    closeConnection();
    const id = generation;
    helloSeen = false;
    latest = null;
    busy = false;
    confirmed = false;
    revision = null;
    const target = master;
    const result = await deps.transport.connect(target, deps.ownName(), {
      onEvent: (e) => id === generation && onEvent(e),
      onEnd: () => id === generation && lost(`The connection to ${target.name} ended`),
    });
    if (id !== generation) {
      if (result.ok) result.close();
      return;
    }
    if (!result.ok) return failed(result);
    connection = result;
    armWatchdog();
  }

  return {
    async follow(next) {
      // Already on it, unless it is only looking for the Master (no address yet): that connects now.
      if (
        master?.id === next.id &&
        master.address !== '' &&
        ['connecting', 'following', 'lost'].includes(status)
      ) {
        return;
      }
      closeConnection();
      cancelRetry();
      master = next;
      attempt = 0;
      lostSaid = false;
      setStatus('connecting', null);
      await connectOnce();
    },
    async stop() {
      closeConnection();
      cancelRetry();
      if (shownFor !== null) deps.dispatch({ type: 'stopFollowing' });
      shownFor = null;
      master = null;
      revision = null;
      attempt = 0;
      lostSaid = false;
      deps.store.save({ ...deps.store.load(), following: null });
      setStatus('idle', null);
    },
    resumeSaved() {
      const saved = deps.store.load();
      const was = saved.following;
      if (!was) return false;
      const token = saved.tokens[was.id];
      if (!token) {
        deps.store.save({ ...saved, following: null });
        return false;
      }
      master = { id: was.id, name: was.name, address: '', port: 0, token };
      attempt = 0;
      lostSaid = false;
      setStatus('lost', `Looking for ${was.name}`);
      return true;
    },
    masterFound(found) {
      if (!master || master.id !== found.id) return;
      master = { ...master, address: found.address, port: found.port };
      if (status === 'lost') void connectOnce();
    },
    getView: view,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
