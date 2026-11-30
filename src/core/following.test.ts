import { describe, expect, it } from 'vitest';
import { createCore } from './core';
import { createFakeClock } from './clock';
import { createMemoryLibraryStorage } from './library';
import { createMemorySessionStore } from './session';
import type { FollowState, Script } from './types';

/** What the Master sent: six Script lines, which this Slave wraps to 1, 3, 1, 1, 2 and 1 lines. */
const MASTER: Script = {
  name: 'Sermon',
  lines: ['One', 'Two', 'Three', 'Four', 'Five', 'Six'],
};
const WRAPPED = [1, 3, 1, 1, 2, 1]; // starts at visual 0, 1, 4, 5, 6, 8 (9 in all)

function setup() {
  const clock = createFakeClock();
  const sessionStore = createMemorySessionStore();
  const libraryStorage = createMemoryLibraryStorage();
  const core = createCore({
    clock,
    sessionStore,
    libraryStorage,
    script: { name: 'Mine', lines: ['a', 'b', 'c', 'd'] },
    speed: 1,
  });
  core.dispatch({ type: 'setViewport', lines: 4 });
  core.dispatch({ type: 'saveScript', name: 'Mine', text: 'a\nb\nc\nd' });
  const id = core.getState().library[0].id;
  core.dispatch({ type: 'loadScript', id });
  const report = (extents: number[]) =>
    core.dispatch({ type: 'setLineExtents', extents, revision: core.getState().scriptRevision });
  const follow = (script: Script = MASTER, name = 'FOH Mac') =>
    core.dispatch({ type: 'startFollowing', name, script });
  /** A Master state; the defaults are a Master in Run mode, stopped, at the top of the first line. */
  const master = (over: Partial<FollowState> = {}) =>
    core.dispatch({
      type: 'followState',
      state: {
        mode: 'run',
        playing: false,
        direction: 'forward',
        speedLevel: 2,
        anchor: { line: 0, fraction: 0 },
        rate: 0,
        ...over,
      },
    });
  return { clock, sessionStore, libraryStorage, core, id, report, follow, master };
}

describe('following: start and stop', () => {
  it('shows the Followed Script, held in Run mode, and says who is followed', () => {
    const { core, follow } = setup();
    follow();
    const s = core.getState();
    expect(s.script.name).toBe('Sermon');
    expect(s.script.lines).toEqual(MASTER.lines);
    expect(s.mode).toBe('run');
    expect(s.unlocked).toBe(false);
    expect(s.following).toEqual({ name: 'FOH Mac', masterEditing: false });
  });

  it('is not following until asked', () => {
    expect(setup().core.getState().following).toBeNull();
  });

  it('keeps the Followed Script out of the library, and the library as it was', () => {
    const { core, follow } = setup();
    const library = core.getState().library;
    follow();
    expect(core.getState().library).toEqual(library);
    expect(core.getState().loadedScriptId).toBeNull();
  });

  it('bumps the Script revision, so the Output draws the new text', () => {
    const { core, follow } = setup();
    const before = core.getState().scriptRevision;
    follow();
    expect(core.getState().scriptRevision).toBeGreaterThan(before);
  });

  it('starts at the top, paused, whatever the Slave was doing', () => {
    const { core, follow } = setup();
    core.dispatch({ type: 'play' });
    core.dispatch({ type: 'scrollBy', lines: 6 });
    follow();
    expect(core.getState()).toMatchObject({ playing: false, position: -4, direction: 'forward' });
  });

  it('puts back the Script, position, speed and mode the Slave had', () => {
    const { core, id, follow, master } = setup();
    core.dispatch({ type: 'scrollBy', lines: 6 });
    core.dispatch({ type: 'setSpeed', level: 3 });
    const before = core.getState();
    follow();
    master({ speedLevel: 7, playing: true, anchor: { line: 2, fraction: 0 }, rate: 1 });
    expect(core.getState().speedLevel).toBe(7); // the Master's speed, while following
    core.dispatch({ type: 'stopFollowing' });
    const after = core.getState();
    expect(after.script).toEqual(before.script);
    expect(after.loadedScriptId).toBe(id);
    expect(after.position).toBe(before.position);
    expect(after.speedLevel).toBe(3);
    expect(after.mode).toBe('edit');
    expect(after.playing).toBe(false);
    expect(after.following).toBeNull();
  });

  it('comes back to the same text, even though the Followed Script was measured meanwhile', () => {
    const { core, report, follow } = setup();
    report([1, 3, 1, 1]); // 'Mine' as the Output measured it
    core.dispatch({ type: 'scrollBy', lines: 4 + 2 }); // visual 2, inside the tall line
    follow();
    report([2, 2, 2, 2, 2, 2]);
    core.dispatch({ type: 'stopFollowing' });
    expect(core.getState().position).toBe(2);
    report([1, 3, 1, 1]);
    expect(core.getState().position).toBeCloseTo(2); // the re-measure goes through a line fraction
  });

  it('bumps the revision again when it stops, so the Output draws the Slave’s own Script', () => {
    const { core, follow } = setup();
    follow();
    const during = core.getState().scriptRevision;
    core.dispatch({ type: 'stopFollowing' });
    expect(core.getState().scriptRevision).toBeGreaterThan(during);
  });

  it('keeps what the Slave had when asked to follow another Master while following', () => {
    const { core, follow } = setup();
    follow(MASTER, 'FOH Mac');
    follow({ name: 'Other', lines: ['x', 'y'] }, 'Lobby');
    expect(core.getState().script.name).toBe('Other');
    expect(core.getState().following?.name).toBe('Lobby');
    core.dispatch({ type: 'stopFollowing' });
    expect(core.getState().script.name).toBe('Mine');
  });

  it('does nothing when told to stop and it is not following', () => {
    const { core } = setup();
    const before = core.getState();
    core.dispatch({ type: 'stopFollowing' });
    expect(core.getState()).toEqual(before);
  });

  it('leaves the Slave’s own Appearance and Output switch alone', () => {
    const { core, follow } = setup();
    core.dispatch({ type: 'setAppearance', changes: { fontSize: 90 } });
    core.dispatch({ type: 'setOutput', on: true });
    const appearance = core.getState().appearance;
    follow();
    expect(core.getState().appearance).toEqual(appearance);
    expect(core.getState().outputOn).toBe(true);
    core.dispatch({ type: 'stopFollowing' });
    expect(core.getState().appearance).toEqual(appearance);
    expect(core.getState().outputOn).toBe(true);
  });
});

