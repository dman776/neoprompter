// @vitest-environment jsdom
// Renderer seam: the Operator view of a Slave: the pill, the Edit mode question, and what goes
// inactive while it follows another NeoPrompter.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCore, createFakeClock } from '../core';
import type { FollowClientView } from '../follow';
import { App } from './App';
import { createFakeBridge } from './fakeBridge';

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

const MASTER = { id: 'm1', name: 'FOH Mac' };
const view = (
  status: FollowClientView['status'],
  reason: string | null = null,
): FollowClientView => ({
  status,
  master: MASTER,
  reason,
});

/** A Slave. `following` is whether its core shows a Master's Script (false: waiting for one). */
async function mount(
  options: { follow?: FollowClientView; following?: boolean; mode?: 'edit' | 'run' } = {},
) {
  const core = createCore({
    clock: createFakeClock(),
    script: { name: 'Mine', lines: Array.from({ length: 100 }, (_, i) => `line ${i}`) },
  });
  core.dispatch({ type: 'setViewport', lines: 10 });
  if (options.mode === 'run' || options.following) core.dispatch({ type: 'setMode', mode: 'run' });
  const fake = createFakeBridge(core);
  root = createRoot(host);
  await act(async () => root.render(<App bridge={fake.bridge} />));
  if (options.following) {
    await act(async () =>
      core.dispatch({
        type: 'startFollowing',
        name: 'FOH Mac',
        script: { name: 'Sermon', lines: ['one', 'two', 'three'] },
      }),
    );
  }
  if (options.follow) fake.follow.push(options.follow);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return { core, ...fake };
}

const pill = () => host.querySelector('[data-testid="follow-pill"]') as HTMLElement | null;
const button = (name: string) =>
  Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.trim() === name) as
    HTMLElement | undefined;
const dialog = () => host.querySelector('[role="dialog"]') as HTMLElement | null;
const key = (code: string) =>
  act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { code, bubbles: true })));

describe('the follow pill', () => {
  it('is not there when this NeoPrompter does not follow', async () => {
    await mount();
    expect(pill()).toBeNull();
  });

  it('says whom it follows, and stops following on request', async () => {
    const { follow } = await mount({ follow: view('following'), following: true });
    expect(pill()!.textContent).toContain('Following FOH Mac');
    await act(async () => button('Stop following')!.click());
    expect(follow.stops).toBe(1);
    expect(pill()).toBeNull();
  });

  it('says it is connecting', async () => {
    await mount({ follow: view('connecting') });
    expect(pill()!.textContent).toContain('Following FOH Mac…');
  });

  it('says when the Master is editing', async () => {
    const { core } = await mount({ follow: view('following'), following: true });
    await act(async () =>
      core.dispatch({
        type: 'followState',
        state: {
          mode: 'edit',
          playing: false,
          direction: 'forward',
          speedLevel: 3,
          anchor: { line: 0, fraction: 0 },
          rate: 0,
        },
      }),
    );
    expect(pill()!.textContent).toContain('FOH Mac is editing');
  });

  it('says the Master is lost, and that it is looking', async () => {
    await mount({ follow: view('lost', 'No word from FOH Mac'), following: true });
    expect(pill()!.textContent).toContain('Lost FOH Mac');
    expect(pill()!.textContent).toContain('looking for it');
    expect(pill()!.dataset.status).toBe('lost');
    expect(button('Stop following')).toBeDefined();
  });

  it('says it is looking for the Master it followed before it restarted', async () => {
    await mount({ follow: view('lost', 'Looking for FOH Mac') });
    expect(pill()!.textContent).toContain('Looking for FOH Mac');
    expect(pill()!.textContent).not.toContain('Lost');
  });

  it('says why it was refused, and can be dismissed', async () => {
    const { follow } = await mount({
      follow: view('refused', 'The access token was not accepted'),
    });
    expect(pill()!.textContent).toContain(
      "Can't follow FOH Mac: The access token was not accepted",
    );
    await act(async () => button('Dismiss')!.click());
    expect(follow.stops).toBe(1);
  });

  it('shows in both modes', async () => {
    await mount({ follow: view('lost', 'Looking for FOH Mac'), mode: 'edit' });
    expect(pill()).not.toBeNull();
  });
});

