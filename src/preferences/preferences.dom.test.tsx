// @vitest-environment jsdom
// Renderer seam: the real Preferences window, driven by a real core, in a DOM. It checks what the
// Operator sees and the commands the window sends; real layout is covered by the Electron test.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCore, createFakeClock, createMemoryPresetStore } from '../core';
import { createFakeBridge } from '../operator/fakeBridge';
import type { PreferencesBridge } from '../operator/useCoreState';
import type { DiscoveryChange, PeersView } from '../discovery';
import type { ApiView } from '../api';
import type { QuickMessage } from '../api/producer';
import { createInputService, defaultButtonMapping, type ButtonMappingView } from '../input';
import type { OutputWindowView } from '../output-window';
import { Preferences } from './PreferencesWindow';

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

const baseView: OutputWindowView = {
  windowed: false,
  outputOn: false,
  blocked: null,
  chosenMonitorId: 'b',
  missingMonitorId: null,
  monitors: [
    { id: 'a', label: 'Built-in display', isOperatorDisplay: true },
    { id: 'b', label: 'Prompter monitor', isOperatorDisplay: false },
  ],
};

const baseApi: ApiView = {
  port: 4780,
  token: 'sekret',
  running: true,
  error: null,
  producerUrls: ['http://192.168.1.20:4780/'],
};
const basePeers: PeersView = {
  enabled: true,
  name: '',
  self: 'Booth-Mac',
  defaultName: 'Booth-Mac',
  error: null,
  sharing: false,
  followingAnother: false,
  canShare: false,
  followers: [],
  peers: [],
};
const ACTIONS = ['none', 'playPause', 'jumpBack', 'jumpForward', 'returnToPlayStart'];

async function mount(
  initialView: Partial<OutputWindowView> = {},
  options: {
    api?: Partial<ApiView>;
    applyError?: string;
    watched?: { path: string; missing?: boolean; lastResult?: string };
    peers?: Partial<PeersView>;
    startFollowing?: PreferencesBridge['startFollowing'];
  } = {},
) {
  let api: ApiView = { ...baseApi, ...options.api };
  let mapping: ButtonMappingView = { mapping: { ...defaultButtonMapping }, actions: ACTIONS };
  const mappingListeners: Array<(v: ButtonMappingView) => void> = [];
  const apiSaved: Array<{ port: number; token: string }> = [];
  let quick: QuickMessage[] = [{ text: 'Slow down', color: 'amber' }, { text: 'Wrap up' }];
  const quickSaved: QuickMessage[][] = [];
  const discoverySaved: DiscoveryChange[] = [];
  let peersView: PeersView = { ...basePeers, ...options.peers };
  let view: OutputWindowView = { ...baseView, ...initialView };
  let watched: string | null = options.watched?.path ?? null;
  let watchedExtra = {
    missing: options.watched?.missing ?? false,
    lastResult: options.watched?.lastResult ?? (null as string | null),
  };
  const chosen: string[] = [];
  const windowedCalls: boolean[] = [];
  const core = createCore({ clock: createFakeClock(), presetStore: createMemoryPresetStore() });
  // The real Key binding rules behind the fake bridge, as the main process has them.
  const keys = createInputService(core, { load: () => null, save: () => {} });
  const { bridge, dispatched, follow } = createFakeBridge(core, {
    ...(options.startFollowing && { startFollowing: options.startFollowing }),
    getKeyBindings: async () => keys.getKeyView(),
    onKeyBindings: (l) => keys.subscribeKeys(l),
    addKey: async (action, key) => {
      const result = keys.addKey(action, key);
      return { result, view: keys.getKeyView() };
    },
    moveKey: async (action, key) => {
      const result = keys.moveKey(action, key);
      return { result, view: keys.getKeyView() };
    },
    removeKey: async (action, key) => {
      keys.removeKey(action, key);
      return keys.getKeyView();
    },
    resetKeys: async () => {
      keys.resetKeys();
      return keys.getKeyView();
    },
    getOutputView: async () => view,
    chooseOutputMonitor: async (id) => {
      chosen.push(id);
      view = { ...view, chosenMonitorId: id, blocked: null };
      return view;
    },
    setWindowedOutput: async (w) => {
      windowedCalls.push(w);
      view = { ...view, windowed: w };
      return view;
    },
    getApiView: async () => api,
    getPeersView: async () => peersView,
    setDiscoverySettings: async (change) => {
      discoverySaved.push(change);
      const next = { ...peersView, ...change };
      peersView = {
        ...next,
        self: next.name || next.defaultName,
        peers: next.enabled ? next.peers : [],
      };
      return peersView;
    },
    getButtonMapping: async () => mapping,
    setButton: async (button, action) => {
      mapping = { ...mapping, mapping: { ...mapping.mapping, [button]: action } };
      mappingListeners.forEach((l) => l(mapping));
      return mapping;
    },
    onButtonMapping: (l) => mappingListeners.push(l),
    setApiSettings: async (settings) => {
      apiSaved.push(settings);
      api = options.applyError
        ? { ...api, running: false, error: options.applyError }
        : { ...api, ...settings, running: true, error: null };
      return api;
    },
    getVersion: async () => '1.2.3',
    getWatchedFolder: async () => ({ path: watched, ...watchedExtra }),
    chooseWatchedFolder: async () => {
      watched = '/Scripts/Drop';
      return { path: watched, ...watchedExtra };
    },
    clearWatchedFolder: async () => {
      watched = null;
      return { path: null, ...watchedExtra };
    },
    getQuickMessages: async () => quick,
    setQuickMessages: async (messages) => {
      quickSaved.push(messages);
      quick = messages.filter((m) => m.text.trim() !== '');
      return quick;
    },
  });
  root = createRoot(host);
  await act(async () => root.render(<Preferences bridge={bridge} />));
  return {
    core,
    dispatched,
    chosen,
    windowedCalls,
    apiSaved,
    quickSaved,
    discoverySaved,
    follow,
    getMapping: () => mapping,
    keys,
  };
}

const nav = (name: string) =>
  Array.from(host.querySelectorAll('nav button')).find((b) => b.textContent?.trim() === name)!;
const tab = (name: string) =>
  Array.from(host.querySelectorAll('[role="tab"]')).find(
    (t) => t.textContent?.trim() === name,
  )! as HTMLElement;
const openTab = (name: string) => act(async () => tab(name).click());
const tabNames = () =>
  Array.from(host.querySelectorAll('[role="tab"]'), (t) => t.textContent?.trim());