describe('following: position and movement', () => {
  function following() {
    const s = setup();
    s.follow();
    s.report(WRAPPED);
    return s;
  }

  it('turns where the Master reads into this Slave’s own wrapping', () => {
    const { core, master } = following();
    master({ anchor: { line: 1, fraction: 1 / 3 } }); // a third of the way into a 3 line paragraph
    expect(core.getState().position).toBeCloseTo(2);
    master({ anchor: { line: 2, fraction: 0 } });
    expect(core.getState().position).toBe(4);
  });

  it('works in the lead-in, before the first line', () => {
    const { core, master } = following();
    master({ anchor: { line: 0, fraction: -4 } });
    expect(core.getState().position).toBe(-4);
  });

  it('reads a line as one visual line until the Output has measured it', () => {
    const s = setup();
    s.follow();
    s.master({ anchor: { line: 1, fraction: 0.5 } });
    expect(s.core.getState().position).toBeCloseTo(1.5);
  });

  it('moves at the Master’s rate in Script lines, on this Slave’s clock', () => {
    const { core, clock, master } = following();
    master({ playing: true, anchor: { line: 0, fraction: 0 }, rate: 1 });
    expect(core.getState().playing).toBe(true);
    clock.advance(1000);
    expect(core.getState().position).toBeCloseTo(1); // line 1 starts at visual 1
    clock.advance(1000);
    expect(core.getState().position).toBeCloseTo(4); // line 2 starts at visual 4
  });

  it('moves back at a negative rate, and says it is going back', () => {
    const { core, clock, master } = following();
    master({ playing: true, direction: 'reverse', anchor: { line: 2, fraction: 0 }, rate: -1 });
    expect(core.getState()).toMatchObject({ playing: true, direction: 'reverse' });
    clock.advance(1000);
    expect(core.getState().position).toBeCloseTo(1);
  });

  it('stops at the end of the Script, as this Slave’s Output sees it', () => {
    const { core, clock, master } = following();
    master({ playing: true, rate: 5 });
    clock.advance(10_000);
    expect(core.getState()).toMatchObject({ position: 9 - 4, playing: false });
  });

  it('stops at the start when going back', () => {
    const { core, clock, master } = following();
    master({ playing: true, direction: 'reverse', anchor: { line: 0, fraction: 0 }, rate: -1 });
    clock.advance(10_000);
    expect(core.getState()).toMatchObject({ position: -4, playing: false });
  });

  it('does not start playing at the end of the Script', () => {
    const { core, master } = following();
    master({ playing: true, anchor: { line: 5, fraction: 0.9 }, rate: 1 });
    expect(core.getState().playing).toBe(false);
  });

  it('pauses when the Master pauses, and stays put', () => {
    const { core, clock, master } = following();
    master({ playing: true, rate: 1 });
    clock.advance(1000);
    master({ playing: false, anchor: { line: 1, fraction: 0 }, rate: 0 });
    clock.advance(5000);
    expect(core.getState()).toMatchObject({ playing: false, position: 1 });
  });

  it('is put right by each new state, not left to drift', () => {
    const { core, clock, master } = following();
    master({ playing: true, rate: 1 });
    clock.advance(1000);
    master({ playing: true, anchor: { line: 2, fraction: 0 }, rate: 1 });
    expect(core.getState().position).toBe(4);
  });

  it('shows the Master’s speed level', () => {
    const { core, master } = following();
    master({ speedLevel: 3.5 });
    expect(core.getState().speedLevel).toBe(3.5);
  });

  it('holds where it was while the Master is in Edit mode, and says so', () => {
    const { core, clock, master } = following();
    master({ playing: true, anchor: { line: 2, fraction: 0 }, rate: 1 });
    master({ mode: 'edit', playing: true, anchor: { line: 0, fraction: 0 }, rate: 1 });
    clock.advance(3000);
    expect(core.getState()).toMatchObject({
      position: 4,
      playing: false,
      following: { name: 'FOH Mac', masterEditing: true },
    });
  });

  it('carries on from where the Master is when it is back in Run mode', () => {
    const { core, master } = following();
    master({ mode: 'edit' });
    master({ mode: 'run', anchor: { line: 3, fraction: 0 } });
    expect(core.getState()).toMatchObject({
      position: 5,
      following: { name: 'FOH Mac', masterEditing: false },
    });
  });

  it('stops where it is when the Master goes quiet, instead of running on at the last rate', () => {
    const { core, clock, master } = following();
    master({ playing: true, rate: 1 });
    clock.advance(1000);
    core.dispatch({ type: 'followFreeze' });
    const held = core.getState();
    clock.advance(5000);
    expect(core.getState()).toMatchObject({
      position: held.position,
      playing: false,
      direction: 'forward',
      following: { name: 'FOH Mac', masterEditing: false },
    });
    expect(held.position).toBeCloseTo(1);
  });

  it('carries on from a new state after being held', () => {
    const { core, clock, master } = following();
    master({ playing: true, rate: 1 });
    core.dispatch({ type: 'followFreeze' });
    master({ playing: true, anchor: { line: 2, fraction: 0 }, rate: 1 });
    clock.advance(1000);
    expect(core.getState().position).toBeGreaterThan(4);
  });

  it('keeps the same Script line when the Master’s Script changes', () => {
    const { core, master, report } = following();
    master({ anchor: { line: 2, fraction: 0 } });
    const before = core.getState().scriptRevision;
    core.dispatch({
      type: 'followScript',
      script: { name: 'Sermon', lines: ['One', 'Two!', 'Three', 'Four', 'Five', 'Six'] },
    });
    expect(core.getState().script.lines[1]).toBe('Two!');
    expect(core.getState().scriptRevision).toBeGreaterThan(before);
    expect(core.getState().position).toBe(2); // line 2 of lines not yet measured
    report(WRAPPED);
    expect(core.getState().position).toBe(4); // still the start of line 2
  });

  it('stays inside a shorter Script', () => {
    const { core, master } = following();
    master({ anchor: { line: 5, fraction: 0 } });
    core.dispatch({ type: 'followScript', script: { name: 'Short', lines: ['a', 'b'] } });
    const s = core.getState();
    expect(s.position).toBeGreaterThanOrEqual(-4); // the lead-in
    expect(s.position).toBeLessThanOrEqual(-2); // two lines, a viewport of four
  });

  it('ignores a state that makes no sense', () => {
    const { core, master } = following();
    master({ anchor: { line: 2, fraction: 0 } });
    const before = core.getState();
    master({ anchor: { line: Number.NaN, fraction: 0 } });
    master({ anchor: { line: -1, fraction: 0 } });
    master({ anchor: { line: 1.5, fraction: 0 } });
    master({ anchor: { line: 1, fraction: Number.POSITIVE_INFINITY } });
    master({ playing: true, rate: Number.NaN });
    master({ speedLevel: Number.NaN });
    expect(core.getState().position).toBe(before.position);
    expect(core.getState().playing).toBe(before.playing);
  });

  it('ignores states and Scripts from a Master when it is not following', () => {
    const { core, master } = setup();
    const before = core.getState();
    core.dispatch({ type: 'followFreeze' });
    master({ anchor: { line: 2, fraction: 0 }, playing: true, rate: 1 });
    core.dispatch({ type: 'followScript', script: MASTER });
    expect(core.getState()).toEqual(before);
  });
});

