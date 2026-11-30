import { app, BrowserWindow, dialog, ipcMain, Menu, powerMonitor, screen, shell } from 'electron';
import { importDocument } from '../import';
import fs from 'node:fs';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { systemClock } from '../core/clock';
import { createDiscovery, DEFAULT_REQUERY_MS, type PeersView } from '../discovery';
import { createNetworkWatcher } from '../discovery/networkWatcher';
import { createBonjourTransport } from '../discovery/bonjourTransport';
import { createHttpPeerProbe } from './httpProbe';
import { createCore, lineText, outputState, type Command, type CoreState } from '../core';
import { createFileLibraryStorage } from '../library';
import { IPC } from '../shared/ipc';
import { createFilePresetStore } from './filePresetStore';
import { createFileSessionStore } from './fileSessionStore';
import { createJsonFile, libraryFileIo } from './jsonFile';
import { createApiController } from './apiController';
import { createFileFollowSettingsStore } from './fileFollowSettingsStore';
import { createHttpFollowTransport } from './followHttp';
import { createFollowClient } from '../follow';
import { createFileQuickMessageStore } from './fileQuickMessageStore';
import { createFileWatchedFolderStore } from './fileWatchedFolderStore';
import { createWatchedFolderSettings, describeResult } from '../watched-folder';
import { createFolderWatcher } from '../watched-folder';
import { folderChanges, realScheduler, watchedFolderFs } from './watchedFolderFs';
import { createFileUpdateStore } from './fileUpdateStore';
import { fetchLatestRelease } from './githubReleases';
import { createUpdateService } from '../updates';
import { createFileApiSettingsStore } from './fileApiSettingsStore';
import { createFileDiscoverySettingsStore } from './fileDiscoverySettingsStore';
import { createFileButtonMappingStore } from './fileButtonMappingStore';
import {
  createInputService,
  parseKeyChord,
  type ActionId,
  type ButtonId,
  type DeviceEvent,
} from '../input';
import { createFileKeyBindingsStore } from './fileKeyBindingsStore';
import {
  buildMenuTemplate,
  createWindowHost,
  type MenuAction,
  type MenuItemSpec,
} from '../window-host';
import { createOutputWindowManager, type OutputSettings } from '../output-window';
import { chooseWorkArea, windowBounds, type BoundsKind } from '../window-host/bounds';
import { createFileWindowStateStore } from './fileWindowStateStore';

// Tests (e2e/) point the app at a throwaway data directory so they never touch the real library.
if (process.env.NEOPROMPTER_USER_DATA) {
  app.setPath('userData', process.env.NEOPROMPTER_USER_DATA);
}

function createLibraryStorage() {
  const file = path.join(app.getPath('userData'), 'library.json');
  return createFileLibraryStorage(file, libraryFileIo);
}

const core = createCore({
  libraryStorage: createLibraryStorage(),
  presetStore: createFilePresetStore(path.join(app.getPath('userData'), 'presets.json')),
  sessionStore: createFileSessionStore(path.join(app.getPath('userData'), 'session.json')),
});
const windows = new Set<BrowserWindow>();
let operatorWin: BrowserWindow | null = null;
let outputWin: BrowserWindow | null = null;

