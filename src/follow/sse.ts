/** One server-sent event: its name (`message` when it has none) and its data. */
export interface SseEvent {
  event: string;
  data: string;
}

/**
 * Reads a server-sent event stream a piece at a time. A chunk may end anywhere: in the middle of
 * a line, between the CR and LF of a line end, or before the blank line that ends an event, so
 * the parser keeps what it has not finished. Only `event` and `data` fields count; comments, ids
 * and retry hints are ignored, and an event with no data is not an event.
 */
export function createSseParser(onEvent: (event: SseEvent) => void) {
  let pending = '';
  let name = '';
  let data: string[] = [];

  function line(text: string): void {
    if (text === '') {
      if (data.length > 0) onEvent({ event: name || 'message', data: data.join('\n') });
      name = '';
      data = [];
      return;
    }
    if (text.startsWith(':')) return;
    const colon = text.indexOf(':');
    const field = colon < 0 ? text : text.slice(0, colon);
    let value = colon < 0 ? '' : text.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') name = value;
    else if (field === 'data') data.push(value);
  }

  return {
    /** The stream has ended: a CR that was waiting for an LF is a line end after all. */
    end(): void {
      if (pending.endsWith('\r')) this.push('\n');
    },
    push(chunk: string): void {
      pending += chunk;
      // A trailing CR may be the first half of CRLF, so it waits for the next chunk.
      for (;;) {
        const end = pending.search(/\r\n|\n|\r(?!$)/);
        if (end < 0) return;
        const ending = pending.startsWith('\r\n', end) ? 2 : 1;
        line(pending.slice(0, end));
        pending = pending.slice(end + ending);
      }
    },
  };
}
