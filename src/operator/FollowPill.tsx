import type { FollowClientView } from '../follow';

/**
 * The Button bar's note while this NeoPrompter follows a Master: whom, and how it is going, with a
 * way to stop. Nothing while it does not follow.
 */
export function FollowPill({
  view,
  masterEditing,
  onStop,
}: {
  view: FollowClientView;
  /** The Master is in Edit mode, so this one holds where it was. */
  masterEditing: boolean;
  onStop: () => void;
}) {
  if (view.status === 'idle' || !view.master) return null;
  const name = view.master.name;
  const looking = view.status === 'lost' && (view.reason ?? '').startsWith('Looking for');
  const text =
    view.status === 'connecting'
      ? `Following ${name}…`
      : view.status === 'following'
        ? masterEditing
          ? `Following ${name} · ${name} is editing`
          : `Following ${name}`
        : view.status === 'refused'
          ? `Can't follow ${name}: ${view.reason ?? 'it was refused'}`
          : looking
            ? (view.reason as string)
            : `Lost ${name} · looking for it`;
  return (
    <span
      className="follow-pill"
      data-testid="follow-pill"
      data-status={view.status}
      role="status"
      title={`${text}. The transport, the speed and scrolling are ${name}'s while you follow it.`}
    >
      <span>{text}</span>
      <button type="button" onClick={onStop}>
        {view.status === 'refused' ? 'Dismiss' : 'Stop following'}
      </button>
    </span>
  );
}

/** Asks before leaving Run mode for Edit mode, which ends following. */
export function ConfirmStopFollowing({
  name,
  onStop,
  onStay,
}: {
  name: string;
  onStop: () => void;
  onStay: () => void;
}) {
  return (
    <div className="follow-dialog-backdrop">
      <div
        className="follow-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Stop following?"
        onKeyDown={(e) => e.key === 'Escape' && onStay()}
      >
        <p>
          <b>Stop following {name} and go to Edit mode?</b>
        </p>
        <p>Your own Script comes back, and it can be edited again.</p>
        <div className="follow-dialog-buttons">
          <button type="button" onClick={onStop}>
            Stop following
          </button>
          <button type="button" autoFocus onClick={onStay}>
            Stay in Run mode
          </button>
        </div>
      </div>
    </div>
  );
}
