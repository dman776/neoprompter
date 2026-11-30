// Test helper (DOM tests only): a bridge over a real core, so a test says only what differs.
import { act } from 'react';
import type { Command, Core, CoreState } from '../core';
import { BINDABLE_ACTIONS, defaultButtonMapping, defaultKeyBindings } from '../input';
import type { OutputWindowView } from '../output-window';
import type { UiAction } from '../window-host';
import type { WatchedFolderView } from '../watched-folder';
import type { UpdateView } from '../updates';
import type { FollowClientView } from '../follow';
import type { PreferencesBridge } from './useCoreState';

/** A monitor view with nothing chosen and the Output not blocked. */
export const quietOutputView: OutputWindowView = {
  windowed: false,
  outputOn: false,
  blocked: null,
  chosenMonitorId: null,
  missingMonitorId: null,
  monitors: [],
};

/** The Watched folder setting while it is off. */
export const quietWatchedFolder: WatchedFolderView = {
  path: null,
  missing: false,
  lastResult: null,
};

/** The Update check with nothing to offer. */
export const quietUpdateView: UpdateView = {
  current: '0.0.0-test',
  autoCheck: true,
  available: null,
  lastCheck: null,
  checking: false,
};

export interface FakeBridge {
  bridge: PreferencesBridge;
  /** Every command the renderer sent, in order. */
  dispatched: Command[];
  /** Sends the renderer a state as if it arrived late over IPC (it need not be the core's latest). */
  pushState(state: CoreState): void;
  /** Fires a native menu item at the renderer, as the main process would. */
  menu(action: UiAction): Promise<void>;
  /** The follow side: push a state to the renderer, and see what it asked for. */
  follow: {
    push(view: FollowClientView): void;
    starts: Array<{ id: string; token?: string }>;
    stops: number;
  };
}

const idleFollowView: FollowClientView = { status: 'idle', master: null, reason: null };

/**
 * A `PreferencesBridge` (a superset of the Operator view's) backed by `core`: commands reach the
 * core, and every state change is pushed to the renderer inside `act`. `overrides` replace any
 * method, for example `getOutputView` to show a monitor problem.
 */
export function createFakeBridge(
  core: Core,
  overrides: Partial<PreferencesBridge> = {},
): FakeBridge {
  const dispatched: Command[] = [];
  const stateListeners: Array<(s: CoreState) => void> = [];
  const menuListeners: Array<(action: UiAction) => void> = [];
  const followListeners: Array<(view: FollowClientView) => void> = [];
  let followView: FollowClientView = idleFollowView;
  const follow: FakeBridge['follow'] = {
    starts: [],
    stops: 0,
    push(view) {
      followView = view;
      act(() => followListeners.forEach((l) => l(view)));
    },
  };
  core.subscribe((s) => stateListeners.forEach((l) => act(() => l(s))));
  const bridge: PreferencesBridge = {
    getState: async () => core.getState(),
    dispatch: (c) => {
      dispatched.push(c);
      core.dispatch(c);
    },
    onState: (l) => stateListeners.push(l),
    onMenuAction: (l) => menuListeners.push(l),
    getOutputView: async () => quietOutputView,
    chooseOutputMonitor: async () => quietOutputView,
    setWindowedOutput: async () => quietOutputView,
    getApiView: async () => ({
      port: 4780,
      token: '',
      running: true,
      error: null,
      producerUrls: [],
    }),
    getPeersView: async () => ({
      enabled: true,
      name: '',
      self: 'This computer',
      defaultName: 'This computer',
      error: null,
      sharing: false,
      followingAnother: false,
      canShare: false,
      followers: [],
      peers: [],
    }),
    setDiscoverySettings: async () => ({
      enabled: true,
      name: '',
      self: 'This computer',
      defaultName: 'This computer',
      error: null,
      sharing: false,
      followingAnother: false,
      canShare: false,
      followers: [],
      peers: [],
    }),
    addManualPeer: async () => ({ ok: false, message: 'Nothing answered' }),
    removeManualPeer: async () => ({
      enabled: true,
      name: '',
      self: 'This computer',
      defaultName: 'This computer',
      error: null,
      sharing: false,
      followingAnother: false,
      canShare: false,
      followers: [],
      peers: [],
    }),
    getFollowView: async () => followView,
    onFollowView: (l) => followListeners.push(l),
    stopFollowing: async () => {
      follow.stops += 1;
      core.dispatch({ type: 'stopFollowing' }); // as the main process does before it answers
      follow.push(idleFollowView);
      return idleFollowView;
    },
    startFollowing: async (request) => {
      follow.starts.push(request);
      const view: FollowClientView = {
        status: 'following',
        master: { id: request.id, name: 'FOH Mac' },
        reason: null,
      };
      follow.push(view);
      return { ok: true, view };
    },
    getButtonMapping: async () => ({ mapping: { ...defaultButtonMapping }, actions: [] }),
    setButton: async () => ({ mapping: { ...defaultButtonMapping }, actions: [] }),
    onButtonMapping: () => {},
    getKeyBindings: async () => ({ table: defaultKeyBindings(), actions: [...BINDABLE_ACTIONS] }),
    addKey: async () => ({
      result: { status: 'unchanged' },
      view: { table: defaultKeyBindings(), actions: [...BINDABLE_ACTIONS] },
    }),
    moveKey: async () => ({
      result: { status: 'unchanged' },
      view: { table: defaultKeyBindings(), actions: [...BINDABLE_ACTIONS] },
    }),
    removeKey: async () => ({ table: defaultKeyBindings(), actions: [...BINDABLE_ACTIONS] }),
    resetKeys: async () => ({ table: defaultKeyBindings(), actions: [...BINDABLE_ACTIONS] }),
    onKeyBindings: () => {},
    setApiSettings: async () => ({
      port: 4780,
      token: '',
      running: true,
      error: null,
      producerUrls: [],
    }),
    getQuickMessages: async () => [],
    setQuickMessages: async (m) => m,
    getVersion: async () => '0.0.0-test',
    getWatchedFolder: async () => quietWatchedFolder,
    chooseWatchedFolder: async () => quietWatchedFolder,
    clearWatchedFolder: async () => quietWatchedFolder,
    getUpdateView: async () => quietUpdateView,
    checkForUpdate: async () => quietUpdateView,
    setAutoUpdateCheck: async (on) => ({ ...quietUpdateView, autoCheck: on }),
    ...overrides,
  };
  return {
    bridge,
    dispatched,
    pushState: (state) => act(() => stateListeners.forEach((l) => l(state))),
    menu: (action) => act(async () => menuListeners.forEach((l) => l(action))),
    follow,
  };
}