function openWindow(
  page: 'operator' | 'output' | 'preferences' | 'shuttle',
  title: string,
  x: number,
  extra: Electron.BrowserWindowConstructorOptions = {},
): BrowserWindow {
  const win = new BrowserWindow({
    title,
    x,
    y: 60,
    width: 640,
    height: 480,
    ...extra,
    backgroundColor: page === 'output' ? '#000000' : '#0a0d11',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.loadFile(path.join(__dirname, '..', page, 'index.html'));
  if (page === 'output') {
    // Esc is also caught here, before the page sees it, so it works even if the page's own key
    // handler cannot (the page is still loading, or something else has the keyboard).
    win.webContents.on('before-input-event', (_event, input) => {
      if (input.type === 'keyDown' && input.key === 'Escape' && win === outputWin) {
        leaveOutputFullscreen();
      }
    });
  }
  windows.add(win);
  win.on('closed', () => {
    windows.delete(win);
    // The Operator can close the windowed Output by hand: nothing may keep pointing at it, and
    // the Output switch goes Off, so it says what is on screen. (A window the app retires itself
    // is no longer `outputWin` by now.)
    if (outputWin === win) {
      outputWin = null;
      core.dispatch({ type: 'setOutput', on: false });
    }
  });
  return win;
}

/** Sends to every open window. One that is closing or already gone is skipped, not an error. */
function sendToWindows(channel: string, payload: (contents: Electron.WebContents) => unknown) {
  for (const w of windows) {
    if (w.isDestroyed() || w.webContents.isDestroyed()) continue;
    w.webContents.send(channel, payload(w.webContents));
  }
}

// Windows open sized for their content and the screen, and come back where the Operator left them.
const windowState = createFileWindowStateStore(
  path.join(app.getPath('userData'), 'window-state.json'),
);

function openPlaced(
  kind: BoundsKind,
  page: 'operator' | 'output' | 'preferences' | 'shuttle',
  title: string,
): BrowserWindow {
  const saved = windowState.load()[kind] ?? null;
  const displays = [screen.getPrimaryDisplay(), ...screen.getAllDisplays()].filter(
    (d, i, all) => all.findIndex((o) => o.id === d.id) === i,
  );
  const { bounds, minWidth, minHeight } = windowBounds(
    kind,
    chooseWorkArea(
      displays.map((d) => d.workArea),
      saved,
    ),
    saved,
  );
  const win = openWindow(page, title, bounds.x, { ...bounds, minWidth, minHeight });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const remember = () => {
    clearTimeout(timer);
    if (win.isDestroyed() || win.isFullScreen() || win.isMinimized()) return;
    windowState.save({ ...windowState.load(), [kind]: win.getNormalBounds() });
  };
  const later = () => {
    clearTimeout(timer);
    timer = setTimeout(remember, 500);
  };
  win.on('resize', later);
  win.on('move', later);
  win.on('close', remember);
  return win;
}

/**
 * Resolves when every Output window that was retired has finished closing. On macOS a full screen
 * window leaves its Space in steps, and a window created in the meantime is pulled into that
 * Space (it comes up full screen at the display's size), so a new Output waits for this.
 */
let outputGone: Promise<void> = Promise.resolve();

/** Set once the Output manager exists: Esc on the Output asks it to leave full screen. */
let exitOutputFullscreen: () => void = () => {};

/**
 * Esc on the Output. A full screen Output (the monitor placement) becomes an ordinary window; and
 * an Output window the Operator made full screen themselves (the green button, a shortcut) goes
 * back to its window. Either way it is still the one Output, still on.
 */
function leaveOutputFullscreen(): void {
  exitOutputFullscreen();
  // The first case retires the window; whatever is left and full screen is the second case.
  if (outputWin && !outputWin.isDestroyed() && outputWin.isFullScreen()) {
    outputWin.setFullScreen(false);
  }
}

/** Counts show/hide requests, so a late finish never opens a window nobody wants any more. */
let showSequence = 0;

/** Closes the Output window: out of full screen first, and only then closed. */
function retireOutput(): void {
  const win = outputWin;
  outputWin = null;
  if (!win || win.isDestroyed()) return;
  const closed = new Promise<void>((resolve) => win.once('closed', () => resolve()));
  outputGone = Promise.all([outputGone, closed]).then(() => undefined);
  if (win.isFullScreen()) {
    win.once('leave-full-screen', () => win.close());
    win.setFullScreen(false);
    // If the system never says it has left full screen, do not wait for ever.
    const giveUp = setTimeout(() => !win.isDestroyed() && win.close(), 3000);
    win.once('closed', () => clearTimeout(giveUp));
  } else {
    win.close();
  }
}

function createOutputManager() {
  const file = path.join(app.getPath('userData'), 'output-settings.json');
  return createOutputWindowManager({
    // The e2e tests seed Windowed Output themselves, whatever displays the machine has.
    followDisplayCount: !process.env.NEOPROMPTER_NO_AUTO_WINDOWED,
    displays: {
      list: () => {
        const real = screen.getAllDisplays().map((d) => ({ id: String(d.id), bounds: d.bounds }));
        // Tests (e2e/) pretend a second display exists, on top of the real one, so a genuine full
        // screen Output can be opened on a machine with a single display.
        return process.env.NEOPROMPTER_FAKE_SECOND_DISPLAY
          ? [...real, { id: 'fake-second', bounds: { ...real[0]!.bounds } }]
          : real;
      },
      operatorDisplayId: () =>
        String(
          operatorWin && !operatorWin.isDestroyed()
            ? screen.getDisplayMatching(operatorWin.getBounds()).id
            : screen.getPrimaryDisplay().id,
        ),
    },
    store: (() => {
      const json = createJsonFile<OutputSettings>(file, {
        fallback: () => ({ windowed: false, monitorBySetup: {} }),
      });
      return { load: json.read, save: json.write };
    })(),
    host: {
      // Only ever one Output window: the old one goes first, then the new one opens.
      show: (placement) => {
        const mine = ++showSequence;
        retireOutput();
        void outputGone.then(() => {
          if (mine !== showSequence) return; // a newer show, or a hide, took over
          if (placement.mode === 'fullscreen') {
            outputWin = openWindow('output', 'Neoprompter - Output', placement.bounds.x, {
              ...placement.bounds,
              frame: false,
              fullscreen: true,
            });
          } else {
            outputWin = openPlaced('output-windowed', 'output', 'Neoprompter - Output (windowed)');
          }
        });
      },
      hide: () => {
        showSequence++;
        retireOutput();
      },
    },
  });
}

app.whenReady().then(() => {
  // A packaged app gets its icon from the installer; `npm start` shows Electron's own in the Dock,
  // so give it ours.
  if (!app.isPackaged && process.platform === 'darwin') {
    app.dock?.setIcon(path.join(__dirname, '../../build/icon.png'));
  }
  // Notifications are Operator-only: the Output window only ever receives `outputState`.
  const stateFor = (contents: Electron.WebContents, state: CoreState) =>
    outputWin && !outputWin.isDestroyed() && contents === outputWin.webContents
      ? outputState(state)
      : state;
  ipcMain.handle(IPC.getState, (e) => stateFor(e.sender, core.getState()));
  ipcMain.on(IPC.command, (_e, command: Command) => core.dispatch(command));
  ipcMain.handle(IPC.importScript, async () => {
    // Run mode freezes the library (the core would reject the save), so say so plainly.
    if (core.getState().mode !== 'edit') {
      return { ok: false, message: 'Import is only available in Edit mode.' };
    }
    const picked = await dialog.showOpenDialog({
      title: 'Import Script',
      properties: ['openFile'],
      filters: [{ name: 'Word, text and PDF files', extensions: ['docx', 'doc', 'txt', 'pdf'] }],
    });
    if (picked.canceled || picked.filePaths.length === 0) return null;
    const file = picked.filePaths[0];
    const name = path.basename(file);
    let bytes: Uint8Array;
    try {
      bytes = fs.readFileSync(file);
    } catch {
      return { ok: false, message: `"${name}" could not be read.` };
    }
    const result = await importDocument(bytes, name);
    if (!result.ok) return result;
    const { script } = result;
    core.dispatch({
      type: 'saveScript',
      name: script.name,
      text: script.lines.map(lineText).join('\n'),
      lines: script.lines,
      source: {
        method: 'manual',
        filePath: file,
        fileType: path.extname(file).slice(1).toLowerCase() as 'doc' | 'docx' | 'txt' | 'pdf',
        fileSize: bytes.length,
        fileModifiedMs: fs.statSync(file).mtimeMs,
      },
    });
    return { ok: true, message: `Imported "${script.name}" into the library.` };
  });

  // The Watched folder setting (Preferences). Nothing watches the folder yet.
  const watchedFolder = createWatchedFolderSettings({
    store: createFileWatchedFolderStore(path.join(app.getPath('userData'), 'watched-folder.json')),
    folderExists: (dir) => fs.existsSync(dir),
    pickFolder: async () => {
      const picked = await dialog.showOpenDialog({
        title: 'Choose the Watched folder',
        properties: ['openDirectory', 'createDirectory'],
      });
      return picked.canceled || picked.filePaths.length === 0 ? null : picked.filePaths[0];
    },
  });
  ipcMain.handle(IPC.watchedFolderGet, () => watchedFolder.getView());
  // Imports what is in the folder now (including files that arrived while the app was closed)
  // and whatever is dropped in while the app runs. Messages come later.
  // What the Operator is told: shown at once if the Operator view is ready, else held for it.
  let pendingNotice: { ok: boolean; message: string } | null = null;
  let operatorReady = false;
  ipcMain.handle(IPC.watchedFolderTakeNotice, () => {
    operatorReady = true;
    const held = pendingNotice;
    pendingNotice = null;
    return held;
  });
  const folderWatcher = createFolderWatcher({
    fs: watchedFolderFs,
    core,
    importDocument,
    changes: folderChanges,
    scheduler: realScheduler,
    onResult: (result) => {
      watchedFolder.report(describeResult(result).message);
      for (const name of result.imported) {
        core.dispatch({ type: 'notify', text: `New script added: ${name}` });
      }
      // The Notification covers what was added; the banner is for what went wrong.
      if (result.failed.length === 0) return;
      const outcome = describeResult({ ...result, imported: [] });
      if (operatorReady && operatorWin && !operatorWin.isDestroyed()) {
        operatorWin.webContents.send(IPC.watchedFolderNotice, outcome);
      } else pendingNotice = outcome;
    },
  });
  ipcMain.handle(IPC.watchedFolderChoose, async () => {
    const view = await watchedFolder.choose();
    folderWatcher.setFolder(view.path);
    return view;
  });
  ipcMain.handle(IPC.watchedFolderClear, () => {
    const view = watchedFolder.clear();
    folderWatcher.setFolder(null);
    return view;
  });
  folderWatcher.setFolder(watchedFolder.getView().path);

  // The Update check: it only notifies; the Operator installs by hand (ADR 0004). Tests and
  // offline venues can set NEOPROMPTER_NO_UPDATE_CHECK, and NEOPROMPTER_UPDATE_STUB_URL points
  // the lookup at a local stub.
  const updates = createUpdateService({
    currentVersion: app.getVersion(),
    store: createFileUpdateStore(path.join(app.getPath('userData'), 'update-settings.json')),
    fetchLatest: () => fetchLatestRelease(app.getVersion()),
    now: () => Date.now(),
  });
  updates.subscribe((view) => sendToWindows(IPC.updateView, () => view));
  ipcMain.handle(IPC.updateGet, () => updates.getView());
  ipcMain.handle(IPC.updateCheck, () => updates.checkNow());
  ipcMain.handle(IPC.updateSetAuto, (_e, on: boolean) => updates.setAutoCheck(on === true));
  ipcMain.handle(IPC.updateSkip, () => updates.skipAvailable());
  ipcMain.on(IPC.updateOpen, () => {
    const url = updates.getView().available?.url;
    if (url && /^https:\/\/github\.com\//.test(url)) void shell.openExternal(url);
  });
  // The menu item answers in a dialog, since it is the Operator's own request.
  const checkForUpdatesFromMenu = async () => {
    const view = await updates.checkNow();
    const found = view.available;
    const detail =
      view.lastCheck === 'failed'
        ? 'Could not check for a newer version. Try again later.'
        : found
          ? `Version ${found.version} is available. You have ${view.current}.`
          : `You have the latest version (${view.current}).`;
    const result = await dialog.showMessageBox({
      type: 'info',
      title: 'Check for Updates',
      message: 'NeoPrompter',
      detail,
      buttons: found ? ['View release', 'Close'] : ['OK'],
      defaultId: 0,
    });
    if (found && result.response === 0) void shell.openExternal(found.url);
  };
  if (!process.env.NEOPROMPTER_NO_UPDATE_CHECK) void updates.checkAtLaunch();

  // Input: every device (the Virtual shuttle now, the real ShuttleXPress later) sends DeviceEvents
  // here; one mapper and one saved button mapping serve them all.
  const input = createInputService(
    core,
    createFileButtonMappingStore(path.join(app.getPath('userData'), 'button-mapping.json')),
    createFileKeyBindingsStore(path.join(app.getPath('userData'), 'key-bindings.json')),
  );
  ipcMain.on(IPC.deviceEvent, (_e, event: DeviceEvent) => input.handle(event));
  ipcMain.handle(IPC.inputGetMapping, () => input.getView());
  ipcMain.handle(IPC.inputSetButton, (_e, button: ButtonId, action: ActionId) => {
    input.setButton(button, action);
    return input.getView();
  });
  input.subscribe((view) => sendToWindows(IPC.inputMapping, () => view));
  ipcMain.handle(IPC.inputGetKeys, () => input.getKeyView());
  const keyChange =
    (change: (action: ActionId, key: NonNullable<ReturnType<typeof parseKeyChord>>) => unknown) =>
    (_e: unknown, action: ActionId, rawKey: unknown) => {
      const key = parseKeyChord(rawKey);
      if (typeof action !== 'string' || !key) {
        return {
          result: { status: 'refused', reason: 'That key could not be read.' },
          view: input.getKeyView(),
        };
      }
      return { result: change(action, key), view: input.getKeyView() };
    };
  ipcMain.handle(
    IPC.inputAddKey,
    keyChange((a, k) => input.addKey(a, k)),
  );
  ipcMain.handle(
    IPC.inputMoveKey,
    keyChange((a, k) => input.moveKey(a, k)),
  );
  ipcMain.handle(IPC.inputRemoveKey, (_e, action: ActionId, rawKey: unknown) => {
    const key = parseKeyChord(rawKey);
    if (typeof action === 'string' && key) input.removeKey(action, key);
    return input.getKeyView();
  });
  ipcMain.handle(IPC.inputResetKeys, () => {
    input.resetKeys();
    return input.getKeyView();
  });
  input.subscribeKeys((view) => sendToWindows(IPC.inputKeys, () => view));

  // Broadcast on command changes, plus a steady tick so scrolling is visible.
  const broadcast = () => {
    const state = core.getState();
    sendToWindows(IPC.state, (contents) => stateFor(contents, state));
  };
  let hadNotifications = false;
  core.subscribe(broadcast);
  setInterval(() => {
    const s = core.getState();
    // Notifications expire with the clock, so keep broadcasting until the last one is gone.
    const has = s.notifications.length > 0;
    if (s.playing || s.ringDeflection !== 0 || has || hadNotifications) broadcast();
    hadNotifications = has;
  }, 16);

  const NETWORK_CHECK_MS = 5000;
  // Peer discovery (ADR 0006): announce while the API listens, and list other NeoPrompters.
  // NEOPROMPTER_NO_DISCOVERY keeps a run, such as the e2e tests, off the network.
  const computerName = os.hostname().split('.')[0];
  // The tokens a Slave knows, by Master id, are also what a Peer added by address is asked with.
  const followStore = createFileFollowSettingsStore(
    path.join(app.getPath('userData'), 'follow-settings.json'),
  );
  const discovery = createDiscovery({
    transport: createBonjourTransport({ hostname: computerName }),
    clock: systemClock,
    newId: randomUUID,
    defaultName: computerName,
    version: app.getVersion(),
    store: createFileDiscoverySettingsStore(
      path.join(app.getPath('userData'), 'discovery-settings.json'),
    ),
    probe: createHttpPeerProbe(),
    tokenFor: (id) => followStore.load().tokens[id] ?? '',
    rememberToken: (id, token) => {
      const saved = followStore.load();
      followStore.save({ ...saved, tokens: { ...saved.tokens, [id]: token } });
    },
  });
  const discoveryOn = !process.env.NEOPROMPTER_NO_DISCOVERY;
  if (discoveryOn) {
    void discovery.start();
    setInterval(() => void discovery.tick(), DEFAULT_REQUERY_MS);
    // The library does not notice a new network, so look for one, and after the computer wakes.
    const network = createNetworkWatcher({
      interfaces: os.networkInterfaces,
      onChange: () => void discovery.networkChanged(),
    });
    network.check();
    setInterval(() => network.check(), NETWORK_CHECK_MS);
    powerMonitor.on('resume', () => void discovery.networkChanged());
  }
  // What Preferences shows: discovery, plus the Slaves connected to this NeoPrompter's API.
  const peersView = (): PeersView => ({ ...discovery.getView(), followers: api.getFollowers() });
  ipcMain.handle(IPC.peersGet, () => peersView());
  ipcMain.handle(IPC.peersSet, async (_e, change) => {
    await discovery.apply(change ?? {});
    return peersView();
  });
  ipcMain.handle(IPC.peersAddManual, async (_e, request) => {
    const r = await discovery.addManual({
      address: typeof request?.address === 'string' ? request.address : '',
      port: typeof request?.port === 'number' ? request.port : undefined,
      token: typeof request?.token === 'string' ? request.token : undefined,
    });
    return r.ok ? { ok: true, view: peersView() } : r;
  });
  ipcMain.handle(IPC.peersRemoveManual, (_e, request) => {
    discovery.removeManual(String(request?.address ?? ''), Number(request?.port));
    return peersView();
  });

  const api = createApiController(
    core,
    createFileApiSettingsStore(path.join(app.getPath('userData'), 'api-settings.json')),
    createFileQuickMessageStore(path.join(app.getPath('userData'), 'quick-messages.json')),
    undefined,
    app.getVersion(),
    discoveryOn ? discovery : undefined,
    {
      // Sharing is a discovery setting (it needs the token), and only counts while discovery runs.
      isSharing: () => discoveryOn && discovery.getView().sharing,
      identity: () => discovery.identity(),
    },
  );
  // Following another NeoPrompter (ADR 0007): the Slave side. Not a Master while it follows.
  const followClient = createFollowClient({
    transport: createHttpFollowTransport(),
    scheduler: {
      after: (ms, fn) => {
        const timer = setTimeout(fn, ms);
        return () => clearTimeout(timer);
      },
    },
    store: followStore,
    dispatch: (command) => core.dispatch(command),
    notify: (text) => core.dispatch({ type: 'notify', text }),
    ownName: () => discovery.identity().name,
  });
  followClient.subscribe((view) => {
    void discovery.setFollowing(
      view.status === 'connecting' || view.status === 'following' || view.status === 'lost',
    );
    sendToWindows(IPC.followView, () => view);
  });
  // It was following when it last quit: look for that Master, and follow it again once discovery
  // has it (the check below hands it the address). The pill shows "Looking for ..." meanwhile.
  followClient.resumeSaved();
  ipcMain.handle(IPC.followGet, () => followClient.getView());
  ipcMain.handle(IPC.followStop, async () => {
    await followClient.stop();
    return followClient.getView();
  });
  ipcMain.handle(IPC.followStart, async (_e, request: { id?: unknown; token?: unknown }) => {
    const peer = discovery.getView().peers.find((p) => p.id === request?.id);
    if (!peer) return { ok: false, message: 'That NeoPrompter is not on the network any more' };
    if (!peer.followable) return { ok: false, message: peer.followNote };
    const given = typeof request.token === 'string' ? request.token.trim() : '';
    const token = given || followStore.load().tokens[peer.id] || '';
    if (!token) return { ok: false, needsToken: true, message: 'It needs the access token' };
    await followClient.follow({
      id: peer.id,
      name: peer.name,
      address: peer.address,
      port: peer.port,
      token,
    });
    const view = followClient.getView();
    if (view.status === 'refused') {
      // Nothing will fix this but the Operator: say what, and whether a different token might.
      return {
        ok: false,
        needsToken: /token/i.test(view.reason ?? ''),
        message: view.reason,
        view,
      };
    }
    return { ok: true, view };
  });
  // Discovery finding a lost Master again, perhaps at another address, is worth a retry at once.
  setInterval(() => {
    const view = followClient.getView();
    if (view.status !== 'lost' || !view.master) return;
    const peer = discovery.getView().peers.find((p) => p.id === view.master?.id);
    if (peer) followClient.masterFound({ id: peer.id, address: peer.address, port: peer.port });
  }, 2000);
  ipcMain.handle(IPC.appVersionGet, () => app.getVersion());
  ipcMain.handle(IPC.apiGet, () => api.getView());
  ipcMain.handle(IPC.apiSet, (_e, settings) => api.apply(settings));
  ipcMain.handle(IPC.quickMessagesGet, () => api.getQuickMessages());
  ipcMain.handle(IPC.quickMessagesSet, (_e, messages) => api.setQuickMessages(messages));
  void api.startup();
  // Goodbyes go out before the app exits, so Peers drop this one at once; waiting is capped.
  // The windows are already closed by now, and calling app.quit() again from here never exits.
  let leaving = false;
  app.on('will-quit', (event) => {
    if (leaving) return;
    leaving = true;
    event.preventDefault();
    const cap = new Promise<void>((resolve) => setTimeout(resolve, 1500));
    void Promise.race([api.stop().then(() => discovery.stop()), cap])
      .catch(() => undefined)
      .finally(() => app.exit(0));
  });

  // Run mode (meter, Live view, transport, status column) needs room: see WINDOW_SIZES.
  operatorWin = openPlaced('operator', 'operator', 'Neoprompter - Operator view');

  // Preferences and the Virtual shuttle: one window each, and none open at launch.
  const windowHost = createWindowHost({
    create: (kind) => {
      const win =
        kind === 'preferences'
          ? openPlaced('preferences', 'preferences', 'Neoprompter - Preferences')
          : openPlaced('shuttle', 'shuttle', 'Neoprompter - Virtual shuttle');
      return { focus: () => win.focus(), onClosed: (l) => win.on('closed', l) };
    },
  });
  const perform = (action: MenuAction) => {
    if (action.type === 'dispatch') core.dispatch(action.command);
    else if (action.type === 'open-window') windowHost.open(action.window);
    else if (action.type === 'about') {
      void dialog.showMessageBox({
        type: 'info',
        title: 'About NeoPrompter',
        message: 'NeoPrompter',
        detail: `Version ${app.getVersion()}`,
        buttons: ['OK'],
      });
    } else if (action.type === 'check-updates') {
      void checkForUpdatesFromMenu();
    } else if (action.type === 'toggle-output') {
      core.dispatch({ type: 'setOutput', on: !core.getState().outputOn });
    } else if (
      (action.action === 'undo' || action.action === 'redo') &&
      BrowserWindow.getFocusedWindow() &&
      ![operatorWin, outputWin].includes(BrowserWindow.getFocusedWindow())
    ) {
      // Preferences and the Virtual shuttle have no editor: undo in their own text fields.
      const focused = BrowserWindow.getFocusedWindow()!;
      if (action.action === 'undo') focused.webContents.undo();
      else focused.webContents.redo();
    } else if (operatorWin && !operatorWin.isDestroyed()) {
      operatorWin.webContents.send(IPC.menuAction, action.action);
    }
  };
  const toElectron = (item: MenuItemSpec): Electron.MenuItemConstructorOptions => ({
    id: item.id,
    label: item.label,
    accelerator: item.accelerator,
    role: item.role as Electron.MenuItemConstructorOptions['role'],
    type: item.type,
    submenu: item.submenu?.map(toElectron),
    click: item.action ? () => perform(item.action!) : undefined,
  });
  const menu = Menu.buildFromTemplate(
    buildMenuTemplate(
      process.platform === 'darwin' ? 'darwin' : process.platform === 'win32' ? 'win32' : 'linux',
    ).map(toElectron),
  );
  Menu.setApplicationMenu(menu);
  // Import and New Script belong to Edit mode (Run mode locks the library); the Output item
  // shows whether the Output is on.
  const syncMenu = (state: CoreState) => {
    const set = (id: string, change: (item: Electron.MenuItem) => void) => {
      const item = menu.getMenuItemById(id);
      if (item) change(item);
    };
    set('import', (i) => (i.enabled = state.mode === 'edit'));
    set('new', (i) => (i.enabled = state.mode === 'edit'));
    set('output', (i) => (i.checked = state.outputOn));
  };
  core.subscribe(syncMenu);
  syncMenu(core.getState());

  // The Output opens full screen on the chosen monitor; with it missing it stays closed.
  const output = createOutputManager();
  exitOutputFullscreen = () => output.exitFullscreen();
  ipcMain.handle(IPC.outputGetView, () => output.getView());
  ipcMain.handle(IPC.outputChooseMonitor, (_e, id: string) => {
    output.chooseMonitor(id);
    return output.getView();
  });
  ipcMain.handle(IPC.outputSetWindowed, (_e, windowed: boolean) => {
    output.setWindowed(windowed);
    return output.getView();
  });
  // Esc on the Output takes it out of full screen. Only the Output window's own page may ask.
  ipcMain.on(IPC.outputExitFullscreen, (e) => {
    if (outputWin && !outputWin.isDestroyed() && e.sender === outputWin.webContents) {
      leaveOutputFullscreen();
    }
  });
  // The Output window follows the core's Output switch, which is Off at every launch.
  core.subscribe((state) => output.setOutputOn(state.outputOn));
  screen.on('display-added', () => output.refresh());
  screen.on('display-removed', () => output.refresh());
  screen.on('display-metrics-changed', () => output.refresh());
  output.refresh();
});

app.on('window-all-closed', () => app.quit());