describe('leaving Run mode while following', () => {
  it('asks first, and does not change the mode yet', async () => {
    const { core } = await mount({ follow: view('following'), following: true });
    await act(async () => button('Edit')!.click());
    expect(dialog()!.textContent).toContain('Stop following FOH Mac and go to Edit mode?');
    expect(core.getState().mode).toBe('run');
    expect(core.getState().following).not.toBeNull();
  });

  it('stays in Run mode, still following, when the Operator says so', async () => {
    const { core, follow } = await mount({ follow: view('following'), following: true });
    await act(async () => button('Edit')!.click());
    await act(async () => button('Stay in Run mode')!.click());
    expect(dialog()).toBeNull();
    expect(follow.stops).toBe(0);
    expect(core.getState().mode).toBe('run');
    expect(core.getState().following).not.toBeNull();
  });

  it('stops following, then goes to Edit mode, when the Operator agrees', async () => {
    const { core, follow, dispatched } = await mount({
      follow: view('following'),
      following: true,
    });
    await act(async () => button('Edit')!.click());
    await act(async () => dialog()!.querySelectorAll('button')[0].click());
    expect(follow.stops).toBe(1);
    expect(dialog()).toBeNull();
    expect(core.getState()).toMatchObject({ mode: 'edit', following: null });
    expect(core.getState().script.name).toBe('Mine');
    expect(dispatched).toContainEqual({ type: 'setMode', mode: 'edit' });
  });

  it('asks from the menu as well', async () => {
    const { menu } = await mount({ follow: view('following'), following: true });
    await menu('mode-edit');
    expect(dialog()).not.toBeNull();
  });

  it('asks while the Master is lost, which is still following', async () => {
    await mount({ follow: view('lost', 'No word from FOH Mac'), following: true });
    await act(async () => button('Edit')!.click());
    expect(dialog()).not.toBeNull();
  });

  it('closes on Escape', async () => {
    await mount({ follow: view('following'), following: true });
    await act(async () => button('Edit')!.click());
    await act(async () => {
      dialog()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(dialog()).toBeNull();
  });

  it('does not ask when it is not following, or when it was refused', async () => {
    const a = await mount({ mode: 'run' });
    await act(async () => button('Edit')!.click());
    expect(dialog()).toBeNull();
    expect(a.core.getState().mode).toBe('edit');
    act(() => root.unmount());
    host.replaceChildren();
    const b = await mount({ mode: 'run', follow: view('refused', 'x') });
    await act(async () => button('Edit')!.click());
    expect(dialog()).toBeNull();
    expect(b.core.getState().mode).toBe('edit');
  });
});

describe('what goes inactive while following', () => {
  const held = () => Array.from(host.querySelectorAll('[inert]'));

  it('has nothing inactive when it is not following', async () => {
    await mount({ mode: 'run' });
    expect(held()).toEqual([]);
  });

  it('makes the transport, the speed meter and the Script lock inactive', async () => {
    await mount({ follow: view('following'), following: true });
    expect(host.querySelector('[data-testid="transport"] .run-keys')!.hasAttribute('inert')).toBe(
      true,
    );
    expect(host.querySelector('[data-slot="speed-meter"]')!.hasAttribute('inert')).toBe(true);
    expect(host.querySelector('[data-slot="script-lock"]')!.hasAttribute('inert')).toBe(true);
  });

  it('leaves the text size and the Reading line alone', async () => {
    const { dispatched } = await mount({ follow: view('following'), following: true });
    const larger = host.querySelector('[aria-label="Larger text"]') as HTMLElement;
    expect(larger.closest('[inert]')).toBeNull();
    await act(async () => larger.click());
    expect(dispatched.some((c) => c.type === 'nudgeFontSize' || c.type === 'setAppearance')).toBe(
      true,
    );
    const line = host.querySelector('[data-live="reading-line"]') as HTMLElement;
    expect(line.closest('[inert]')).toBeNull();
    await act(async () => {
      line.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    expect(dispatched.some((c) => c.type === 'setAppearance')).toBe(true);
  });

  it('has no scrollbar on the Live view', async () => {
    await mount({ follow: view('following'), following: true });
    expect(host.querySelector('.live-scrollbar')).toBeNull();
  });

  it('does not scroll or change the speed with the wheel over the Live view', async () => {
    const { dispatched } = await mount({ follow: view('following'), following: true });
    const live = host.querySelector('[data-testid="live-view"]') as HTMLElement;
    act(
      () =>
        void live.dispatchEvent(
          new WheelEvent('wheel', { deltaY: 300, bubbles: true, cancelable: true }),
        ),
    );
    expect(dispatched.filter((c) => c.type === 'scrollBy' || c.type === 'adjustSpeed')).toEqual([]);
  });

  it('sends nothing for the transport keys', async () => {
    const { dispatched } = await mount({ follow: view('following'), following: true });
    key('Space');
    key('ArrowRight');
    key('PageDown');
    expect(
      dispatched.filter((c) => ['play', 'pause', 'jumpForward', 'jumpBack'].includes(c.type)),
    ).toEqual([]);
  });

  it('still sends them when it is not following (so the test above means something)', async () => {
    const { dispatched } = await mount({ mode: 'run' });
    key('Space');
    expect(dispatched.some((c) => c.type === 'play')).toBe(true);
  });
});
