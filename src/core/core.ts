import { systemClock, type Clock } from './clock';
import { sampleScript } from './sampleScript';
import {
  DEFAULT_NOTIFICATION_MS,
  LEAD_IN_LINES,
  MAX_NOTIFICATIONS,
  MAX_NOTIFICATION_MS,
  MIN_NOTIFICATION_MS,
  LINES_PER_SECOND_PER_LEVEL,
  MAX_SPEED_LEVEL,
  SPEED_NUDGE_BIG_STEP,
  SPEED_NUDGE_STEP,
  FONT_SIZE_STEP,
  MAX_MARGIN,
  MAX_TEXT_WIDTH,
  MIN_TEXT_WIDTH,
  MAX_FONT_SIZE,
  MIN_FONT_SIZE,
  RING_MAX_LINES_PER_SECOND,
  isNotificationColor,
  type Command,
  type CoreState,
  type FollowView,
  type NotificationColor,
  type Mode,
  type OpenInMode,
  type Theme,
  type Script,
} from './types';
import { createMemoryLibraryStorage, type LibraryStorage, type StoredScript } from './library';
import { createMemoryPresetStore, type PresetStore } from './presets';
import {
  defaultAppearance,
  READING_LINE_MAX_Y,
  READING_LINE_MIN_Y,
  type Appearance,
} from './types';
import { colorLineRange, editLineText, remapPosition } from './editing';
import { MAX_RECENT_COLORS, DEFAULT_RECENT_COLORS, isHexColor, moveColorToFront } from './palette';
import { changedSpan, sanitizeLines } from './scriptLines';
import { contrastRatio, MIN_CONTRAST, readableTextOn } from './readableColor';
import { lineText } from './richScript';
import { createMemorySessionStore, type SessionStore } from './session';

export interface CoreOptions {
  clock?: Clock;
  script?: Script;
  /** Lines per second. */
  speed?: number;
  /** Where the Script library is stored. Defaults to in-memory. */
  libraryStorage?: LibraryStorage;
  presetStore?: PresetStore;
  /** Where the last session is autosaved. Defaults to in-memory. */
  sessionStore?: SessionStore;
}