const field = (label: string) =>
  host.querySelector<HTMLInputElement & HTMLSelectElement>(`[aria-label="${label}"]`)!;
const button = (name: string) =>
  Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.trim() === name)!;

/** React tracks the value itself, so set it through the native setter and fire the event. */
async function setValue(el: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement : HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(proto.prototype, 'value')!.set!;
  await act(async () => {
    setter.call(el, value);
    el.dispatchEvent(
      new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }),
    );
  });
}

describe('Preferences categories', () => {
  it('lists the six categories and opens on General', async () => {
    await mount();
    const names = Array.from(host.querySelectorAll('nav button'), (b) => b.textContent?.trim());
    expect(names).toEqual([
      'General',
      'Appearance',
      'Output',
      'Controls',
      'Notifications',
      'Network',
    ]);
    expect(host.querySelector('main h2')!.textContent).toBe('General');
  });
});

describe('Appearance', () => {
  async function openAppearance(tabName = 'Text') {
    const m = await mount();
    await act(async () => (nav('Appearance') as HTMLElement).click());
    await openTab(tabName);
    return m;
  }

  it('shows the current Appearance', async () => {
    await openAppearance();
    expect(field('Font size').value).toBe('48');
    expect(field('Text width').value).toBe('80');
    await openTab('Colors');
    expect(field('Text color').value).toBe('#ffffff');
    expect(field('Background').value).toBe('#000000');
    await openTab('Reading line');
    expect(field('Reading line').getAttribute('aria-checked')).toBe('true');
  });

  it('applies a slider change at once, with no Save button', async () => {
    const { core } = await openAppearance();
    await setValue(field('Font size'), '72');
    expect(core.getState().appearance.fontSize).toBe(72);
    await setValue(field('Line spacing'), '1.8');
    expect(core.getState().appearance.lineSpacing).toBe(1.8);
    await setValue(field('Margin'), '20');
    expect(core.getState().appearance.margin).toBe(20);
    expect(button('Save')).toBeUndefined();
  });

  it('moves Text width with Margin: Margin 0% widens the text to the edges', async () => {
    const { core } = await openAppearance();
    await setValue(field('Margin'), '0');
    expect(core.getState().appearance.margin).toBe(0);
    expect(core.getState().appearance.textWidth).toBe(100);
    expect(field('Text width').value).toBe('100');
    await setValue(field('Text width'), '60');
    expect(core.getState().appearance.margin).toBe(20);
    expect(field('Margin').value).toBe('20');
  });

  it('applies colors at once', async () => {
    const { core } = await openAppearance('Colors');
    await setValue(field('Background'), '#102030');
    expect(core.getState().appearance.backgroundColor).toBe('#102030');
    await setValue(field('Text color'), '#ffcc00');
    expect(core.getState().appearance.textColor).toBe('#ffcc00');
  });

  it('chooses the Reading line and Progress bar colors, red to begin with, and the sample shows them', async () => {
    const { core } = await openAppearance('Colors');
    expect(field('Reading line color').value).toBe('#ff0000');
    expect(field('Progress bar color').value).toBe('#ff0000');
    await setValue(field('Reading line color'), '#00cc66');
    await setValue(field('Progress bar color'), '#3366ff');
    expect(core.getState().appearance.readingLineColor).toBe('#00cc66');
    expect(core.getState().appearance.progressColor).toBe('#3366ff');
    const triangle = host.querySelector<HTMLElement>('[data-testid="sample-reading-line"]')!;
    expect(triangle.style.borderLeftColor).toBe('rgb(0, 204, 102)');
    const bar = host.querySelector<HTMLElement>('[data-testid="sample-progress"]')!;
    expect(bar.style.backgroundColor).toBe('rgb(51, 102, 255)');
  });

  it('draws the sample triangle as a miniature of the Output: the same size at any text size', async () => {
    const { core } = await openAppearance();
    const triangle = () => host.querySelector<HTMLElement>('[data-testid="sample-reading-line"]')!;
    const size = () => [
      triangle().style.borderLeftWidth,
      triangle().style.borderTopWidth,
      triangle().style.borderBottomWidth,
    ];
    // The Output's triangle is 56px wide and 64px tall on the stage; the sample is 0.4 of it.
    expect(size()).toEqual(['22.4px', '12.8px', '12.8px']);
    await act(async () => core.dispatch({ type: 'setAppearance', changes: { fontSize: 120 } }));
    expect(size()).toEqual(['22.4px', '12.8px', '12.8px']);
    await act(async () => core.dispatch({ type: 'setAppearance', changes: { fontSize: 24 } }));
    expect(size()).toEqual(['22.4px', '12.8px', '12.8px']);
    // The text, by contrast, follows the font size.
    const sample = host.querySelector<HTMLElement>('[data-testid="sample"]')!;
    expect(sample.style.fontSize).toBe('9.6px');
  });

  it('keeps the title, the sample and the tab strip fixed above the tab panel', async () => {
    await openAppearance();
    const head = host.querySelector('.pf-head')!;
    const panel = host.querySelector('[role="tabpanel"]')!;
    expect(head.querySelector('h2')!.textContent).toBe('Appearance');
    expect(head.querySelector('[data-testid="sample"]')).not.toBeNull();
    expect(head.querySelector('[role="tablist"]')).not.toBeNull();
    expect(panel.contains(head)).toBe(false);
    expect(panel.querySelector('[data-testid="sample"]')).toBeNull();
    expect(panel.querySelector('[aria-label="Font size"]')).not.toBeNull();
  });

  it('has the four tabs, each with its own settings', async () => {
    await openAppearance();
    expect(tabNames()).toEqual(['Text', 'Colors', 'Reading line', 'Presets']);
    const has = (names: string[]) =>
      names.every((n) =>
        host.querySelector('[role="tabpanel"]')!.querySelector(`[aria-label="${n}"]`),
      );
    expect(has(['Font size', 'Line spacing', 'Text width', 'Margin'])).toBe(true);
    await openTab('Colors');
    expect(has(['Text color', 'Background', 'Reading line color', 'Progress bar color'])).toBe(
      true,
    );
    await openTab('Reading line');
    expect(has(['Reading line', 'Reading line position', 'Mirror'])).toBe(true);
    await openTab('Presets');
    expect(has(['Preset', 'Preset name'])).toBe(true);
    expect(button('Save Preset')).toBeDefined();
    expect(button('Delete Preset')).toBeDefined();
  });

  it('shows the sample above every tab, and it follows a change made on any of them', async () => {
    await openAppearance();
    for (const name of ['Text', 'Colors', 'Reading line', 'Presets']) {
      await openTab(name);
      expect(host.querySelector('.pf-head [data-testid="sample"]'), name).not.toBeNull();
    }
    await openTab('Reading line');
    await act(async () => field('Mirror').click());
    await openTab('Presets');
    expect(host.querySelector<HTMLElement>('[data-testid="sample"]')!.style.transform).toContain(
      'scaleX(-1)',
    );
  });

  it('switches tabs with the mouse and the arrow keys, Home and End', async () => {
    await openAppearance();
    const press = async (key: string) =>
      act(async () => {
        host
          .querySelector('[role="tab"][aria-selected="true"]')!
          .dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
      });
    const selected = () => host.querySelector('[role="tab"][aria-selected="true"]')!.textContent;
    expect(selected()).toBe('Text');
    await press('ArrowRight');
    expect(selected()).toBe('Colors');
    expect(document.activeElement).toBe(tab('Colors'));
    await press('ArrowLeft');
    await press('ArrowLeft');
    expect(selected()).toBe('Presets');
    await press('Home');
    expect(selected()).toBe('Text');
    await press('End');
    expect(selected()).toBe('Presets');
    await openTab('Colors');
    expect(selected()).toBe('Colors');
    expect(host.querySelector('[role="tabpanel"]')!.getAttribute('aria-labelledby')).toBe(
      tab('Colors').id,
    );
  });

  it('remembers the chosen category and tab while the window is open', async () => {
    await openAppearance('Colors');
    await act(async () => (nav('General') as HTMLElement).click());
    expect(host.querySelector('[role="tablist"]')).toBeNull();
    await act(async () => (nav('Appearance') as HTMLElement).click());
    expect(tab('Colors').getAttribute('aria-selected')).toBe('true');
  });

  it('gives every category a title and a panel; only the Quick messages list scrolls', async () => {
    await mount();
    for (const name of ['General', 'Output', 'Controls', 'Notifications', 'Network']) {
      await act(async () => (nav(name) as HTMLElement).click());
      expect(host.querySelector('.pf-head h2')!.textContent).toBe(name);
      expect(host.querySelector('.pf-panel')).not.toBeNull();
    }
    expect(host.querySelectorAll('[data-scrolls]')).toHaveLength(0);
    await openTab('Quick messages');
    const scrolling = host.querySelectorAll('[data-scrolls]');
    expect(scrolling).toHaveLength(1);
    expect(scrolling[0]!.querySelector('[aria-label="Quick message 1"]')).not.toBeNull();
  });

  it('sets the Reading line position with a slider, and the sample shows it', async () => {
    const m = await openAppearance('Reading line');
    expect(field('Reading line position').value).toBe('25');
    await setValue(field('Reading line position'), '60');
    expect(m.core.getState().appearance.readingLineY).toBeCloseTo(0.6, 5);
    const triangle = host.querySelector<HTMLElement>('[data-testid="sample-reading-line"]')!;
    expect(triangle.style.top).toBe('60%');
  });

  it('switches the Reading line and the mirror through the core', async () => {
    const { core, dispatched } = await openAppearance('Reading line');
    await act(async () => field('Reading line').click());
    expect(core.getState().appearance.readingLine).toBe(false);
    await act(async () => field('Mirror').click());
    expect(dispatched.at(-1)).toEqual({ type: 'toggleMirror' });
    expect(core.getState().appearance.mirror).toBe(true);
  });

  it('follows a change that came from somewhere else', async () => {
    const { core } = await openAppearance();
    await act(async () => core.dispatch({ type: 'setAppearance', changes: { fontSize: 100 } }));
    expect(field('Font size').value).toBe('100');
  });

  it('shows a sample that matches the Appearance', async () => {
    const { core } = await openAppearance();
    await act(async () =>
      core.dispatch({
        type: 'setAppearance',
        changes: { backgroundColor: '#112233', textColor: '#ffee00', mirror: true },
      }),
    );
    const sample = host.querySelector<HTMLElement>('[data-testid="sample"]')!;
    expect(sample.style.backgroundColor).toBe('rgb(17, 34, 51)');
    expect(sample.style.color).toBe('rgb(255, 238, 0)');
    expect(sample.style.transform).toContain('scaleX(-1)');
  });
});

