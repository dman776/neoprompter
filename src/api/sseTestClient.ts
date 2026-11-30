/** A client for the follow stream, for tests: reads server-sent events through `fetch`. */
export const TEST_TOKEN = 'abc';
const auth = { authorization: `Bearer ${TEST_TOKEN}` };
/** Aborts every stream still open; call it after each test. */
const open: Array<() => void> = [];
export const closeStreams = () => open.splice(0).forEach((close) => close());

export interface Event {
  event: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  data: any;
}
/** Reads a server-sent event stream: `next()` gives the next event, or null after a wait. */
export async function listen(base: string, headers: Record<string, string> = {}) {
  const controller = new AbortController();
  const res = await fetch(`${base}/api/follow?protocol=1`, {
    headers: { ...auth, ...headers },
    signal: controller.signal,
  });
  open.push(() => controller.abort());
  const reader = res.body?.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const next = async (waitMs = 1500): Promise<Event | null> => {
    const end = Date.now() + waitMs;
    for (;;) {
      const cut = buffer.indexOf('\n\n');
      if (cut >= 0) {
        const block = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 2);
        const event = /^event: (.*)$/m.exec(block)?.[1] ?? 'message';
        const data = /^data: (.*)$/m.exec(block)?.[1];
        return { event, data: data === undefined ? null : JSON.parse(data) };
      }
      const left = end - Date.now();
      if (left <= 0 || !reader) return null;
      const chunk = await Promise.race([
        reader.read().catch(() => ({ done: true, value: undefined })),
        new Promise<null>((r) => setTimeout(() => r(null), left)),
      ]);
      if (chunk === null) return null;
      if (chunk.done) return { event: '__end', data: null };
      buffer += decoder.decode(chunk.value, { stream: true });
    }
  };
  return { res, next, close: () => controller.abort() };
}
export const eventsWithin = async (stream: Awaited<ReturnType<typeof listen>>, ms: number) => {
  const got: Event[] = [];
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const e = await stream.next(Math.max(1, end - Date.now()));
    if (e) got.push(e);
  }
  return got;
};
export const until = async (condition: () => boolean, ms = 2000) => {
  const end = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
};