export interface Core {
  dispatch(command: Command): void;
  /** Current state, with position brought up to date from the clock. */
  getState(): CoreState;
  /** Where the Script is read and how fast it moves, in terms that do not depend on wrapping. */
  getFollowView(): FollowView;
  /** Called after every command that changes state. Returns an unsubscribe function. */
  subscribe(listener: (state: CoreState) => void): () => void;
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

/**
 * Text width and Margin describe the same column from two sides (each side's space is
 * `(100 - width) / 2`), so changing one carries the other with it: "Margin 0%" means no gap at the
 * sides. When a change gives both (a Preset, a restored session) both are kept as given.
 */
function linkedColumn(changes: Partial<Appearance>): Partial<Appearance> {
  const { margin, textWidth } = changes;
  if (margin !== undefined && textWidth === undefined) {
    const side = clamp(Number(margin), 0, MAX_MARGIN);
    return { ...changes, margin: side, textWidth: 100 - 2 * side };
  }
  if (textWidth !== undefined && margin === undefined) {
    const width = clamp(Number(textWidth), MIN_TEXT_WIDTH, MAX_TEXT_WIDTH);
    return { ...changes, textWidth: width, margin: (100 - width) / 2 };
  }
  return changes;
}

/** An appearance whose text is unreadable on its background gets black or white text instead. */
function readable(input: Appearance): Appearance {
  // Older files lack newer fields; a bad Reading line position falls back to the default.
  const y = Number(input.readingLineY);
  const a = {
    ...input,
    readingLineY: Number.isFinite(y)
      ? Math.max(READING_LINE_MIN_Y, Math.min(READING_LINE_MAX_Y, y))
      : defaultAppearance.readingLineY,
    readingLineColor: isHexColor(input.readingLineColor)
      ? input.readingLineColor
      : defaultAppearance.readingLineColor,
    progressColor: isHexColor(input.progressColor)
      ? input.progressColor
      : defaultAppearance.progressColor,
  };
  return contrastRatio(a.textColor, a.backgroundColor) >= MIN_CONTRAST
    ? a
    : { ...a, textColor: readableTextOn(a.backgroundColor) };
}

export function createCore(options: CoreOptions = {}): Core {
  const clock = options.clock ?? systemClock;
  let script = options.script ?? sampleScript;
  const storage = options.libraryStorage ?? createMemoryLibraryStorage();
  let stored = storage.readAll();
  let loadedScriptId: string | null = null;
  let nextId = stored.reduce((m, s) => Math.max(m, Number(s.id) || 0), 0) + 1;
  // Rounded to three decimals so repeated 0.1 nudges do not drift.
  const clampLevel = (l: number) =>
    Math.max(0, Math.min(MAX_SPEED_LEVEL, Math.round(l * 1000) / 1000));
  let speedLevel = clampLevel((options.speed ?? 3) / LINES_PER_SECOND_PER_LEVEL);
  let viewportLines = 10;

  const presetStore = options.presetStore ?? createMemoryPresetStore();
  let presets: Record<string, Appearance> = presetStore.load();
  let appearance: Appearance = { ...defaultAppearance };
  let activePreset: string | null = null;
  const minPosition = -LEAD_IN_LINES;
  /**
   * Position, speed and the viewport are in visual lines. A Script line is a paragraph and
   * may wrap, so `extents[i]` is how many visual lines Script line i occupies (as measured by
   * the Output; 1 until reported). Always the same length as `script.lines`.
   */
  let extents: number[] = script.lines.map(() => 1);
  let scriptRevision = 0;
  const totalVisual = () => extents.reduce((a, b) => a + b, 0);
  /** Furthest the Script scrolls: last visual line at the bottom of the Output. */
  const maxPosition = () => Math.max(minPosition, totalVisual() - viewportLines);
  /** Visual position -> fractional Script line index (identity inside the lead-in). */
  function toLineIndex(visual: number): number {
    if (visual <= 0) return visual;
    let cum = 0;
    for (let i = 0; i < extents.length; i++) {
      if (visual < cum + extents[i]) return i + (visual - cum) / extents[i];
      cum += extents[i];
    }
    return extents.length + (visual - cum);
  }
  /** Fractional Script line index -> visual position, using the current `extents`. */
  function toVisual(index: number): number {
    if (index <= 0) return index;
    const i = Math.floor(index);
    if (i >= extents.length) return totalVisual() + (index - extents.length);
    let cum = 0;
    for (let k = 0; k < i; k++) cum += extents[k];
    return cum + (index - i) * extents[i];
  }
  const clampPosition = (p: number) => Math.max(minPosition, Math.min(maxPosition(), p));

  let position = minPosition;
  let playStart = minPosition;
  let playing = false;
  /**
   * 1 forward, -1 reverse. While stopped it is the way the next click-to-play goes (`setDirection`);
   * pausing, reaching an end, a restart and loading a Script all put it back to forward.
   */
  let direction: 1 | -1 = 1;
  let ring = 0;
  let lastTick = clock.now();
  const sessionStore = options.sessionStore ?? createMemorySessionStore();
  let outputOn = false;
  let lastSave = clock.now();
  const SAVE_INTERVAL_MS = 1000;

  /**
   * Following a Master (ADR 0007). The Followed Script is never saved or put in the library, so
   * what the Slave had is kept in `prior`, which is also what `autosave` writes while following.
   */
  let following: { name: string; masterEditing: boolean } | null = null;
  let prior: {
    script: Script;
    loadedScriptId: string | null;
    extents: number[];
    position: number;
    playStart: number;
    speedLevel: number;
    mode: Mode;
  } | null = null;
  /** The Master's speed in Script lines per second (negative in reverse); 0 when it is not moving. */
  let followRate = 0;
  /**
   * While following, only how it looks, what the Output shows, Notifications and the follow
   * commands are accepted. Everything else moves or changes the Script, so it stays locked, and a
   * command added later is locked too until it is listed here.
   */
  const FOLLOWING_ALLOWED = new Set<Command['type']>([
    'setViewport',
    'setLineExtents',
    'pickColor',
    'setAppearance',
    'nudgeFontSize',
    'toggleMirror',
    'savePreset',
    'loadPreset',
    'deletePreset',
    'setOutput',
    'setTheme',
    'setRightColumnCollapsed',
    'setOpenInMode',
    'notify',
    'dismissNotification',
    'setNotificationDuration',
    'startFollowing',
    'followScript',
    'followState',
    'followFreeze',
    'stopFollowing',
  ]);
  const MAX_SCRIPT_NAME = 100;
  const MAX_MASTER_NAME = 40;
  /** A Script from the network: cleaned like editor input, with a usable name; null if it has no lines. */
  function cleanFollowed(raw: unknown): Script | null {
    const given = raw as Partial<Script> | null | undefined;
    if (!given || !Array.isArray(given.lines)) return null;
    const name = typeof given.name === 'string' ? given.name.trim().slice(0, MAX_SCRIPT_NAME) : '';
    return { name: name || 'Followed Script', lines: sanitizeLines(given.lines) };
  }

  let mode: Mode = 'edit';
  /** Never persisted: every launch and every mode change starts locked. */
  let unlocked = false;
  /**
   * Run mode locks everything that changes what the Talent reads (ADR 0003): editing the loaded
   * Script (editLine, setScriptLines, cutLines, colorRange) and the whole library (saveScript,
   * newScript, duplicateScript, loadScript, renameScript, deleteScript, deleteScripts), because loading,
   * renaming or deleting replaces or detaches the live Script and any library change could be
   * a step towards one. Unlocking allows only `liveFix`, one paragraph's text. Mode switches,
   * transport, appearance and Notifications are not Script changes and stay open.
   */
  const locked = () => mode === 'run';
  let theme: Theme = 'dark';
  let rightColumnCollapsed = false;
  let openInMode: OpenInMode = 'last';
  let notificationDurationMs = DEFAULT_NOTIFICATION_MS;
  const clampDuration = (ms: number) =>
    Math.max(MIN_NOTIFICATION_MS, Math.min(MAX_NOTIFICATION_MS, Math.round(ms)));
  /** Oldest first; each carries its own expiry. Never persisted, never logged. */
  let notifications: { id: number; text: string; color?: NotificationColor; expiresAt: number }[] =
    [];
  let nextNotificationId = 1;

  let recentColors: string[] = [...DEFAULT_RECENT_COLORS];

  const restored = sessionStore.load();
  if (restored) {
    const entry = restored.loadedScriptId
      ? stored.find((s) => s.id === restored.loadedScriptId)
      : undefined;
    if (restored.loadedScriptId === null || entry) {
      script = restored.script;
      extents = script.lines.map(() => 1);
      loadedScriptId = entry ? entry.id : null;
      position = clampPosition(restored.position);
      playStart = position;
    }
    speedLevel = clampLevel(restored.speedLevel);
    appearance = readable({ ...defaultAppearance, ...restored.appearance });
    activePreset =
      restored.activePreset && presets[restored.activePreset] ? restored.activePreset : null;
  }
  if (restored?.mode === 'edit' || restored?.mode === 'run') mode = restored.mode;
  if (restored?.theme === 'light') theme = 'light';
  if (restored?.openInMode === 'edit' || restored?.openInMode === 'run') {
    openInMode = restored.openInMode;
    mode = openInMode;
  }
  if (restored?.rightColumnCollapsed === true) rightColumnCollapsed = true;
  if (restored?.notificationDurationMs !== undefined) {
    notificationDurationMs = clampDuration(restored.notificationDurationMs);
  }

  if (restored?.recentColors) {
    recentColors = restored.recentColors
      .filter(isHexColor)
      .map((c) => c.toLowerCase())
      .slice(0, MAX_RECENT_COLORS);
  }

  function autosave(): void {
    lastSave = clock.now();
    // While following, the session is still the Slave's own: a restart without following must find
    // the Script, position, speed and mode it had, never the Master's.
    sessionStore.save({
      script: prior ? prior.script : script,
      loadedScriptId: prior ? prior.loadedScriptId : loadedScriptId,
      position: prior ? prior.position : position,
      speedLevel: prior ? prior.speedLevel : speedLevel,
      appearance,
      activePreset,
      mode: prior ? prior.mode : mode,
      theme,
      rightColumnCollapsed,
      openInMode,
      notificationDurationMs,
      recentColors,
    });
  }

  /** Replace `removed` lines at `at` with `added`, keeping the reading position on the same text. */
  function spliceLines(
    at: number,
    removed: number,
    added: Script['lines'],
    keepExtents = false,
  ): void {
    const lines = [...script.lines];
    lines.splice(at, removed, ...added);
    const remap = (p: number) => remapPosition(toLineIndex(p), at, removed, added.length);
    const nextPosition = remap(position);
    const nextPlayStart = remap(playStart);
    // New lines count as one visual line until the Output measures them.
    const nextExtents = [...extents];
    if (!keepExtents) nextExtents.splice(at, removed, ...added.map(() => 1));
    script = { ...script, lines };
    extents = nextExtents;
    scriptRevision++;
    position = clampPosition(toVisual(nextPosition));
    playStart = clampPosition(toVisual(nextPlayStart));
    const entry = loadedScriptId ? stored.find((s) => s.id === loadedScriptId) : undefined;
    if (entry) {
      const { lines: _old, ...rest } = entry;
      const updated = {
        ...rest,
        editedAt: clock.now(),
        text: lines.map(lineText).join('\n'),
        ...(lines.some((l) => typeof l !== 'string') && { lines }),
      };
      stored = stored.map((s) => (s.id === entry.id ? updated : s));
      storage.writeAll(stored);
    }
  }

  /** Make a library Script the loaded one: replaces the Script, back to the start, paused. */
  function loadStored(found: StoredScript): void {
    script = { name: found.name, lines: found.lines ?? found.text.split(/\r?\n/) };
    extents = script.lines.map(() => 1);
    scriptRevision++;
    loadedScriptId = found.id;
    position = minPosition;
    playStart = minPosition;
    playing = false;
    direction = 1;
  }

  const listeners = new Set<(state: CoreState) => void>();

  function tick(): void {
    const now = clock.now();
    if (following) {
      // Move through the Master's Script lines at its rate, in this Slave's own wrapping; each
      // `followState` puts it right again.
      if (playing && followRate !== 0) {
        position = clampPosition(
          toVisual(toLineIndex(position) + (followRate * (now - lastTick)) / 1000),
        );
        if (followRate > 0 ? position >= maxPosition() : position <= minPosition) {
          playing = false;
          direction = 1;
        }
      }
    } else if (playing || ring !== 0) {
      const rate =
        (playing ? direction * speedLevel * LINES_PER_SECOND_PER_LEVEL : 0) +
        ring * RING_MAX_LINES_PER_SECOND;
      position = clampPosition(position + ((now - lastTick) / 1000) * rate);
      // Playing stops at the end going forward, and at the start going back.
      if (playing && (direction > 0 ? position >= maxPosition() : position <= minPosition)) {
        playing = false;
        direction = 1;
      }
    }
    lastTick = now;
    notifications = notifications.filter((n) => n.expiresAt > now);
  }

  function snapshot(): CoreState {
    const range = maxPosition() - minPosition;
    const progress = range > 0 ? Math.min(1, Math.max(0, (position - minPosition) / range)) : 0;
    return {
      script,
      scriptRevision,
      position,
      progress,
      remainingLines: Math.max(0, maxPosition() - position),
      speed: speedLevel * LINES_PER_SECOND_PER_LEVEL,
      speedLevel,
      playing,
      direction: direction < 0 ? 'reverse' : 'forward',
      ringDeflection: ring,
      viewportLines,
      leadIn: LEAD_IN_LINES,
      library: stored.map(({ id, name, editedAt, source, lines, text }) => ({
        id,
        name,
        editedAt: editedAt ?? null,
        source: source ?? null,
        lineCount: (lines ?? text.split(/\r?\n/)).length,
      })),
      loadedScriptId,
      appearance: { ...appearance },
      presets: Object.keys(presets),
      activePreset,
      outputOn,
      mode,
      unlocked,
      theme,
      rightColumnCollapsed,
      openInMode,
      notifications: notifications
        .map(({ id, text, color }) => (color ? { id, text, color } : { id, text }))
        .reverse(),
      notificationDurationMs,
      recentColors: [...recentColors],
      following: following ? { ...following } : null,
    };
  }

  return {
    dispatch(command) {
      tick();
      // Following: the transport, the Script and the library are the Master's to move (see above).
      if (
        following &&
        !FOLLOWING_ALLOWED.has(command.type) &&
        !(command.type === 'setMode' && command.mode === 'run')
      ) {
        return;
      }
      switch (command.type) {
        case 'play': {
          const next = command.direction === 'reverse' ? -1 : 1;
          if (!playing) playStart = position;
          // Nothing to play past the end going forward, or past the start going back.
          playing = next > 0 ? position < maxPosition() : position > minPosition;
          direction = playing ? next : 1;
          break;
        }
        case 'pause':
          playing = false;
          direction = 1;
          break;
        case 'setDirection': {
          const next = command.direction === 'reverse' ? -1 : 1;
          if (!playing) {
            direction = next;
            break;
          }
          // Playing: turn round without stopping, unless there is nowhere to go that way.
          playing = next > 0 ? position < maxPosition() : position > minPosition;
          direction = playing ? next : 1;
          break;
        }
        case 'setSpeed':
          speedLevel = clampLevel(command.level);
          break;
        case 'nudgeSpeed':
          speedLevel = clampLevel(
            speedLevel +
              command.direction * (command.big ? SPEED_NUDGE_BIG_STEP : SPEED_NUDGE_STEP),
          );
          break;
        case 'adjustSpeed':
          if (!Number.isFinite(command.levels)) return;
          speedLevel = clampLevel(speedLevel + command.levels);
          break;
        case 'setViewport':
          viewportLines = Math.max(1, Math.round(command.lines));
          position = clampPosition(position);
          break;
        case 'setLineExtents': {
          if (command.revision !== scriptRevision) return;
          if (command.extents.length !== script.lines.length) return;
          const next = command.extents.map((e) => Math.max(1, Math.round(e) || 1));
          // Keep the reading position (and play start) on the same text under the new layout.
          const pos = toLineIndex(position);
          const start = toLineIndex(playStart);
          extents = next;
          position = clampPosition(toVisual(pos));
          playStart = clampPosition(toVisual(start));
          break;
        }
        case 'setRing':
          ring = Math.max(-1, Math.min(1, command.deflection || 0));
          break;
        case 'scrollBy':
          position = clampPosition(position + command.lines);
          break;
        case 'setProgress':
          if (!Number.isFinite(command.progress)) return;
          position = clampPosition(
            minPosition +
              Math.min(1, Math.max(0, command.progress)) * (maxPosition() - minPosition),
          );
          break;
        case 'jumpBack':
          position = clampPosition(position - (viewportLines - 1));
          break;
        case 'jumpForward':
          position = clampPosition(position + (viewportLines - 1));
          break;
        case 'returnToPlayStart':
          position = clampPosition(playStart);
          break;
        case 'saveScript':
          if (locked()) return;
          stored = [
            ...stored,
            {
              id: String(nextId++),
              name: command.name,
              text: command.text,
              editedAt: clock.now(),
              ...(command.lines && { lines: command.lines }),
              ...(command.source && {
                source: { ...command.source, importedAt: clock.now() },
              }),
            },
          ];
          storage.writeAll(stored);
          break;
        case 'newScript': {
          if (locked()) return;
          const entry = {
            id: String(nextId++),
            name: 'New Script',
            text: '',
            editedAt: clock.now(),
          };
          stored = [...stored, entry];
          storage.writeAll(stored);
          loadStored(entry);
          break;
        }
        case 'duplicateScript': {
          if (locked()) return;
          const original = stored.find((s) => s.id === command.id);
          if (!original) return;
          stored = [
            ...stored,
            {
              ...original,
              id: String(nextId++),
              name: `${original.name} copy`,
              editedAt: clock.now(),
            },
          ];
          storage.writeAll(stored);
          break;
        }
        case 'loadScript': {
          if (locked()) return;
          const found = stored.find((s) => s.id === command.id);
          if (!found) return;
          loadStored(found);
          break;
        }
        case 'renameScript':
          if (locked()) return;
          if (!stored.some((s) => s.id === command.id)) return;
          stored = stored.map((s) =>
            s.id === command.id ? { ...s, name: command.name, editedAt: clock.now() } : s,
          );
          storage.writeAll(stored);
          if (loadedScriptId === command.id) script = { ...script, name: command.name };
          break;
        case 'deleteScript':
          if (locked()) return;
          if (!stored.some((s) => s.id === command.id)) return;
          stored = stored.filter((s) => s.id !== command.id);
          storage.writeAll(stored);
          if (loadedScriptId === command.id) loadedScriptId = null;
          break;
        case 'deleteScripts': {
          if (locked()) return;
          const gone = new Set(command.ids);
          if (!stored.some((s) => gone.has(s.id))) return;
          stored = stored.filter((s) => !gone.has(s.id));
          storage.writeAll(stored);
          if (loadedScriptId !== null && gone.has(loadedScriptId)) loadedScriptId = null;
          break;
        }
        case 'editLine': {
          if (locked()) return;
          const old = script.lines[command.line];
          if (old === undefined) return;
          spliceLines(command.line, 1, editLineText(old, command.text));
          break;
        }
        case 'setScriptLines': {
          if (locked()) return;
          const span = changedSpan(script.lines, sanitizeLines(command.lines));
          if (span) spliceLines(span.at, span.removed, span.added);
          break;
        }
        case 'cutLines': {
          if (locked()) return;
          const from = Math.max(0, Math.floor(command.from));
          const count = Math.min(Math.floor(command.count), script.lines.length - from);
          if (!(count > 0)) return;
          spliceLines(from, count, []);
          break;
        }
        case 'colorRange': {
          if (locked()) return;
          const old = script.lines[command.line];
          if (old === undefined) return;
          if (command.color !== null && !isHexColor(command.color)) return;
          spliceLines(command.line, 1, [
            colorLineRange(old, command.start, command.end, command.color?.toLowerCase() ?? null),
          ]);
          break;
        }
        case 'pickColor':
          recentColors = moveColorToFront(recentColors, command.color);
          break;
        case 'setAppearance':
          appearance = readable({ ...appearance, ...linkedColumn(command.changes) });
          break;
        case 'nudgeFontSize':
          appearance = readable({
            ...appearance,
            fontSize: Math.min(
              MAX_FONT_SIZE,
              Math.max(MIN_FONT_SIZE, appearance.fontSize + command.direction * FONT_SIZE_STEP),
            ),
          });
          break;
        case 'toggleMirror':
          appearance = { ...appearance, mirror: !appearance.mirror };
          break;
        case 'savePreset': {
          const name = command.name.trim();
          if (!name) return;
          presets = { ...presets, [name]: { ...appearance } };
          activePreset = name;
          presetStore.save(presets);
          break;
        }
        case 'loadPreset':
          if (!presets[command.name]) return;
          appearance = readable({ ...defaultAppearance, ...presets[command.name] });
          activePreset = command.name;
          break;
        case 'setOutput':
          if (typeof command.on !== 'boolean') return;
          outputOn = command.on;
          break;
        case 'setMode':
          if (command.mode !== 'edit' && command.mode !== 'run') return;
          mode = command.mode;
          unlocked = false;
          break;
        case 'setUnlocked':
          if (typeof command.unlocked !== 'boolean') return;
          unlocked = mode === 'run' && command.unlocked;
          break;
        case 'liveFix': {
          if (!(mode === 'run' && unlocked)) return;
          const old = script.lines[command.line];
          if (old === undefined || typeof command.text !== 'string') return;
          const [fixed] = editLineText(old, command.text.replace(/\r?\n/g, ' '));
          if (fixed === undefined || lineText(fixed) === lineText(old)) return;
          // One paragraph in, one out, and its measured wrapping kept until the Output
          // measures again, so the reading position stays on the same spot.
          spliceLines(command.line, 1, [fixed], true);
          break;
        }
        case 'setTheme':
          if (command.theme !== 'dark' && command.theme !== 'light') return;
          theme = command.theme;
          break;
        case 'setRightColumnCollapsed':
          if (typeof command.collapsed !== 'boolean') return;
          rightColumnCollapsed = command.collapsed;
          break;
        case 'setOpenInMode':
          if (!['last', 'edit', 'run'].includes(command.openIn)) return;
          openInMode = command.openIn;
          break;
        case 'notify': {
          const text = command.text.trim();
          if (!text) return;
          if (
            command.durationMs !== undefined &&
            !(Number.isFinite(command.durationMs) && command.durationMs > 0)
          )
            return;
          const ms =
            command.durationMs !== undefined
              ? Math.min(command.durationMs, MAX_NOTIFICATION_MS)
              : notificationDurationMs;
          notifications = [
            ...notifications,
            {
              id: nextNotificationId++,
              text,
              ...(isNotificationColor(command.color) ? { color: command.color } : {}),
              expiresAt: clock.now() + ms,
            },
          ].slice(-MAX_NOTIFICATIONS);
          break;
        }
        case 'dismissNotification': {
          const target = command.id ?? notifications[notifications.length - 1]?.id;
          notifications = notifications.filter((n) => n.id !== target);
          break;
        }
        case 'startFollowing': {
          const followed = cleanFollowed(command.script);
          if (!followed) return;
          const master =
            typeof command.name === 'string'
              ? command.name.trim().slice(0, MAX_MASTER_NAME).trim()
              : '';
          if (!following) {
            prior = { script, loadedScriptId, extents, position, playStart, speedLevel, mode };
          }
          following = { name: master || 'Another NeoPrompter', masterEditing: false };
          script = followed;
          extents = script.lines.map(() => 1);
          scriptRevision++;
          loadedScriptId = null;
          mode = 'run';
          unlocked = false;
          position = minPosition;
          playStart = minPosition;
          playing = false;
          direction = 1;
          ring = 0;
          followRate = 0;
          break;
        }
        case 'followScript': {
          const followed = following && cleanFollowed(command.script);
          if (!followed) return;
          const index = toLineIndex(position);
          script = followed;
          extents = script.lines.map(() => 1);
          scriptRevision++;
          position = clampPosition(toVisual(index));
          playStart = minPosition;
          break;
        }
        case 'followState': {
          const next = command.state;
          if (!following || !next || (next.mode !== 'edit' && next.mode !== 'run')) return;
          const { line, fraction } = next.anchor ?? { line: Number.NaN, fraction: Number.NaN };
          if (!Number.isInteger(line) || line < 0 || !Number.isFinite(fraction)) return;
          if (!Number.isFinite(next.rate) || !Number.isFinite(next.speedLevel)) return;
          following = { ...following, masterEditing: next.mode === 'edit' };
          if (next.mode === 'edit') {
            // The Master is editing: hold what it last showed, until it is back in Run mode.
            playing = false;
            direction = 1;
            followRate = 0;
            break;
          }
          speedLevel = clampLevel(next.speedLevel);
          position = clampPosition(toVisual(line + fraction));
          followRate = next.rate;
          playing =
            next.playing === true &&
            next.rate !== 0 &&
            (next.rate > 0 ? position < maxPosition() : position > minPosition);
          direction = playing && next.direction === 'reverse' ? -1 : 1;
          break;
        }
        case 'followFreeze':
          if (!following) return;
          playing = false;
          direction = 1;
          followRate = 0;
          break;
        case 'stopFollowing': {
          if (!following || !prior) return;
          script = prior.script;
          loadedScriptId = prior.loadedScriptId;
          extents = prior.extents;
          scriptRevision++;
          position = clampPosition(prior.position);
          playStart = clampPosition(prior.playStart);
          speedLevel = prior.speedLevel;
          mode = prior.mode;
          unlocked = false;
          playing = false;
          direction = 1;
          ring = 0;
          followRate = 0;
          following = null;
          prior = null;
          break;
        }
        case 'setNotificationDuration':
          notificationDurationMs = clampDuration(command.ms);
          break;
        case 'deletePreset': {
          if (!presets[command.name]) return;
          const { [command.name]: _gone, ...rest } = presets;
          presets = rest;
          if (activePreset === command.name) activePreset = null;
          presetStore.save(presets);
          break;
        }
      }
      autosave();
      const state = snapshot();
      listeners.forEach((l) => l(state));
    },
    getState() {
      tick();
      if (playing && clock.now() - lastSave >= SAVE_INTERVAL_MS) autosave();
      return snapshot();
    },
    getFollowView() {
      tick();
      const index = toLineIndex(position);
      const inScript = index >= 0 && index < extents.length;
      const line = index < 0 ? 0 : Math.floor(index);
      // A Script line is `extents[line]` visual lines tall; the lead-in and the end have no wrapping.
      const height = inScript ? extents[line] : 1;
      return {
        revision: scriptRevision,
        mode,
        playing,
        direction: direction < 0 ? 'reverse' : 'forward',
        speedLevel,
        anchor: { line, fraction: index - line },
        rate: playing ? (direction * speedLevel * LINES_PER_SECOND_PER_LEVEL) / height : 0,
      };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
