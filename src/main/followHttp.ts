import { createSseParser } from '../follow/sse';
import type {
  ConnectResult,
  FollowTransport,
  MasterRef,
  ScriptResult,
  StreamHandlers,
} from '../follow';
import { FOLLOW_PROTOCOL } from '../discovery/settings';
import type { Script } from '../core';

/** How long a Master has to answer before it counts as unreachable. The stream itself has no limit. */
const ANSWER_MS = 5000;

function urlFor(master: MasterRef, path: string): string {
  const host = master.address.includes(':') ? `[${master.address}]` : master.address;
  return `http://${host}:${master.port}${path}`;
}

/** The Master's own words for a refusal (`{ error }`), or the HTTP status text. */
async function reason(res: Response): Promise<string> {
  const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
  return typeof body?.error === 'string' ? body.error : res.statusText;
}

/**
 * The real network side of following (ADR 0007): plain HTTP to the Master's follow routes with the
 * token, the stream read as server-sent events. `status` 0 means nobody answered.
 */
export function createHttpFollowTransport(): FollowTransport {
  async function ask(
    master: MasterRef,
    path: string,
    extra: Record<string, string>,
    signal: AbortSignal,
  ) {
    return fetch(urlFor(master, path), {
      headers: { authorization: `Bearer ${master.token}`, ...extra },
      signal,
    });
  }

  return {
    async connect(master, ownName, handlers: StreamHandlers): Promise<ConnectResult> {
      const controller = new AbortController();
      const giveUp = setTimeout(() => controller.abort(), ANSWER_MS);
      let res: Response;
      try {
        res = await ask(
          master,
          `/api/follow?protocol=${FOLLOW_PROTOCOL}`,
          { 'x-neoprompter-name': ownName, accept: 'text/event-stream' },
          controller.signal,
        );
      } catch (e) {
        return { ok: false, status: 0, message: e instanceof Error ? e.message : String(e) };
      } finally {
        clearTimeout(giveUp);
      }
      if (!res.ok || !res.body) {
        return { ok: false, status: res.status, message: await reason(res) };
      }

      let closedByUs = false;
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      const parser = createSseParser((e) => {
        let data: unknown;
        try {
          data = JSON.parse(e.data);
        } catch {
          return; // not ours; a Master only sends JSON
        }
        handlers.onEvent({ event: e.event, data });
      });
      void (async () => {
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            parser.push(decoder.decode(value, { stream: true }));
          }
          parser.end();
        } catch {
          // Reset, aborted or unreadable: the stream is over either way.
        }
        if (!closedByUs) handlers.onEnd();
      })();
      return {
        ok: true,
        close() {
          closedByUs = true;
          controller.abort();
        },
      };
    },

    async getScript(master): Promise<ScriptResult> {
      const controller = new AbortController();
      const giveUp = setTimeout(() => controller.abort(), ANSWER_MS);
      try {
        const res = await ask(master, '/api/script', {}, controller.signal);
        if (!res.ok) return { ok: false, status: res.status, message: await reason(res) };
        const body = (await res.json()) as {
          protocol?: unknown;
          revision?: unknown;
          name?: unknown;
          lines?: unknown;
        };
        if (
          body.protocol !== FOLLOW_PROTOCOL ||
          typeof body.revision !== 'number' ||
          !Array.isArray(body.lines)
        ) {
          return {
            ok: false,
            status: 400,
            message: 'The Script was not in a form this version knows',
          };
        }
        const script = {
          name: typeof body.name === 'string' ? body.name : '',
          lines: body.lines,
        } as Script;
        return { ok: true, revision: body.revision, script };
      } catch (e) {
        return { ok: false, status: 0, message: e instanceof Error ? e.message : String(e) };
      } finally {
        clearTimeout(giveUp);
      }
    },
  };
}
