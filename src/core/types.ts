/** A styled piece of text within a line. Fonts, sizes and spacing are never stored. */
export interface Run {
  text: string;
  bold?: boolean;
  italic?: boolean;
  /** Source color as `#rrggbb`, kept as-is. Absent means "use the Output text color". */
  color?: string;
}

/** One paragraph of a rich Script: styled runs plus an optional heading level (1 to 6). */
export interface RichLine {
  heading?: number;
  runs: Run[];
}

/** A Script line: a plain string (one unstyled run) or a RichLine. */
export type ScriptLine = string | RichLine;

import type { ImportSource } from './library';

/** A Script, as the core sees it. Plain-text Scripts are just all-string lines. */
export interface Script {
  name: string;
  lines: ScriptLine[];
}

/** The Operator view's two modes: preparing Scripts, and a live production. */
export type Mode = 'edit' | 'run';

/** The Operator view's color theme. */
export type Theme = 'dark' | 'light';

/** Which mode the app opens in: the one last used, or always Edit mode or Run mode. */
export type OpenInMode = 'last' | Mode;

/** Which way the Script is playing. It is always forward when it is not playing. */
export type Direction = 'forward' | 'reverse';

/**
 * Where a Master reads and how fast it moves: what it tells a Slave (`Core.getFollowView`) and
 * what a Slave's core takes (the `followState` command). The position is a Script line and how far
 * into it, not visual lines, so a Slave that wraps the text differently reads the same words. For
 * a position before the first line (the lead-in) `line` is 0 and `fraction` is negative.
 */
export interface FollowState {
  mode: Mode;
  playing: boolean;
  direction: Direction;
  speedLevel: number;
  anchor: { line: number; fraction: number };
  /** Script lines per second at the anchor, negative in reverse, 0 when not playing. */
  rate: number;
}

/** A Master's `FollowState` plus the revision of the Script it reads. */
export interface FollowView extends FollowState {
  /** Bumps whenever the Script's content changes; a Slave fetches the Script again on a new one. */
  revision: number;
}

