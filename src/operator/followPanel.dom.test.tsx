// @vitest-environment jsdom
// Renderer seam: the Masters panel in Run mode's right column, where an Operator picks a Master
// to follow. It sits under the Text box and appears only when there is something to follow or stop.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCore, createFakeClock } from '../core';
import type { PeersView, PeerView } from '../discovery';
import type { FollowClientView } from '../follow';
import { App } from './App';
import { createFakeBridge } from './fakeBridge';
import type { PreferencesBridge } from './useCoreState';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLElement;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const peer = (over: Partial<PeerView>): PeerView => ({
  id: 'a',
  name: 'FOH Mac',
  address: '192.168.1.20',
  port: 4780,
  version: '0.5.0',
  auth: true,
  followable: true,
  followNote: 'Can be followed',
  ...over,
});
const FOH = peer({});
const LOBBY = peer({ id: 'c', name: 'Lobby Mac', address: '192.168.1.30', version: '0.5.1' });
const OLD = peer({
  id: 'o',
  name: 'Old Mac',
  followable: false,
  followNote: 'Cannot be followed: sharing is off, or it is an older version',
});
const peersView = (peers: PeerView[]): PeersView => ({
  enabled: true,
  name: '',
  self: 'Stage',
  defaultName: 'Stage',
  error: null,
  sharing: false,
  followingAnother: false,
  canShare: false,
  followers: [],
  peers,
});
const following = (status: FollowClientView['status'], reason: string | null = null) => ({
  status,
  master: { id: 'a', name: 'FOH Mac' },
  reason,
});

async function mount(
  options: {
    peers?: PeerView[];
    mode?: 'edit' | 'run';
    collapsed?: boolean;
    follow?: FollowClientView;
    startFollowing?: PreferencesBridge['startFollowing'];
  } = {},
) {
  const core = createCore({
    clock: createFakeClock(),
    script: { name: 'Mine', lines: ['one', 'two', 'three'] },
  });
  core.dispatch({ type: 'setMode', mode: options.mode ?? 'run' });
  if (options.collapsed) core.dispatch({ type: 'setRightColumnCollapsed', collapsed: true });
  const fake = createFakeBridge(core, {
    getPeersView: async () => peersView(options.peers ?? []),
    ...(options.startFollowing && { startFollowing: options.startFollowing }),
  });
  root = createRoot(host);
  await act(async () => root.render(<App bridge={fake.bridge} />));
  if (options.follow) fake.follow.push(options.follow);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return { core, ...fake };
}

const panel = () => host.querySelector('[data-testid="follow-panel"]') as HTMLElement | null;
const followButton = (name: string) =>
  host.querySelector<HTMLElement>(`[aria-label="Follow ${name}"]`);
const tokenField = (name: string) =>
  host.querySelector<HTMLInputElement>(`[aria-label="Access token for ${name}"]`);
const withToken = () => host.querySelector<HTMLElement>('[aria-label="Follow with this token"]')!;
const button = (name: string) =>
  Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.trim() === name) as
    HTMLElement | undefined;
const panelButton = (name: string) =>
  Array.from(panel()?.querySelectorAll('button') ?? []).find(
    (b) => b.textContent?.trim() === name,
  ) as HTMLElement | undefined;
