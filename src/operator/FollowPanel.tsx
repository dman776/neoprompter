import { useEffect, useRef, useState } from 'react';
import type { PeerView } from '../discovery';
import { followText } from './followText';
import { Button } from './ui/Button';
import { Panel } from './ui/Panel';
import { useFollowView, usePeersView, type CoreBridge } from './useCoreState';

/**
 * Run mode's list of Masters to follow, under the Text box: every other NeoPrompter on the network
 * that is sharing, with a Follow button, so the Operator can pick one at a glance. It is there
 * only while there is a Master to follow, or while following (or trying to), so there is always a
 * way to stop. The access token is asked for here the first time a Master needs it.
 */
export function FollowPanel({ bridge }: { bridge: CoreBridge }) {
  const peers = usePeersView(bridge);
  const follow = useFollowView(bridge);
  /** The Master whose token is being asked for, and why (null for the first ask). */
  const [asking, setAsking] = useState<{ id: string; message: string | null } | null>(null);
  const [token, setToken] = useState('');
  /** Why following could not start, when a token would not help. */
  const [problem, setProblem] = useState<string | null>(null);

  const masters = (peers?.peers ?? []).filter((p) => p.followable);
  const active = follow.status !== 'idle' && follow.master !== null;
  if (masters.length === 0 && !active) return null;

  const followed = (id: string) =>
    follow.master?.id === id && follow.status !== 'idle' && follow.status !== 'refused';
  const start = async (master: PeerView, given?: string) => {
    setProblem(null);
    const answer = await bridge.startFollowing?.(
      given ? { id: master.id, token: given } : { id: master.id },
    );
    setToken('');
    if (!answer || answer.ok) return setAsking(null);
    if (answer.needsToken) return setAsking({ id: master.id, message: answer.message ?? null });
    setAsking(null);
    setProblem(answer.message ?? 'It could not be followed');
  };

  return (
    <Panel title="Masters" className="run-follow" testId="follow-panel">
      {active && (
        <div className="follow-status" role="status">
          <span>{followText(follow)}</span>
          <Button onClick={() => void bridge.stopFollowing?.()}>
            {follow.status === 'refused' ? 'Dismiss' : 'Stop following'}
          </Button>
        </div>
      )}
      {problem && (
        <p className="follow-problem" role="alert">
          {problem}
        </p>
      )}
      <ul className="follow-masters">
        {masters.map((master) => (
          <li key={master.id}>
            <div data-master>
              <span>
                <b>{master.name}</b>
                <small>
                  {master.address} · {master.version}
                </small>
              </span>
              {followed(master.id) ? (
                <small>You are following this one</small>
              ) : (
                <Button aria-label={`Follow ${master.name}`} onClick={() => void start(master)}>
                  Follow
                </Button>
              )}
            </div>
            {asking?.id === master.id && (
              <TokenPrompt
                name={master.name}
                message={asking.message}
                token={token}
                onToken={setToken}
                onFollow={() => void start(master, token.trim())}
                onCancel={() => setAsking(null)}
              />
            )}
          </li>
        ))}
      </ul>
    </Panel>
  );
}

/**
 * Asks for a Master's access token under its row. It focuses the field and scrolls itself fully
 * into view when it opens (and again when it asks a second time), because the column can be
 * shorter than the panel.
 */
function TokenPrompt({
  name,
  message,
  token,
  onToken,
  onFollow,
  onCancel,
}: {
  name: string;
  message: string | null;
  token: string;
  onToken: (token: string) => void;
  onFollow: () => void;
  onCancel: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    field.current?.focus();
    box.current?.scrollIntoView?.({ block: 'nearest' });
  }, [message]);
  return (
    <div className="follow-ask" ref={box}>
      <label>
        Access token for {name}
        <input
          ref={field}
          type="password"
          autoComplete="off"
          aria-label={`Access token for ${name}`}
          value={token}
          onChange={(e) => onToken(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && token.trim() && onFollow()}
        />
      </label>
      <span>
        <Button aria-label="Follow with this token" disabled={!token.trim()} onClick={onFollow}>
          Follow
        </Button>
        <Button onClick={onCancel}>Cancel</Button>
      </span>
      {message && <small role="status">{message}</small>}
    </div>
  );
}