/** Commands go in. Every input and surface (Operator view, shuttle, keyboard, API) uses these. */
export type Command =
  /** Plays forward unless `direction` says to play in reverse (Shift+Space). Playing again the other way turns round. */
  | { type: 'play'; direction?: Direction }
  | { type: 'pause' }
  /**
   * Choose the direction. Playing, it turns the Script round without stopping; stopped, it sets
   * the way the next Play from the mouse goes. Pausing puts it back to forward.
   */
  | { type: 'setDirection'; direction: 'forward' | 'reverse' }
  /** Speed level from 0 (stopped) to MAX_SPEED_LEVEL (fast); any value in between (continuous). */
  | { type: 'setSpeed'; level: number }
  /** Change the speed level by a small step, or a larger one when `big`. Clamped. */
  | { type: 'nudgeSpeed'; direction: 1 | -1; big: boolean }
  /** Change the speed level by `levels` (negative slows it down). Clamped. The mouse wheel uses it. */
  | { type: 'adjustSpeed'; levels: number }
  /** How many lines the Output shows (changes with font size, never with speed). */
  | { type: 'setViewport'; lines: number }
  /**
   * The Output's measurement of the Script: how many visual lines each Script line (a
   * paragraph that may wrap) occupies. `revision` is the `scriptRevision` the Output measured;
   * a stale measurement is ignored.
   */
  | { type: 'setLineExtents'; extents: number[]; revision: number }
  /** Spring-loaded ring deflection from -1 (full back) to 1 (full forward); 0 is released. */
  | { type: 'setRing'; deflection: number }
  /** Reposition by a number of lines (mouse and trackpad scrolling); negative goes back. */
  | { type: 'scrollBy'; lines: number }
  /** Go to a fraction (0 to 1) of the way through the Script; the Run mode scrollbar uses it. */
  | { type: 'setProgress'; progress: number }
  | { type: 'jumpBack' }
  | { type: 'jumpForward' }
  | { type: 'returnToPlayStart' }
  /** `text` is the plain-text form; `lines` (optional) carries the styled form. */
  | {
      type: 'saveScript';
      name: string;
      text: string;
      lines?: ScriptLine[];
      /** The file it came from, when it is an Import. The core stamps `importedAt`. */
      source?: Omit<ImportSource, 'importedAt'>;
    }
  | { type: 'loadScript'; id: string }
  | { type: 'renameScript'; id: string; name: string }
  | { type: 'deleteScript'; id: string }
  /** Delete several library Scripts at once; ids not in the library are ignored. */
  | { type: 'deleteScripts'; ids: string[] }
  /** Create an empty Script in the library and load it. */
  | { type: 'newScript' }
  /** Save a copy of a library Script under a new name ("<name> copy"); the copy is not loaded. */
  | { type: 'duplicateScript'; id: string }
  /** Minimal editing. Replace the text of one line (newlines split it); styling on unchanged text is kept. */
  | { type: 'editLine'; line: number; text: string }
  /**
   * The Script editor saving: replace the loaded Script's lines. Only text, bold, italic, a
   * `#rrggbb` color and heading levels are kept; fonts and sizes never are.
   */
  | { type: 'setScriptLines'; lines: ScriptLine[] }
  /** Remove `count` lines starting at `from`. */
  | { type: 'cutLines'; from: number; count: number }
  /** Color characters [start, end) of a line with any `#rrggbb` color; null clears it. */
  | { type: 'colorRange'; line: number; start: number; end: number; color: string | null }
  /** The Operator used a color (finished choosing it): it moves to the front of the recent colors. */
  | { type: 'pickColor'; color: string }
  | { type: 'setAppearance'; changes: Partial<Appearance> }
  /** One step bigger (1) or smaller (-1) Output text, within the font size limits. */
  | { type: 'nudgeFontSize'; direction: 1 | -1 }
  /** Deliberately a separate command so shuttle button mapping can exclude it. */
  | { type: 'toggleMirror' }
  | { type: 'savePreset'; name: string }
  | { type: 'loadPreset'; name: string }
  | { type: 'deletePreset'; name: string }
  /** Switch the one Output on or off. Off keeps the reading position. Never persisted. */
  | { type: 'setOutput'; on: boolean }
  /** Switch the Operator view between Edit mode and Run mode (persisted). Re-locks the Script. */
  | { type: 'setMode'; mode: Mode }
  /** Unlock (or re-lock) the Script in Run mode, to allow a live fix. Ignored in Edit mode. */
  | { type: 'setUnlocked'; unlocked: boolean }
  /**
   * A live fix: replace the text of one paragraph while Run mode is unlocked. It reaches the
   * Output at once and never moves the reading position. Newlines become spaces.
   */
  | { type: 'liveFix'; line: number; text: string }
  /** Choose the theme (persisted). */
  | { type: 'setTheme'; theme: Theme }
  /** Collapse or restore the right-hand column, in both modes (persisted). */
  | { type: 'setRightColumnCollapsed'; collapsed: boolean }
  /** Choose which mode the app opens in (persisted). */
  | { type: 'setOpenInMode'; openIn: OpenInMode }
  /**
   * Show a plain-text Notification banner in the Operator view (never the Output). Called by
   * the HTTP API from the main process. `durationMs` overrides the display time.
   */
  | { type: 'notify'; text: string; durationMs?: number; color?: NotificationColor }
  /** Dismiss the Notification with `id`, or the newest visible one when omitted. */
  | { type: 'dismissNotification'; id?: number }
  /** How long a Notification shows before it disappears on its own (persisted). */
  | { type: 'setNotificationDuration'; ms: number }
  /**
   * Start following a Master (ADR 0007): show its Script, held in Run mode and locked, without
   * saving it to the library. The Script and the Master's name come from the network, so both are
   * cleaned. Asked again while following, it follows the new Script and keeps what the Slave had.
   */
  | { type: 'startFollowing'; name: string; script: Script }
  /** The Master's Script changed: show the new one, on the same Script line. */
  | { type: 'followScript'; script: Script }
  /** Where the Master reads now, and whether and how fast it moves. */
  | { type: 'followState'; state: FollowState }
  /** The Master went quiet: stop moving, where the Slave is now, until a new `followState` arrives. */
  | { type: 'followFreeze' }
  /** Stop following: put back the Script, position, speed and mode the Slave had. */
  | { type: 'stopFollowing' };