describe('following: the Slave’s own session', () => {
  it('never saves the Followed Script as the Slave’s own', () => {
    const { core, sessionStore, id, follow, master, clock } = setup();
    core.dispatch({ type: 'scrollBy', lines: 6 });
    core.dispatch({ type: 'setSpeed', level: 3 });
    const own = core.getState();
    follow();
    master({ playing: true, anchor: { line: 3, fraction: 0 }, rate: 1, speedLevel: 5 });
    core.dispatch({ type: 'setAppearance', changes: { fontSize: 80 } }); // any command autosaves
    clock.advance(5000);
    core.getState(); // a playing core also saves on a timer
    const saved = sessionStore.load()!;
    expect(saved.script.name).toBe('Mine');
    expect(saved.loadedScriptId).toBe(id);
    expect(saved.position).toBe(own.position);
    expect(saved.speedLevel).toBe(3);
    expect(saved.mode).toBe('edit');
    expect(saved.appearance.fontSize).toBe(80); // but a change of look is saved
  });

  it('is back to the Slave’s own Script after a crash while following', () => {
    const { core, sessionStore, libraryStorage, id, follow, master, clock } = setup();
    follow();
    master({ playing: true, rate: 1 });
    clock.advance(3000);
    core.dispatch({ type: 'setTheme', theme: 'light' });
    const restarted = createCore({ clock: createFakeClock(), sessionStore, libraryStorage });
    const s = restarted.getState();
    expect(s.script.name).toBe('Mine');
    expect(s.loadedScriptId).toBe(id);
    expect(s.following).toBeNull();
    expect(s.mode).toBe('edit');
  });

  it('is what following saves and restores when it resumes after a restart', () => {
    const { core, sessionStore, libraryStorage, id, follow } = setup();
    follow();
    core.dispatch({ type: 'setTheme', theme: 'light' });
    const restarted = createCore({ clock: createFakeClock(), sessionStore, libraryStorage });
    restarted.dispatch({ type: 'startFollowing', name: 'FOH Mac', script: MASTER });
    restarted.dispatch({ type: 'stopFollowing' });
    expect(restarted.getState()).toMatchObject({ loadedScriptId: id, following: null });
    expect(restarted.getState().script.name).toBe('Mine');
  });
});

