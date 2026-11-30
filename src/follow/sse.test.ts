import { describe, expect, it } from 'vitest';
import { createSseParser, type SseEvent } from './sse';

function parse(...chunks: string[]): SseEvent[] {
  const got: SseEvent[] = [];
  const parser = createSseParser((e) => got.push(e));
  chunks.forEach((c) => parser.push(c));
  parser.end();
  return got;
}

describe('the server-sent event parser', () => {
  it('reads an event with a name and data', () => {
    expect(parse('event: state\ndata: {"a":1}\n\n')).toEqual([{ event: 'state', data: '{"a":1}' }]);
  });

  it('reads several events in one chunk', () => {
    expect(parse('event: hello\ndata: 1\n\nevent: state\ndata: 2\n\n')).toEqual([
      { event: 'hello', data: '1' },
      { event: 'state', data: '2' },
    ]);
  });

  it('calls an event with no name "message"', () => {
    expect(parse('data: hi\n\n')).toEqual([{ event: 'message', data: 'hi' }]);
  });

  it('waits for the rest when a chunk ends in the middle of a line', () => {
    expect(parse('event: sta', 'te\ndata: {"a"', ':1}\n\n')).toEqual([
      { event: 'state', data: '{"a":1}' },
    ]);
  });

  it('waits for the blank line when a chunk ends between two lines of one event', () => {
    expect(parse('event: state\n', 'data: 1\n', '\n')).toEqual([{ event: 'state', data: '1' }]);
  });

  it('copes with every byte arriving on its own', () => {
    const text = 'event: hello\ndata: {"x":"y"}\n\nevent: state\ndata: 2\n\n';
    expect(parse(...text.split(''))).toEqual([
      { event: 'hello', data: '{"x":"y"}' },
      { event: 'state', data: '2' },
    ]);
  });

  it('accepts CRLF and lone CR line ends', () => {
    expect(parse('event: state\r\ndata: 1\r\n\r\n')).toEqual([{ event: 'state', data: '1' }]);
    expect(parse('event: state\rdata: 1\r\r')).toEqual([{ event: 'state', data: '1' }]);
  });

  it('keeps a CR and LF split across two chunks as one line end', () => {
    expect(parse('event: state\r', '\ndata: 1\r\n\r', '\n')).toEqual([
      { event: 'state', data: '1' },
    ]);
  });

  it('joins several data lines with a newline', () => {
    expect(parse('data: one\ndata: two\n\n')).toEqual([{ event: 'message', data: 'one\ntwo' }]);
  });

  it('ignores comments, ids and retry hints', () => {
    expect(parse(': keep alive\nid: 7\nretry: 100\nevent: state\ndata: 1\n\n')).toEqual([
      { event: 'state', data: '1' },
    ]);
  });

  it('drops only the one space after the colon', () => {
    expect(parse('data:  two spaces\n\ndata:none\n\n')).toEqual([
      { event: 'message', data: ' two spaces' },
      { event: 'message', data: 'none' },
    ]);
  });

  it('does not give an event that has not ended, nor one with no data', () => {
    expect(parse('event: state\ndata: 1\n')).toEqual([]);
    expect(parse('event: state\n\n')).toEqual([]);
  });

  it('starts the next event clean, with no name left over', () => {
    expect(parse('event: state\ndata: 1\n\ndata: 2\n\n')).toEqual([
      { event: 'state', data: '1' },
      { event: 'message', data: '2' },
    ]);
  });
});