/** Default, minimum and maximum Notification display time (ms), and how many stack at once. */
export const DEFAULT_NOTIFICATION_MS = 8000;
export const MIN_NOTIFICATION_MS = 1000;
export const MAX_NOTIFICATION_MS = 60000;
export const MAX_NOTIFICATIONS = 5;

/**
 * The fixed palette a Quick message (and the Notification it sends) can be colored from. `bg`
 * fills the banner or button; `fg` is the text color tuned to stay readable on it.
 */
export const NOTIFICATION_PALETTE = [
  { name: 'red', label: 'Red', bg: '#c62828', fg: '#ffffff' },
  { name: 'amber', label: 'Amber', bg: '#f5a623', fg: '#1a1200' },
  { name: 'green', label: 'Green', bg: '#2e7d32', fg: '#ffffff' },
  { name: 'blue', label: 'Blue', bg: '#1565c0', fg: '#ffffff' },
  { name: 'purple', label: 'Purple', bg: '#6a1b9a', fg: '#ffffff' },
  { name: 'gray', label: 'Gray', bg: '#546e7a', fg: '#ffffff' },
] as const;
export type NotificationColor = (typeof NOTIFICATION_PALETTE)[number]['name'];
export function isNotificationColor(value: unknown): value is NotificationColor {
  return NOTIFICATION_PALETTE.some((c) => c.name === value);
}

/** A plain-text Notification currently visible in the Operator view. */
export interface Notification {
  id: number;
  text: string;
  /** A palette color; absent for the neutral look. */
  color?: NotificationColor;
}

export const MAX_SPEED_LEVEL = 10;
/** Speed level change for one nudge (an arrow key), and for a nudge with Shift. */
/**
 * The text column's limits. Text width and Margin are one setting seen two ways: each side's
 * margin is (100 - width) / 2, so changing one moves the other (see `setAppearance`).
 */
export const MIN_TEXT_WIDTH = 30;
export const MAX_TEXT_WIDTH = 100;
export const MAX_MARGIN = (MAX_TEXT_WIDTH - MIN_TEXT_WIDTH) / 2;

/** Output font size limits and the step of a nudge (px). */
export const MIN_FONT_SIZE = 16;
export const MAX_FONT_SIZE = 160;
export const FONT_SIZE_STEP = 4;
export const SPEED_NUDGE_STEP = 0.1;
export const SPEED_NUDGE_BIG_STEP = 0.5;
/** Lines per second at full ring deflection. */
export const RING_MAX_LINES_PER_SECOND = 20;
/** Lines per second for each speed level step. */
export const LINES_PER_SECOND_PER_LEVEL = 0.5;
/** Blank lines before the first line of the Script. */
export const LEAD_IN_LINES = 4;

/** A Script listed in the library. */
export interface LibraryEntry {
  id: string;
  name: string;
  /** When it was last edited (clock milliseconds), or null if unknown. */
  editedAt: number | null;
  /** Where it came from; null for a Script made in the app (and older ones). */
  source: ImportSource | null;
  lineCount: number;
}

/** Appearance settings of the Output; a Preset is a named saved copy of these. */
export interface Appearance {
  /** px */
  fontSize: number;
  /** line-height multiplier */
  lineSpacing: number;
  /** Text width as percent of the Output width. */
  textWidth: number;
  /** Side margin as percent of the Output width. */
  margin: number;
  textColor: string;
  backgroundColor: string;
  /** Show the triangle Reading line. */
  readingLine: boolean;
  /**
   * The Reading line's vertical center as a fraction (0 to 1) of the Output stage's height. The
   * Operator drags it in the Live view; it never changes how the text scrolls.
   */
  readingLineY: number;
  /** The Reading line triangle's color (`#rrggbb`). Red unless the Operator chooses otherwise. */
  readingLineColor: string;
  /** The Progress bar's color along the bottom of the Output (`#rrggbb`). */
  progressColor: string;
  /** Flip the Output horizontally for beam-splitter glass. */
  mirror: boolean;
}

