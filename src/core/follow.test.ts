import { describe, expect, it } from 'vitest';
import { createCore } from './core';
import { createFakeClock } from './clock';

/**
 * What a Master tells a Slave: where it reads (a Script line and how far into it, so the Slave's
 * own wrapping does not matter) and how fast it moves through the Script. 6 Script lines; the
 * Output reports line 1 wrapping to 3 visual lines and line 4 to 2 (starts at 0, 1, 4, 5, 6, 8).
 */
function setup(speed = 1) {
  const clock = createFakeClock();
  const lines = Array.from({ length: 6 }, (_, i) => `para ${i}`);
  const core = createCore({ clock, script: { name: 'Sermon', lines }, speed });
  core.dispatch({ type: 'setViewport', lines: 4 });
  core.dispatch({
    type: 'setLineExtents',
    extents: [1, 3, 1, 1, 2, 1],
    revision: core.getState().scriptRevision,
  });
  /** Moves the reading position to a visual position (0 is the first Script line). */
  const goTo = (visual: number) =>
    core.dispatch({ type: 'scrollBy', lines: visual - core.getState().position });
  return { clock, core, goTo };
}

describe('the Master view of the core', () => {
  it('starts in the lead-in, before the first line, and not moving', () => {
    const { core } = setup();
    expect(core.getFollowView()).toMatchObject({
      anchor: { line: 0, fraction: -4 },
      playing: false,
      rate: 0,
      direction: 'forward',
    });
  });

  it('says how far into a wrapped Script line the reading position is', () => {
    const { core, goTo } = setup();
    goTo(2); // one visual line into line 1, which is 3 visual lines tall
    const { anchor } = core.getFollowView();
    expect(anchor.line).toBe(1);
    expect(anchor.fraction).toBeCloseTo(1 / 3);
  });

  it('is exactly on a line when the position is at the start of it', () => {
    const { core, goTo } = setup();
    goTo(5);
    expect(core.getFollowView().anchor).toEqual({ line: 3, fraction: 0 });
  });

  it('moves through a tall line more slowly, in Script lines per second', () => {
    const { core, goTo } = setup(1); // 1 visual line per second
    core.dispatch({ type: 'play' });
    goTo(0.5);
    expect(core.getFollowView().rate).toBeCloseTo(1); // line 0 is 1 visual line tall
    goTo(2);
    expect(core.getFollowView().rate).toBeCloseTo(1 / 3); // line 1 is 3 tall
  });

  it('moves at the speed through the lead-in, which has no wrapping', () => {
    const { core } = setup(1);
    core.dispatch({ type: 'play' });
    expect(core.getFollowView().rate).toBeCloseTo(1);
  });

  it('goes backwards, with a negative rate, when playing in reverse', () => {
    const { core, goTo } = setup(1);
    goTo(2);
    core.dispatch({ type: 'play', direction: 'reverse' });
    expect(core.getFollowView()).toMatchObject({ direction: 'reverse', playing: true });
    expect(core.getFollowView().rate).toBeCloseTo(-1 / 3);
  });

  it('has no rate when not playing', () => {
    const { core, goTo } = setup(1);
    goTo(2);
    expect(core.getFollowView().rate).toBe(0);
  });

  it('follows the clock while playing, and stops at the end of the Script', () => {
    const { core, clock } = setup(1);
    core.dispatch({ type: 'setSpeed', level: 10 });
    core.dispatch({ type: 'play' });
    clock.advance(60_000);
    expect(core.getFollowView()).toMatchObject({
      playing: false,
      rate: 0,
      anchor: { line: 3, fraction: 0 }, // the last visual line is at the bottom of the viewport
    });
  });

  it('reports the speed level, the mode and the Script revision', () => {
    const { core } = setup();
    const before = core.getFollowView();
    expect(before.speedLevel).toBe(core.getState().speedLevel);
    expect(before.revision).toBe(core.getState().scriptRevision);
    core.dispatch({ type: 'setMode', mode: 'run' });
    expect(core.getFollowView().mode).toBe('run');
    core.dispatch({ type: 'setMode', mode: 'edit' });
    core.dispatch({ type: 'editLine', line: 0, text: 'changed' });
    expect(core.getFollowView().revision).toBeGreaterThan(before.revision);
  });
});