const rows = () => Array.from(host.querySelectorAll('[data-master]'), (r) => r.textContent ?? '');
async function setValue(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const answers = (...list: Awaited<ReturnType<PreferencesBridge['startFollowing']>>[]) => {
  let n = 0;
  return async () => list[Math.min(n++, list.length - 1)];
};

describe('the Masters panel: when it shows', () => {
  it('is not there when nothing can be followed and it is not following', async () => {
    await mount();
    expect(panel()).toBeNull();
  });

  it('is not there when the only Peers found cannot be followed', async () => {
    await mount({ peers: [OLD] });
    expect(panel()).toBeNull();
  });

  it('lists each Master that can be followed, and leaves out the ones that cannot', async () => {
    await mount({ peers: [FOH, OLD, LOBBY] });
    expect(panel()).not.toBeNull();
    expect(rows()).toHaveLength(2);
    expect(rows()[0]).toContain('FOH Mac');
    expect(rows()[1]).toContain('Lobby Mac');
    expect(panel()!.textContent).not.toContain('Old Mac');
  });

  it('shows the address and version of each', async () => {
    await mount({ peers: [FOH] });
    expect(rows()[0]).toContain('192.168.1.20');
    expect(rows()[0]).toContain('0.5.0');
  });

  it('sits in the right column, under the Text box', async () => {
    await mount({ peers: [FOH] });
    const text = host.querySelector('[data-testid="text-panel"]')!.closest('section')!;
    expect(text.parentElement).toBe(panel()!.parentElement);
    expect(text.compareDocumentPosition(panel()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('is not on the Edit mode page', async () => {
    await mount({ peers: [FOH], mode: 'edit' });
    expect(panel()).toBeNull();
  });

  it('goes with the right column when that is collapsed', async () => {
    await mount({ peers: [FOH], collapsed: true });
    expect(panel()).toBeNull();
  });

  it('stays while following, even when no Master is listed, so there is a way to stop', async () => {
    await mount({ follow: following('following') });
    expect(panel()).not.toBeNull();
    expect(panel()!.textContent).toContain('Following FOH Mac');
    expect(panelButton('Stop following')).toBeDefined();
  });
});

describe('the Masters panel: following', () => {
  it('follows with no token the first time, leaving main to use the one it has saved', async () => {
    const { follow } = await mount({ peers: [FOH] });
    await act(async () => followButton('FOH Mac')!.click());
    expect(follow.starts).toEqual([{ id: 'a' }]);
    expect(panel()!.textContent).toContain('Following FOH Mac');
    expect(host.querySelector('[aria-label^="Access token for"]')).toBeNull();
  });

  it('says the one it follows is the one followed, instead of offering Follow on it', async () => {
    await mount({ peers: [FOH, LOBBY], follow: following('following') });
    expect(rows()[0]).toContain('You are following this one');
    expect(followButton('FOH Mac')).toBeNull();
    expect(followButton('Lobby Mac')).not.toBeNull();
  });

  it('switches to another Master when asked', async () => {
    const { follow } = await mount({ peers: [FOH, LOBBY], follow: following('following') });
    await act(async () => followButton('Lobby Mac')!.click());
    expect(follow.starts).toEqual([{ id: 'c' }]);
  });

  it('stops following from the panel', async () => {
    const { follow } = await mount({ peers: [FOH], follow: following('following') });
    await act(async () => panelButton('Stop following')!.click());
    expect(follow.stops).toBe(1);
  });

  it.each([
    ['connecting', null, 'Connecting to FOH Mac'],
    ['lost', 'No word from FOH Mac', 'Lost FOH Mac'],
    ['lost', 'Looking for FOH Mac', 'Looking for FOH Mac'],
  ] as const)('says how it is going when %s', async (status, reason, text) => {
    await mount({ peers: [FOH], follow: following(status, reason) });
    expect(panel()!.textContent).toContain(text);
    expect(panelButton('Stop following')).toBeDefined();
  });

  it('says why it was refused, offers Dismiss, and still offers Follow so a new token can be tried', async () => {
    const { follow } = await mount({
      peers: [FOH],
      follow: following('refused', 'The access token was not accepted'),
    });
    expect(panel()!.textContent).toContain('The access token was not accepted');
    expect(panelButton('Stop following')).toBeUndefined();
    expect(followButton('FOH Mac')).not.toBeNull();
    await act(async () => panelButton('Dismiss')!.click());
    expect(follow.stops).toBe(1);
  });
});

describe('the Masters panel: the access token', () => {
  it('asks for the Master’s token when it needs one, and follows with it', async () => {
    const starts: Array<{ id: string; token?: string }> = [];
    const next = answers(
      { ok: false, needsToken: true, message: 'It needs the access token' },
      { ok: true },
    );
    await mount({
      peers: [FOH],
      startFollowing: async (request) => {
        starts.push(request);
        return next();
      },
    });
    await act(async () => followButton('FOH Mac')!.click());
    expect(tokenField('FOH Mac')!.type).toBe('password');
    expect(panel()!.textContent).toContain('It needs the access token');
    await setValue(tokenField('FOH Mac')!, 'abc');
    await act(async () => withToken().click());
    expect(starts).toEqual([{ id: 'a' }, { id: 'a', token: 'abc' }]);
    expect(tokenField('FOH Mac')).toBeNull();
  });

  it('focuses the token field and scrolls the whole prompt into view, so it is never hidden below the column', async () => {
    const scrolled: Element[] = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    try {
      const next = answers({ ok: false, needsToken: true, message: 'It needs the access token' });
      await mount({ peers: [FOH], startFollowing: async () => next() });
      await act(async () => followButton('FOH Mac')!.click());
      expect(document.activeElement).toBe(tokenField('FOH Mac'));
      expect(scrolled.some((el) => el.classList.contains('follow-ask'))).toBe(true);
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it('asks again, with the Master’s reason, when the token is not accepted', async () => {
    const next = answers(
      { ok: false, needsToken: true, message: 'It needs the access token' },
      { ok: false, needsToken: true, message: 'The access token was not accepted' },
    );
    await mount({ peers: [FOH], startFollowing: async () => next() });
    await act(async () => followButton('FOH Mac')!.click());
    await setValue(tokenField('FOH Mac')!, 'nope');
    await act(async () => withToken().click());
    expect(tokenField('FOH Mac')!.value).toBe('');
    expect(panel()!.textContent).toContain('The access token was not accepted');
  });

  it('can give up on the token', async () => {
    const next = answers({ ok: false, needsToken: true, message: 'It needs the access token' });
    await mount({ peers: [FOH], startFollowing: async () => next() });
    await act(async () => followButton('FOH Mac')!.click());
    await act(async () => panelButton('Cancel')!.click());
    expect(tokenField('FOH Mac')).toBeNull();
  });

  it('says plainly why it could not follow when no token would help', async () => {
    const next = answers({ ok: false, message: 'That NeoPrompter is not on the network any more' });
    await mount({ peers: [FOH], startFollowing: async () => next() });
    await act(async () => followButton('FOH Mac')!.click());
    expect(tokenField('FOH Mac')).toBeNull();
    expect(panel()!.querySelector('[role="alert"]')!.textContent).toContain(
      'not on the network any more',
    );
  });
});