export const defaultAppearance: Appearance = {
  fontSize: 48,
  lineSpacing: 1.4,
  textWidth: 80,
  margin: 10,
  textColor: '#ffffff',
  backgroundColor: '#000000',
  readingLine: true,
  readingLineY: 0.25,
  readingLineColor: '#ff0000',
  progressColor: '#ff0000',
  mirror: false,
};

/** The Reading line triangle's size in stage px: large enough to find at a glance from a distance. */
export const READING_LINE_HEIGHT = 64;
export const READING_LINE_WIDTH = 56;
/** Keep all of the triangle inside the 1080px stage. */
export const READING_LINE_MIN_Y = READING_LINE_HEIGHT / 2 / 1080;
export const READING_LINE_MAX_Y = 1 - READING_LINE_HEIGHT / 2 / 1080;

/** State comes out. Operator view and Output are thin renderers of this. */
export interface CoreState {
  script: Script;
  /** Bumps whenever the Script's content changes (edit, cut, color, load); the Output re-renders on it. */
  scriptRevision: number;
  /** Reading position in visual lines (wrapped paragraphs count each line) from the top of the Script. */
  position: number;
  /** Fraction of the Script read, 0 to 1. Drives the Progress bar. */
  progress: number;
  /** Visual lines left to read, from the reading position to the end-of-Script stop. */
  remainingLines: number;
  /** Scroll speed in visual lines per second (independent of font size). */
  speed: number;
  /** Speed as a level, 0 (stopped) to MAX_SPEED_LEVEL. */
  speedLevel: number;
  playing: boolean;
  /** Which way it is playing: reverse (BACK) only while it plays back, forward (FWD) otherwise. */
  direction: Direction;
  /** Current ring deflection, -1 to 1; 0 when released. */
  ringDeflection: number;
  /** Visible Output height in lines. A Screen is this minus one. */
  viewportLines: number;
  /** Blank lines before the first line; the starting position is minus this. */
  leadIn: number;
  /** Saved Scripts, in the order they were saved. */
  library: LibraryEntry[];
  /** Id of the library Script currently loaded, or null (sample, or since deleted). */
  loadedScriptId: string | null;
  appearance: Appearance;
  /** Names of saved Presets. */
  presets: string[];
  activePreset: string | null;
  /** Whether the Output is switched on. Always Off at launch. */
  outputOn: boolean;
  /** Which mode the Operator view is in. */
  mode: Mode;
  /** Run mode only: whether the Script is unlocked for a live fix. Resets on every mode change. */
  unlocked: boolean;
  theme: Theme;
  /** Whether the right-hand column is collapsed. Shared by Edit mode and Run mode. */
  rightColumnCollapsed: boolean;
  /** Which mode the app opens in; `mode` above is the current one. */
  openInMode: OpenInMode;
  /** Visible Notifications, newest first. Operator view only; see `outputState`. */
  notifications: Notification[];
  /** Default Notification display time in ms. */
  notificationDurationMs: number;
  /** The ten most recently used text colors (`#rrggbb`), newest first. */
  recentColors: string[];
  /** The Master this NeoPrompter is following, or null. `masterEditing`: it is in Edit mode, so this one holds. */
  following: { name: string; masterEditing: boolean } | null;
}

/** What the Output may see: the core state without anything Operator-only (Notifications). */
export type OutputState = Omit<CoreState, 'notifications' | 'notificationDurationMs'>;

export function outputState(state: CoreState): OutputState {
  const { notifications: _n, notificationDurationMs: _d, ...rest } = state;
  return rest;
}