describe('following: a Script from the network', () => {
  it('keeps only text, bold, italic, color and heading, like the editor', () => {
    const { core, follow } = setup();
    follow({
      name: 'Sermon',
      lines: [
        {
          heading: 9,
          runs: [{ text: 'x', bold: true, fontSize: 99, font: 'Comic Sans', color: 'red' }],
        },
        { heading: 2, runs: [{ text: 'y', italic: true, color: '#00ff00' }] },
      ] as never,
    });
    expect(core.getState().script.lines).toEqual([
      { runs: [{ text: 'x', bold: true }] },
      { heading: 2, runs: [{ text: 'y', italic: true, color: '#00ff00' }] },
    ]);
  });

  it('turns an empty Script into one empty line', () => {
    const { core, follow } = setup();
    follow({ name: 'Empty', lines: [] });
    expect(core.getState().script.lines).toEqual(['']);
  });

  it('gives a Script without a usable name a plain one, and keeps names short', () => {
    const { core, follow } = setup();
    follow({ name: 42 as never, lines: ['a'] });
    expect(core.getState().script.name).toBe('Followed Script');
    follow({ name: 'x'.repeat(500), lines: ['a'] });
    expect(core.getState().script.name).toHaveLength(100);
  });

  it('does not start following when there are no lines to show', () => {
    const { core } = setup();
    core.dispatch({ type: 'startFollowing', name: 'FOH Mac', script: { name: 'x' } as never });
    core.dispatch({ type: 'startFollowing', name: 'FOH Mac', script: null as never });
    expect(core.getState().following).toBeNull();
    expect(core.getState().script.name).toBe('Mine');
  });

  it('gives the Master a plain name when it has none, and keeps it short', () => {
    const { core } = setup();
    core.dispatch({ type: 'startFollowing', name: '  ', script: MASTER });
    expect(core.getState().following?.name).toBe('Another NeoPrompter');
    core.dispatch({ type: 'startFollowing', name: 'y'.repeat(300), script: MASTER });
    expect(core.getState().following?.name).toHaveLength(40);
  });
});
