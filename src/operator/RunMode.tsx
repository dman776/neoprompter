import type { CoreState } from '../core';
import { LiveView } from './LiveView';
import { ScriptLock } from './ScriptLock';
import { SpeedMeter } from './Speed';
import { StatusPanel } from './StatusPanel';
import { TextPanel } from './TextPanel';
import { FollowPanel } from './FollowPanel';
import { Transport } from './Transport';
import { useKeyBindings } from './useKeyBindings';
import { useApiView, useOutputView, type CoreBridge } from './useCoreState';

/**
 * Run mode: the large Live view with the short transport under it, the speed meter on the left
 * (also the mouse control for speed), and the right-hand column. The `data-slot` box in the
 * right-hand column is where the Script lock goes.
 */
export function RunMode({
  state,
  bridge,
  outputBlocked,
  columnCollapsed,
}: {
  state: CoreState;
  bridge: CoreBridge;
  outputBlocked: boolean;
  /** The right-hand column is hidden, so the Live view takes the full width. */
  columnCollapsed: boolean;
}) {
  const outputView = useOutputView(bridge);
  const apiView = useApiView(bridge);
  useKeyBindings(state, bridge);
  // Following a Master: the transport, the speed and the scrolling are its, so they go inactive.
  const held = state.following !== null;
  return (
    <div className="run" data-collapsed={columnCollapsed ? 'true' : undefined}>
      <div className="run-slot run-slot-meter" data-slot="speed-meter" inert={held}>
        <SpeedMeter state={state} dispatch={bridge.dispatch} />
      </div>
      <div className="run-center">
        <div className="run-bezel">
          <LiveView
            state={state}
            dispatch={bridge.dispatch}
            outputShowing={state.outputOn && !outputBlocked}
            scrollbar={!held}
          />
        </div>
        <Transport
          state={state}
          dispatch={bridge.dispatch}
          held={held}
          // Shown by the stylesheet when the right-hand column is collapsed or does not fit.
          lock={
            <ScriptLock
              compact
              unlocked={state.unlocked}
              onChange={(unlocked) => bridge.dispatch({ type: 'setUnlocked', unlocked })}
            />
          }
        />
      </div>
      {!columnCollapsed && (
        <aside className="run-side">
          <div className="run-slot" data-slot="script-lock" inert={held}>
            <ScriptLock
              unlocked={state.unlocked}
              onChange={(unlocked) => bridge.dispatch({ type: 'setUnlocked', unlocked })}
            />
          </div>
          <StatusPanel state={state} outputView={outputView} apiView={apiView} />
          <TextPanel state={state} dispatch={bridge.dispatch} />
          <FollowPanel bridge={bridge} />
        </aside>
      )}
    </div>
  );
}
