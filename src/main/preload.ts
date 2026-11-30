import { contextBridge, ipcRenderer } from 'electron';
import { IPC } from '../shared/ipc';
import type { Command, CoreState } from '../core';
import type { OutputWindowView } from '../output-window';
import type { UiAction } from '../window-host';
import type { ApiSettings, ApiView } from '../api';
import type { QuickMessage } from '../api/producer';
import type { WatchedFolderView } from '../watched-folder';
import type { UpdateView } from '../updates';
import type { AddManualPeerResult, DiscoveryChange, PeersView } from '../discovery';
import type { FollowClientView, FollowStartResult } from '../follow';
import type {
  ActionId,
  AddKeyResult,
  ButtonId,
  ButtonMappingView,
  DeviceEvent,
  KeyBindingsView,
  KeyChord,
} from '../input';

const api = {
  getState: (): Promise<CoreState> => ipcRenderer.invoke(IPC.getState),
  dispatch: (command: Command): void => ipcRenderer.send(IPC.command, command),
  /** Opens a file picker and imports the chosen file; resolves to a message to show, or null if cancelled. */
  importScript: (): Promise<{ ok: boolean; message: string } | null> =>
    ipcRenderer.invoke(IPC.importScript),
  getOutputView: (): Promise<OutputWindowView> => ipcRenderer.invoke(IPC.outputGetView),
  chooseOutputMonitor: (id: string): Promise<OutputWindowView> =>
    ipcRenderer.invoke(IPC.outputChooseMonitor, id),
  /** Esc on the Output page: take the Output out of full screen. */
  exitOutputFullscreen: (): void => ipcRenderer.send(IPC.outputExitFullscreen),
  setWindowedOutput: (windowed: boolean): Promise<OutputWindowView> =>
    ipcRenderer.invoke(IPC.outputSetWindowed, windowed),
  getApiView: (): Promise<ApiView> => ipcRenderer.invoke(IPC.apiGet),
  getPeersView: (): Promise<PeersView> => ipcRenderer.invoke(IPC.peersGet),
  startFollowing: (request: { id: string; token?: string }): Promise<FollowStartResult> =>
    ipcRenderer.invoke(IPC.followStart, request),
  stopFollowing: (): Promise<FollowClientView> => ipcRenderer.invoke(IPC.followStop),
  getFollowView: (): Promise<FollowClientView> => ipcRenderer.invoke(IPC.followGet),
  onFollowView: (listener: (view: FollowClientView) => void): void => {
    ipcRenderer.on(IPC.followView, (_e, view: FollowClientView) => listener(view));
  },
  setDiscoverySettings: (change: DiscoveryChange): Promise<PeersView> =>
    ipcRenderer.invoke(IPC.peersSet, change),
  addManualPeer: (request: {
    address: string;
    port?: number;
    token?: string;
  }): Promise<AddManualPeerResult> => ipcRenderer.invoke(IPC.peersAddManual, request),
  removeManualPeer: (request: { address: string; port: number }): Promise<PeersView> =>
    ipcRenderer.invoke(IPC.peersRemoveManual, request),
  setApiSettings: (settings: ApiSettings): Promise<ApiView> =>
    ipcRenderer.invoke(IPC.apiSet, settings),
  getQuickMessages: (): Promise<QuickMessage[]> => ipcRenderer.invoke(IPC.quickMessagesGet),
  setQuickMessages: (messages: QuickMessage[]): Promise<QuickMessage[]> =>
    ipcRenderer.invoke(IPC.quickMessagesSet, messages),
  getVersion: (): Promise<string> => ipcRenderer.invoke(IPC.appVersionGet),
  getWatchedFolder: (): Promise<WatchedFolderView> => ipcRenderer.invoke(IPC.watchedFolderGet),
  chooseWatchedFolder: (): Promise<WatchedFolderView> =>
    ipcRenderer.invoke(IPC.watchedFolderChoose),
  clearWatchedFolder: (): Promise<WatchedFolderView> => ipcRenderer.invoke(IPC.watchedFolderClear),
  onWatchedFolderNotice: (listener: (outcome: { ok: boolean; message: string }) => void): void => {
    ipcRenderer.on(IPC.watchedFolderNotice, (_e, outcome) => listener(outcome));
  },
  takeWatchedFolderNotice: (): Promise<{ ok: boolean; message: string } | null> =>
    ipcRenderer.invoke(IPC.watchedFolderTakeNotice),
  getUpdateView: (): Promise<UpdateView> => ipcRenderer.invoke(IPC.updateGet),
  checkForUpdate: (): Promise<UpdateView> => ipcRenderer.invoke(IPC.updateCheck),
  setAutoUpdateCheck: (on: boolean): Promise<UpdateView> =>
    ipcRenderer.invoke(IPC.updateSetAuto, on),
  skipUpdate: (): Promise<UpdateView> => ipcRenderer.invoke(IPC.updateSkip),
  openUpdatePage: (): void => ipcRenderer.send(IPC.updateOpen),
  onUpdateView: (listener: (view: UpdateView) => void): void => {
    ipcRenderer.on(IPC.updateView, (_e, view: UpdateView) => listener(view));
  },
  /** The same events the real device sends; the main process maps them to core commands. */
  sendDeviceEvent: (event: DeviceEvent): void => ipcRenderer.send(IPC.deviceEvent, event),
  getButtonMapping: (): Promise<ButtonMappingView> => ipcRenderer.invoke(IPC.inputGetMapping),
  setButton: (button: ButtonId, action: ActionId): Promise<ButtonMappingView> =>
    ipcRenderer.invoke(IPC.inputSetButton, button, action),
  onButtonMapping: (listener: (view: ButtonMappingView) => void): void => {
    ipcRenderer.on(IPC.inputMapping, (_e, view: ButtonMappingView) => listener(view));
  },
  getKeyBindings: (): Promise<KeyBindingsView> => ipcRenderer.invoke(IPC.inputGetKeys),
  addKey: (
    action: ActionId,
    key: KeyChord,
  ): Promise<{ result: AddKeyResult; view: KeyBindingsView }> =>
    ipcRenderer.invoke(IPC.inputAddKey, action, key),
  moveKey: (
    action: ActionId,
    key: KeyChord,
  ): Promise<{ result: AddKeyResult; view: KeyBindingsView }> =>
    ipcRenderer.invoke(IPC.inputMoveKey, action, key),
  removeKey: (action: ActionId, key: KeyChord): Promise<KeyBindingsView> =>
    ipcRenderer.invoke(IPC.inputRemoveKey, action, key),
  resetKeys: (): Promise<KeyBindingsView> => ipcRenderer.invoke(IPC.inputResetKeys),
  onKeyBindings: (listener: (view: KeyBindingsView) => void): void => {
    ipcRenderer.on(IPC.inputKeys, (_e, view: KeyBindingsView) => listener(view));
  },
  /** Native menu items for the Operator view (New, Import, theme, right column, find). */
  onMenuAction: (listener: (action: UiAction) => void): void => {
    ipcRenderer.on(IPC.menuAction, (_e, action: UiAction) => listener(action));
  },
  onState: (listener: (state: CoreState) => void): void => {
    ipcRenderer.on(IPC.state, (_e, state: CoreState) => listener(state));
  },
};

contextBridge.exposeInMainWorld('neoprompter', api);

export type NeoprompterApi = typeof api;
