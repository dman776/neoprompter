import type { Command, Script } from '../core';
import type {
  ConnectResult,
  FollowScheduler,
  FollowTransport,
  MasterRef,
  ScriptResult,
  StreamEvent,
  StreamHandlers,
} from './index';

/** One stream a test opened to a Master, and what a test can make the Master do with it. */
export interface FakeStream {
  master: MasterRef;
  ownName: string;
  closed: boolean;
  emit(event: string, data: unknown): void;
  end(): void;
}

export interface FakeTransport extends FollowTransport {
  streams: FakeStream[];
  scriptFetches: MasterRef[];
  /** What the next `connect` answers; a function sees the number of this attempt (from 0). */
  connectResult: ConnectResult | ((attempt: number) => ConnectResult);
  /** What `getScript` answers. */
  scriptResult: ScriptResult | (() => ScriptResult);
  /** While set, `getScript` waits for it. */
  scriptGate: Promise<void> | null;
}

const OK = { ok: true } as const;

export function createFakeTransport(): FakeTransport {
  const t: FakeTransport = {
    streams: [],
    scriptFetches: [],
    connectResult: OK as ConnectResult,
    scriptResult: { ok: true, revision: 1, script: { name: 'Sermon', lines: ['One', 'Two'] } },
    scriptGate: null,
    async connect(master: MasterRef, ownName: string, handlers: StreamHandlers) {
      const attempt = t.streams.length;
      const stream: FakeStream = {
        master,
        ownName,
        closed: false,
        emit: (event, data) => handlers.onEvent({ event, data } as StreamEvent),
        end: () => handlers.onEnd(),
      };
      t.streams.push(stream);
      const result =
        typeof t.connectResult === 'function' ? t.connectResult(attempt) : t.connectResult;
      if (!result.ok) return result;
      return { ok: true, close: () => void (stream.closed = true) };
    },
    async getScript(master: MasterRef) {
      t.scriptFetches.push(master);
      if (t.scriptGate) await t.scriptGate;
      return typeof t.scriptResult === 'function' ? t.scriptResult() : t.scriptResult;
    },
  };
  return t;
}

/** A scheduler a test moves by hand, remembering the delay of every timer asked for. */
export interface FakeScheduler extends FollowScheduler {
  delays: number[];
  pending(): number;
  advance(ms: number): void;
}
export function createFakeScheduler(): FakeScheduler {
  let now = 0;
  let nextId = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    delays: [],
    after(ms, fn) {
      this.delays.push(ms);
      const id = nextId++;
      timers.set(id, { at: now + ms, fn });
      return () => void timers.delete(id);
    },
    pending: () => timers.size,
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...timers.entries()]
          .filter(([, t]) => t.at <= end)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].fn();
      }
      now = end;
    },
  };
}

export const sampleScript: Script = { name: 'Sermon', lines: ['One', 'Two'] };
export type Dispatched = Command[];