describe('Presets', () => {
  async function openAppearance() {
    const m = await mount();
    await act(async () => (nav('Appearance') as HTMLElement).click());
    return m;
  }
  const setFontSize = async (value: string) => {
    await openTab('Text');
    await setValue(field('Font size'), value);
    await openTab('Presets');
  };

  it('saves the current Appearance under a name and selects it', async () => {
    const { core } = await openAppearance();
    await setFontSize('90');
    await setValue(field('Preset name'), 'Large text');
    await act(async () => button('Save Preset').click());
    expect(core.getState().presets).toEqual(['Large text']);
    expect(core.getState().activePreset).toBe('Large text');
    expect(field('Preset name').value).toBe('');
  });

  it('loads a Preset chosen from the list', async () => {
    const { core } = await openAppearance();
    await setFontSize('90');
    await act(async () => core.dispatch({ type: 'savePreset', name: 'Big' }));
    await setFontSize('30');
    await setValue(field('Preset'), 'Big');
    expect(core.getState().appearance.fontSize).toBe(90);
    expect(core.getState().activePreset).toBe('Big');
  });

  it('deletes the selected Preset', async () => {
    const { core } = await openAppearance();
    await openTab('Presets');
    await act(async () => core.dispatch({ type: 'savePreset', name: 'Big' }));
    await act(async () => button('Delete Preset').click());
    expect(core.getState().presets).toEqual([]);
  });

  it('cannot delete when no Preset is selected', async () => {
    await openAppearance();
    await openTab('Presets');
    expect((button('Delete Preset') as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('General', () => {
  it('switches the theme and applies it to this window', async () => {
    const { core, dispatched } = await mount();
    await setValue(field('Theme'), 'light');
    expect(dispatched).toContainEqual({ type: 'setTheme', theme: 'light' });
    expect(core.getState().theme).toBe('light');
    expect(document.documentElement.dataset.theme).toBe('light');
  });

  it('chooses the mode the app opens in', async () => {
    const { core } = await mount();
    expect(field('Open in').value).toBe('last');
    await setValue(field('Open in'), 'run');
    expect(core.getState().openInMode).toBe('run');
  });

  it('shows the app version on the General page', async () => {
    await mount();
    expect(host.querySelector('[data-testid="app-version"]')?.textContent).toBe(
      'NeoPrompter version 1.2.3',
    );
  });

  it('shows the Watched folder as Off, then chooses one and clears it', async () => {
    await mount();
    expect(field('Watched folder').textContent).toBe('Off');
    expect(button('Clear')).toBeUndefined();
    await act(async () => button('Choose…').click());
    expect(field('Watched folder').textContent).toBe('/Scripts/Drop');
    await act(async () => button('Clear').click());
    expect(field('Watched folder').textContent).toBe('Off');
  });

  it('shows what the last automatic Import said under the folder', async () => {
    await mount(
      {},
      {
        watched: {
          path: '/Scripts/Drop',
          lastResult: 'Imported "Sunday" from the Watched folder.',
        },
      },
    );
    expect(host.querySelector('[data-testid="watched-folder-result"]')!.textContent).toBe(
      'Imported "Sunday" from the Watched folder.',
    );
  });

  it('says in plain words when the folder is gone', async () => {
    await mount({}, { watched: { path: '/Scripts/Drop', missing: true } });
    expect(host.textContent).toContain('This folder is not there any more');
  });

  it('shows no status line before anything has happened', async () => {
    await mount({}, { watched: { path: '/Scripts/Drop' } });
    expect(host.querySelector('[data-testid="watched-folder-result"]')).toBeNull();
    expect(host.textContent).not.toContain('not there any more');
  });
});

describe('Output', () => {
  async function openOutput(view: Partial<OutputWindowView> = {}) {
    const m = await mount(view);
    await act(async () => (nav('Output') as HTMLElement).click());
    return m;
  }

  it('lists the connected displays and shows the chosen one', async () => {
    await openOutput();
    const options = Array.from(field('Monitor').querySelectorAll('option'), (o) =>
      o.textContent?.trim(),
    );
    expect(options).toContain('Built-in display (this screen)');
    expect(options).toContain('Prompter monitor');
    expect(field('Monitor').value).toBe('b');
  });

  it('chooses another monitor', async () => {
    const { chosen } = await openOutput();
    await setValue(field('Monitor'), 'a');
    expect(chosen).toEqual(['a']);
  });

  it('says when the remembered monitor is not connected', async () => {
    await openOutput({ chosenMonitorId: 'gone', blocked: 'missing-monitor' });
    expect(host.querySelector('main')!.textContent).toContain('not connected');
  });

  it('turns Windowed Output on', async () => {
    const { windowedCalls } = await openOutput();
    await act(async () => field('Windowed Output').click());
    expect(windowedCalls).toEqual([true]);
    expect(field('Windowed Output').getAttribute('aria-checked')).toBe('true');
  });
});

describe('Notifications', () => {
  async function openNotifications() {
    const m = await mount();
    await act(async () => (nav('Notifications') as HTMLElement).click());
    return m;
  }

  it('shows the time in seconds beside the slider', async () => {
    await openNotifications();
    expect(field('Notification time').value).toBe('8');
    expect(host.querySelector('.pf-value')!.textContent).toBe('8 s');
  });

  it('sets the time in milliseconds and shows the new seconds', async () => {
    const { core } = await openNotifications();
    await setValue(field('Notification time'), '15');
    expect(core.getState().notificationDurationMs).toBe(15000);
    expect(host.querySelector('.pf-value')!.textContent).toBe('15 s');
  });
});

/** Commit a text field the way a person does: type, then leave the field. */
async function typeAndLeave(el: HTMLInputElement, value: string) {
  await setValue(el, value);
  await act(async () => {
    el.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  });
}

describe('Controls', () => {
  async function openControls() {
    const m = await mount();
    await act(async () => (nav('Controls') as HTMLElement).click());
    return m;
  }

  it('has a Buttons tab and a Keyboard tab, and opens on Buttons', async () => {
    await openControls();
    expect(tabNames()).toEqual(['Buttons', 'Keyboard']);
    expect(tab('Buttons').getAttribute('aria-selected')).toBe('true');
    expect(host.querySelector('main')!.textContent).toContain('Virtual shuttle');
  });

  it('shows the action of each of the five buttons by name', async () => {
    await openControls();
    expect(field('Button 1').value).toBe('playPause');
    expect(field('Button 4').value).toBe('none');
    const first = Array.from(field('Button 1').querySelectorAll('option'), (o) =>
      o.textContent?.trim(),
    );
    expect(first).toEqual([
      'Unassigned',
      'Play / Pause',
      'Back a Screen',
      'Forward a Screen',
      'Play start',
    ]);
  });

  it('remaps a button, which the main process saves', async () => {
    const { getMapping } = await openControls();
    await setValue(field('Button 4'), 'returnToPlayStart');
    expect(getMapping().mapping[4]).toBe('returnToPlayStart');
    expect(field('Button 4').value).toBe('returnToPlayStart');
  });

  it('follows a mapping changed in another window', async () => {
    const { getMapping } = await openControls();
    await setValue(field('Button 2'), 'none'); // another window would call the same thing
    expect(field('Button 2').value).toBe('none');
    expect(getMapping().mapping[2]).toBe('none');
  });

  it('cannot assign the mirror: it is not among the choices', async () => {
    await openControls();
    const values = Array.from(field('Button 1').querySelectorAll('option'), (o) => o.value);
    expect(values.some((v) => /mirror/i.test(v))).toBe(false);
  });

  it('shows the ring and the jog wheel as fixed', async () => {
    await openControls();
    const text = host.querySelector('main')!.textContent!;
    expect(text).toContain('Ring and jog wheel');
    expect(host.querySelectorAll('main select')).toHaveLength(5);
  });
});

describe('Controls: Keyboard', () => {
  async function openKeyboard() {
    const m = await mount();
    await act(async () => (nav('Controls') as HTMLElement).click());
    await openTab('Keyboard');
    return m;
  }
  const chips = (action: string) =>
    Array.from(
      host.querySelectorAll(`[aria-label="Keys for ${action}"] .pf-chip`),
      (c) => c.firstChild!.textContent,
    );
  const click = (el: Element | null) => act(async () => (el as HTMLElement).click());

  it('lists every bindable action with its keys', async () => {
    await openKeyboard();
    const titles = Array.from(host.querySelectorAll('.pf-row b'), (b) => b.textContent);
    expect(titles).toEqual([
      'Play / Pause',
      'Play backward',
      'Back a Screen',
      'Forward a Screen',
      'Play start',
      'Speed up',
      'Speed down',
      'Dismiss Notification',
    ]);
    expect(chips('Play / Pause')).toEqual(['Space']);
    expect(chips('Play backward')).toEqual(['Shift + Space']);
    expect(chips('Back a Screen')).toEqual(['Left arrow', 'Page Up']);
    expect(chips('Speed up')).toEqual(['Up arrow']);
  });

  it('says plainly when an action has no keys', async () => {
    await openKeyboard();
    const row = host.querySelector('[aria-label="Keys for Play start"]')!;
    expect(row.textContent).toBe('No keys');
  });

  it('removing a key removes that one key, which the main process saves', async () => {
    const { keys } = await openKeyboard();
    await click(host.querySelector('button[aria-label="Remove Page Up from Back a Screen"]'));
    expect(chips('Back a Screen')).toEqual(['Left arrow']);
    expect(keys.getKeyView().table.jumpBack).toHaveLength(1);
    await click(host.querySelector('button[aria-label="Remove Left arrow from Back a Screen"]'));
    expect(host.querySelector('[aria-label="Keys for Back a Screen"]')!.textContent).toBe(
      'No keys',
    );
  });

  it('Reset to defaults brings the default keys back', async () => {
    await openKeyboard();
    await click(host.querySelector('button[aria-label="Remove Space from Play / Pause"]'));
    expect(chips('Play / Pause')).toEqual([]);
    const reset = Array.from(host.querySelectorAll('button')).find(
      (b) => b.textContent === 'Reset to defaults',
    );
    await click(reset!);
    expect(chips('Play / Pause')).toEqual(['Space']);
  });

  it('follows keys changed in another window', async () => {
    const { keys } = await openKeyboard();
    await act(
      async () =>
        void keys.addKey('returnToPlayStart', {
          code: 'F6',
          shift: false,
          ctrl: false,
          alt: false,
          meta: false,
        }),
    );
    expect(chips('Play start')).toEqual(['F6']);
  });

  const addKeyTo = (action: string) =>
    click(host.querySelector(`button[aria-label="Add key to ${action}"]`));
  const capture = (code: string, init: KeyboardEventInit = {}) =>
    act(async () => {
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', { code, bubbles: true, cancelable: true, ...init }),
      );
    });
  const status = () => host.querySelector('[role="status"].pf-capture')?.textContent;
  const button = (text: string) =>
    Array.from(host.querySelectorAll('button')).find((b) => b.textContent === text) ?? null;

  describe('capturing a key', () => {
    it('Add key waits for a key, saves it at once and leaves capture mode', async () => {
      const { keys } = await openKeyboard();
      await addKeyTo('Play start');
      expect(status()).toBe('Press a key…');
      await capture('F5');
      expect(chips('Play start')).toEqual(['F5']);
      expect(status()).toBeUndefined();
      expect(keys.getKeyView().table.returnToPlayStart).toHaveLength(1);
    });

    it('records the modifiers held, but a modifier alone is not a key', async () => {
      await openKeyboard();
      await addKeyTo('Play start');
      await capture('ShiftLeft', { shiftKey: true });
      await capture('MetaLeft', { metaKey: true });
      expect(status()).toBe('Press a key…');
      await capture('KeyJ', { ctrlKey: true, shiftKey: true });
      expect(chips('Play start')).toEqual(['Ctrl + Shift + J']);
    });

    it('Esc cancels and changes nothing', async () => {
      await openKeyboard();
      await addKeyTo('Play start');
      await capture('Escape');
      expect(status()).toBeUndefined();
      expect(chips('Play start')).toEqual([]);
    });

    it('clicking away cancels, and Add key on another action starts there', async () => {
      await openKeyboard();
      await addKeyTo('Play start');
      await act(async () => {
        host
          .querySelector('.pf-head h2')!
          .dispatchEvent(new Event('pointerdown', { bubbles: true }));
      });
      expect(status()).toBeUndefined();
      await addKeyTo('Play start');
      await act(async () => {
        host
          .querySelector('button[aria-label="Add key to Speed up"]')!
          .dispatchEvent(new Event('pointerdown', { bubbles: true }));
      });
      await addKeyTo('Speed up');
      await capture('F7');
      expect(chips('Speed up')).toEqual(['Up arrow', 'F7']);
      expect(chips('Play start')).toEqual([]);
    });

    it('a key the app keeps for itself shows why, and records nothing', async () => {
      await openKeyboard();
      await addKeyTo('Play start');
      await capture('Tab');
      expect(host.querySelector('main')!.textContent).toMatch(/Tab moves between controls/);
      expect(chips('Play start')).toEqual([]);
      expect(status()).toBeUndefined();
      await addKeyTo('Play start');
      await capture('KeyN', { metaKey: true });
      expect(host.querySelector('main')!.textContent).toMatch(/used by a menu item/);
      // The next try clears the message.
      await addKeyTo('Play start');
      expect(host.querySelector('main')!.textContent).not.toMatch(/menu item/);
    });

    it('a key on another action asks before moving it; Move transfers it', async () => {
      await openKeyboard();
      await addKeyTo('Speed up');
      await capture('Space');
      expect(host.querySelector('[role="alertdialog"]')!.textContent).toContain(
        'Space is Play / Pause. Move it here?',
      );
      expect(chips('Play / Pause')).toEqual(['Space']);
      await click(button('Move'));
      expect(chips('Speed up')).toEqual(['Up arrow', 'Space']);
      expect(chips('Play / Pause')).toEqual([]);
      expect(host.querySelector('[role="alertdialog"]')).toBeNull();
    });

    it('Cancel on the Move prompt changes nothing', async () => {
      await openKeyboard();
      await addKeyTo('Speed up');
      await capture('Space');
      await click(button('Cancel'));
      expect(host.querySelector('[role="alertdialog"]')).toBeNull();
      expect(chips('Speed up')).toEqual(['Up arrow']);
      expect(chips('Play / Pause')).toEqual(['Space']);
    });

    it('Esc closes the Move prompt too', async () => {
      await openKeyboard();
      await addKeyTo('Speed up');
      await capture('Space');
      await capture('Escape');
      expect(host.querySelector('[role="alertdialog"]')).toBeNull();
      expect(chips('Play / Pause')).toEqual(['Space']);
    });

    it('a key the action already has does nothing and ends capture', async () => {
      await openKeyboard();
      await addKeyTo('Play / Pause');
      await capture('Space');
      expect(chips('Play / Pause')).toEqual(['Space']);
      expect(status()).toBeUndefined();
    });

    it('the key pressed does not run its action or reach anything else', async () => {
      const { core } = await openKeyboard();
      await addKeyTo('Speed up');
      const seen: string[] = [];
      const spy = (e: Event) => void seen.push((e as KeyboardEvent).code);
      document.body.addEventListener('keydown', spy);
      await capture('Space');
      document.body.removeEventListener('keydown', spy);
      expect(core.getState().playing).toBe(false);
      expect(seen).toEqual([]);
    });
  });

  describe('the last key pressed', () => {
    const readout = () => host.querySelector('[aria-label="Last key pressed"]')!.textContent;

    it('asks for a key before one is pressed', async () => {
      await openKeyboard();
      expect(readout()).toBe('Press a key to see what it does.');
    });

    it('names a bound key and its action, without running the action', async () => {
      const { core } = await openKeyboard();
      await capture('Space');
      expect(readout()).toBe('Last key pressed: Space, Play / Pause.');
      expect(core.getState().playing).toBe(false);
      await capture('Space', { shiftKey: true });
      expect(readout()).toBe('Last key pressed: Shift + Space, Play backward.');
    });

    it('says when a key is not bound, using the friendly name of a numpad key', async () => {
      await openKeyboard();
      await capture('Numpad1');
      expect(readout()).toBe('Last key pressed: Numpad 1, not bound.');
    });

    it('says when Shift makes a bigger step of a Speed key', async () => {
      await openKeyboard();
      await capture('ArrowUp', { shiftKey: true });
      expect(readout()).toBe('Last key pressed: Shift + Up arrow, Speed up (bigger step).');
    });

    it('ignores a modifier on its own', async () => {
      await openKeyboard();
      await capture('Numpad1');
      await capture('ShiftLeft', { shiftKey: true });
      expect(readout()).toBe('Last key pressed: Numpad 1, not bound.');
    });

    it('follows a change to the bindings', async () => {
      await openKeyboard();
      await capture('Space');
      await click(host.querySelector('button[aria-label="Remove Space from Play / Pause"]'));
      expect(readout()).toBe('Last key pressed: Space, not bound.');
    });

    it('shows a key captured for a binding as well as saving it', async () => {
      await openKeyboard();
      await addKeyTo('Play start');
      await capture('F9');
      expect(chips('Play start')).toEqual(['F9']);
      expect(readout()).toBe('Last key pressed: F9, Play start.');
    });

    it('leaves the key alone: it is not stopped or prevented', async () => {
      await openKeyboard();
      const event = new KeyboardEvent('keydown', { code: 'Tab', bubbles: true, cancelable: true });
      await act(async () => void document.body.dispatchEvent(event));
      expect(event.defaultPrevented).toBe(false);
    });
  });

  it('leaves the Button mapping on its own tab', async () => {
    await openKeyboard();
    expect(host.querySelectorAll('main select')).toHaveLength(0);
    await openTab('Buttons');
    expect(host.querySelectorAll('main select')).toHaveLength(5);
  });
});

describe('Network', () => {
  async function openNetwork(...args: Parameters<typeof mount>) {
    const m = await mount(...args);
    await act(async () => (nav('Network') as HTMLElement).click());
    return m;
  }
  async function openQuickMessages() {
    const m = await openNetwork();
    await openTab('Quick messages');
    return m;
  }

  it('has a Connection tab and a Quick messages tab', async () => {
    await openNetwork();
    expect(tabNames()).toEqual(['Connection', 'Quick messages', 'Peers']);
    expect(tab('Connection').getAttribute('aria-selected')).toBe('true');
    expect(field('Quick message 1')).toBeNull();
    await openTab('Quick messages');
    expect(field('Port')).toBeNull();
  });

  describe('Peers', () => {
    const FOH = {
      id: 'a',
      name: 'FOH-Mac',
      address: '192.168.1.20',
      port: 4780,
      version: '0.4.3',
      auth: false,
      followable: true,
      followNote: 'Can be followed',
    };
    const STAGE = {
      id: 'b',
      name: 'Stage-PC',
      address: '192.168.1.31',
      port: 4780,
      version: '0.4.2',
      auth: true,
      followable: false,
      followNote: 'Cannot be followed: sharing is off, or it is an older version',
    };
    async function openPeers(
      peers: Partial<PeersView>,
      startFollowing?: PreferencesBridge['startFollowing'],
    ) {
      const m = await openNetwork({}, { peers, startFollowing });
      await openTab('Peers');
      return m;
    }
    const main = () => host.querySelector('main')!.textContent!;

    it('names this computer', async () => {
      await openPeers({ peers: [] });
      expect(main()).toContain('This computer: Booth-Mac');
    });

    it('says plainly when no other NeoPrompter was found', async () => {
      await openPeers({ peers: [] });
      expect(main()).toContain('No other NeoPrompters found on this network.');
    });

    it('lists each Peer with its address and version', async () => {
      await openPeers({ peers: [FOH, STAGE] });
      const rows = Array.from(host.querySelectorAll('[data-peer]'), (r) => r.textContent);
      expect(rows).toHaveLength(2);
      expect(rows[0]).toContain('FOH-Mac');
      expect(rows[0]).toContain('192.168.1.20');
      expect(rows[0]).toContain('0.4.3');
    });

    describe('sharing', () => {
      const share = () => field('Let other NeoPrompters follow this one');

      it('is off, and cannot be switched on, with the reason, while no token is set', async () => {
        await openPeers({ canShare: false });
        expect(share().checked).toBe(false);
        expect(share().disabled).toBe(true);
        expect(main()).toContain('Set an access token in Connection first');
      });

      it('can be switched on once a token is set', async () => {
        const { discoverySaved } = await openPeers({ canShare: true });
        expect(share().disabled).toBe(false);
        await act(async () => share().click());
        expect(discoverySaved).toEqual([{ sharing: true }]);
        expect(share().checked).toBe(true);
      });

      it('can be switched off again', async () => {
        const { discoverySaved } = await openPeers({ canShare: true, sharing: true });
        await act(async () => share().click());
        expect(discoverySaved).toEqual([{ sharing: false }]);
        expect(share().checked).toBe(false);
      });
    });

    describe('following a Peer', () => {
      const followButton = (name: string) =>
        host.querySelector<HTMLElement>(`[aria-label="Follow ${name}"]`);
      const tokenField = (name: string) =>
        host.querySelector<HTMLInputElement>(`[aria-label="Access token for ${name}"]`);
      const withToken = () =>
        host.querySelector<HTMLElement>('[aria-label="Follow with this token"]')!;
      const status = () => host.querySelector('[data-testid="following-status"]');
      const result = (...answers: Awaited<ReturnType<PreferencesBridge['startFollowing']>>[]) => {
        let n = 0;
        return async () => answers[Math.min(n++, answers.length - 1)];
      };

      it('offers Follow only on a Peer that can be followed', async () => {
        await openPeers({ peers: [FOH, STAGE] });
        expect(followButton('FOH-Mac')).not.toBeNull();
        expect(followButton('Stage-PC')).toBeNull();
      });

      it('follows with no token the first time, leaving main to use the one it has saved', async () => {
        const { follow } = await openPeers({ peers: [FOH] });
        await act(async () => followButton('FOH-Mac')!.click());
        expect(follow.starts).toEqual([{ id: 'a' }]);
        expect(status()!.textContent).toContain('Following FOH Mac');
        expect(host.querySelector('[aria-label^="Access token for"]')).toBeNull();
      });

      it('asks for the Master’s token when it needs one, and follows with it', async () => {
        const starts: Array<{ id: string; token?: string }> = [];
        const answers = result(
          { ok: false, needsToken: true, message: 'It needs the access token' },
          { ok: true },
        );
        await openPeers({ peers: [FOH] }, async (request) => {
          starts.push(request);
          return answers();
        });
        await act(async () => followButton('FOH-Mac')!.click());
        expect(tokenField('FOH-Mac')).not.toBeNull();
        expect(tokenField('FOH-Mac')!.type).toBe('password');
        expect(main()).toContain('It needs the access token');
        await setValue(tokenField('FOH-Mac')!, 'abc');
        await act(async () => withToken().click());
        expect(starts).toEqual([{ id: 'a' }, { id: 'a', token: 'abc' }]);
        expect(tokenField('FOH-Mac')).toBeNull();
      });

      it('asks again, with the Master’s reason, when the token is not accepted', async () => {
        const answers = result(
          { ok: false, needsToken: true, message: 'It needs the access token' },
          { ok: false, needsToken: true, message: 'The access token was not accepted' },
        );
        await openPeers({ peers: [FOH] }, async () => answers());
        await act(async () => followButton('FOH-Mac')!.click());
        await setValue(tokenField('FOH-Mac')!, 'nope');
        await act(async () => withToken().click());
        expect(tokenField('FOH-Mac')).not.toBeNull();
        expect(tokenField('FOH-Mac')!.value).toBe('');
        expect(main()).toContain('The access token was not accepted');
      });

      it('can give up on the token', async () => {
        const answers = result({
          ok: false,
          needsToken: true,
          message: 'It needs the access token',
        });
        await openPeers({ peers: [FOH] }, async () => answers());
        await act(async () => followButton('FOH-Mac')!.click());
        await act(async () => button('Cancel').click());
        expect(tokenField('FOH-Mac')).toBeNull();
      });

      it('says why plainly when it cannot follow and no token would help', async () => {
        const answers = result({
          ok: false,
          message: 'That NeoPrompter is not on the network any more',
        });
        await openPeers({ peers: [FOH] }, async () => answers());
        await act(async () => followButton('FOH-Mac')!.click());
        expect(tokenField('FOH-Mac')).toBeNull();
        expect(host.querySelector('[role="alert"]')!.textContent).toContain(
          'not on the network any more',
        );
      });

      it('says whom it follows, and stops on request', async () => {
        const { follow } = await openPeers({ peers: [FOH] });
        expect(status()).toBeNull();
        act(() =>
          follow.push({ status: 'following', master: { id: 'a', name: 'FOH-Mac' }, reason: null }),
        );
        expect(status()!.textContent).toContain('Following FOH-Mac');
        await act(async () => button('Stop following').click());
        expect(follow.stops).toBe(1);
        expect(status()).toBeNull();
      });

      it('offers Dismiss, not Stop following, for a Master that refused it', async () => {
        const { follow } = await openPeers({ peers: [FOH] });
        act(() =>
          follow.push({
            status: 'refused',
            master: { id: 'a', name: 'FOH-Mac' },
            reason: 'The access token was not accepted',
          }),
        );
        expect(button('Dismiss')).toBeDefined();
        expect(button('Stop following')).toBeUndefined();
        await act(async () => button('Dismiss').click());
        expect(follow.stops).toBe(1);
      });

      it('still offers Follow on a Peer that refused it, so a new token can be tried', async () => {
        const { follow } = await openPeers({ peers: [FOH] });
        act(() =>
          follow.push({ status: 'refused', master: { id: 'a', name: 'FOH-Mac' }, reason: 'x' }),
        );
        expect(followButton('FOH-Mac')).not.toBeNull();
      });

      it('says in the row that the Peer is the one followed, instead of offering Follow', async () => {
        const { follow } = await openPeers({
          peers: [FOH, { ...FOH, id: 'c', name: 'Lobby-Mac' }],
        });
        act(() =>
          follow.push({ status: 'following', master: { id: 'a', name: 'FOH-Mac' }, reason: null }),
        );
        const rows = Array.from(host.querySelectorAll('[data-peer]'), (r) => r.textContent);
        expect(rows[0]).toContain('You are following this one');
        expect(followButton('FOH-Mac')).toBeNull();
        expect(followButton('Lobby-Mac')).not.toBeNull();
      });

      it.each([
        ['connecting', null, 'Connecting to FOH-Mac'],
        ['lost', 'No word from FOH-Mac', 'Lost FOH-Mac'],
        ['lost', 'Looking for FOH-Mac', 'Looking for FOH-Mac'],
        ['refused', 'The access token was not accepted', 'The access token was not accepted'],
      ] as const)('says how it is going when %s', async (state, reason, text) => {
        const { follow } = await openPeers({ peers: [FOH] });
        act(() => follow.push({ status: state, master: { id: 'a', name: 'FOH-Mac' }, reason }));
        expect(status()!.textContent).toContain(text);
      });

      it('says sharing is off until it stops following', async () => {
        await openPeers({ canShare: false, followingAnother: true });
        expect(main()).toContain('Stop following first');
      });
    });

    describe('followers', () => {
      it('names the NeoPrompters following this one while sharing is on', async () => {
        await openPeers({ canShare: true, sharing: true, followers: ['Stage-PC', 'Lobby'] });
        expect(main()).toContain('Followed by: Stage-PC, Lobby');
      });

      it('says so plainly when nobody is following yet', async () => {
        await openPeers({ canShare: true, sharing: true, followers: [] });
        expect(main()).toContain('Nobody is following yet.');
      });

      it('says nothing about followers while sharing is off', async () => {
        await openPeers({ canShare: true, sharing: false, followers: [] });
        expect(main()).not.toContain('Followed by');
        expect(main()).not.toContain('Nobody is following');
      });
    });

    it('says in each row whether the Peer can be followed, and why not', async () => {
      await openPeers({ peers: [FOH, STAGE] });
      const rows = Array.from(host.querySelectorAll('[data-peer]'), (r) => r.textContent);
      expect(rows[0]).toContain('Can be followed');
      expect(rows[1]).toContain('Cannot be followed: sharing is off');
    });

    describe('when the network cannot be searched', () => {
      const REASON = 'Another program is using the network discovery port (5353).';

      it('says why, in plain words', async () => {
        await openPeers({ error: REASON });
        expect(main()).toContain(`Couldn't search the network: ${REASON}`);
      });

      it('says nothing about it while all is well', async () => {
        await openPeers({});
        expect(main()).not.toContain("Couldn't search the network");
      });

      it('still shows the Peers it has and this computer', async () => {
        await openPeers({ error: REASON, peers: [FOH] });
        expect(host.querySelectorAll('[data-peer]')).toHaveLength(1);
        expect(main()).toContain('This computer: Booth-Mac');
      });
    });

    describe('settings', () => {
      const toggle = () => field('Find other NeoPrompters on this network');

      it('is on by default', async () => {
        await openPeers({});
        expect(toggle().checked).toBe(true);
      });

      it('switches off at once and says so instead of listing Peers', async () => {
        const { discoverySaved } = await openPeers({ peers: [FOH] });
        await act(async () => toggle().click());
        expect(discoverySaved).toEqual([{ enabled: false }]);
        expect(toggle().checked).toBe(false);
        expect(main()).toContain('Off. This computer is not announced');
        expect(host.querySelectorAll('[data-peer]')).toHaveLength(0);
      });

      it('shows the computer name as the hint for an empty Computer name', async () => {
        await openPeers({});
        expect(field('Computer name').value).toBe('');
        expect(field('Computer name').placeholder).toBe('Booth-Mac');
      });

      it('changes the Computer name when the field is left', async () => {
        const { discoverySaved } = await openPeers({});
        await typeAndLeave(field('Computer name'), '  FOH Mac ');
        expect(discoverySaved).toEqual([{ name: 'FOH Mac' }]);
        expect(main()).toContain('This computer: FOH Mac');
      });

      it('does not save a Computer name that did not change', async () => {
        const { discoverySaved } = await openPeers({ name: 'FOH Mac', self: 'FOH Mac' });
        await typeAndLeave(field('Computer name'), 'FOH Mac');
        expect(discoverySaved).toEqual([]);
      });
    });

    it('marks only the Peer that needs a token', async () => {
      await openPeers({ peers: [FOH, STAGE] });
      const locked = Array.from(host.querySelectorAll('[data-peer]')).map(
        (r) => r.querySelector('[aria-label="Needs a token"]') !== null,
      );
      expect(locked).toEqual([false, true]);
    });
  });

  it('shows the port, the token and the Producer page address', async () => {
    await openNetwork();
    expect(field('Port').value).toBe('4780');
    expect(field('Access token').value).toBe('sekret');
    expect(field('Access token').type).toBe('password');
    expect(host.querySelector('main')!.textContent).toContain('http://192.168.1.20:4780/');
  });

  it('changes the port when the field is left, with no Save button', async () => {
    const { apiSaved } = await openNetwork();
    await typeAndLeave(field('Port'), '4900');
    expect(apiSaved).toEqual([{ port: 4900, token: 'sekret' }]);
    expect(button('Save')).toBeUndefined();
  });

  it('changes the token and keeps requiring one', async () => {
    const { apiSaved } = await openNetwork();
    await typeAndLeave(field('Access token'), 'newer');
    expect(apiSaved).toEqual([{ port: 4780, token: 'newer' }]);
    expect(host.querySelector('main')!.textContent).toContain('Needed to open the Producer page');
  });

  it('does nothing for a port that is not allowed', async () => {
    const { apiSaved } = await openNetwork();
    await typeAndLeave(field('Port'), '80');
    expect(apiSaved).toEqual([]);
    expect(host.querySelector('main')!.textContent).toContain('1024');
    expect(field('Port').value).toBe('4780');
  });

  it('says plainly when the Producer page could not start', async () => {
    await openNetwork({}, { api: { running: false, error: 'Port 4780 is in use.' } });
    expect(host.querySelector('[role="status"]')!.textContent).toContain('Port 4780 is in use');
  });

  it('lists the Quick messages', async () => {
    await openQuickMessages();
    expect(field('Quick message 1').value).toBe('Slow down');
    expect(field('Quick message 2').value).toBe('Wrap up');
  });

  it('adds a Quick message', async () => {
    const { quickSaved } = await openQuickMessages();
    await setValue(field('New Quick message'), 'Look at camera');
    await act(async () => button('Add').click());
    expect(quickSaved.at(-1)).toEqual([
      { text: 'Slow down', color: 'amber' },
      { text: 'Wrap up' },
      { text: 'Look at camera' },
    ]);
    expect(field('Quick message 3').value).toBe('Look at camera');
    expect(field('New Quick message').value).toBe('');
  });

  it('edits a Quick message when the field is left', async () => {
    const { quickSaved } = await openQuickMessages();
    await typeAndLeave(field('Quick message 2'), 'Wrap up now');
    expect(quickSaved.at(-1)).toEqual([
      { text: 'Slow down', color: 'amber' },
      { text: 'Wrap up now' },
    ]);
  });

  it('shows each Quick message color and changes or clears it', async () => {
    const { quickSaved } = await openQuickMessages();
    expect(field('Quick message 1 color').value).toBe('amber');
    expect(field('Quick message 2 color').value).toBe('');
    await setValue(field('Quick message 2 color'), 'red');
    expect(quickSaved.at(-1)).toEqual([
      { text: 'Slow down', color: 'amber' },
      { text: 'Wrap up', color: 'red' },
    ]);
    await setValue(field('Quick message 1 color'), '');
    expect(quickSaved.at(-1)).toEqual([{ text: 'Slow down' }, { text: 'Wrap up', color: 'red' }]);
  });

  it('removes a Quick message', async () => {
    const { quickSaved } = await openQuickMessages();
    await act(async () => field('Remove Quick message 1').click());
    expect(quickSaved.at(-1)).toEqual([{ text: 'Wrap up' }]);
    expect(field('Quick message 1').value).toBe('Wrap up');
  });

  it('does not add an empty Quick message', async () => {
    await openQuickMessages();
    expect((button('Add') as HTMLButtonElement).disabled).toBe(true);
  });
});
