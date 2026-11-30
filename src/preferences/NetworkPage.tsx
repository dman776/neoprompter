import { Fragment, useEffect, useState } from 'react';
import type { ApiView } from '../api';
import type { QuickMessage } from '../api/producer';
import type { DiscoveryChange, PeerView, PeersView } from '../discovery';
import type { FollowClientView } from '../follow';
// A value, so it comes from settings.ts: the discovery index reaches Node's http, which a
// renderer cannot bundle.
import { MAX_COMPUTER_NAME } from '../discovery/settings';
import { NOTIFICATION_PALETTE, type NotificationColor } from '../core';
import { useApiView, useFollowView, usePeersView } from '../operator/useCoreState';
import { Button } from '../operator/ui/Button';
import { Row } from './controls';
import type { PageProps } from './categories';

const MIN_PORT = 1024;
const MAX_PORT = 65535;
const MAX_MESSAGE_LENGTH = 500;
const MAX_MESSAGES = 30;

/** Port, access token, the Producer page address and its status. */
export function ConnectionTab({ bridge }: PageProps) {
  const polled = useApiView(bridge);
  // What the last save returned is newer than the poll, until the poll catches up.
  const [saved, setSaved] = useState<ApiView | null>(null);
  const view = saved ?? polled;
  useEffect(() => setSaved(null), [polled]);
  if (!view) return null;
  return <Settings view={view} onSaved={setSaved} bridge={bridge} />;
}

function Settings({
  view,
  onSaved,
  bridge,
}: {
  view: ApiView;
  onSaved: (view: ApiView) => void;
  bridge: PageProps['bridge'];
}) {
  const [port, setPort] = useState(String(view.port));
  const [token, setToken] = useState(view.token);
  const [portProblem, setPortProblem] = useState(false);

  const save = (next: { port: number; token: string }) =>
    void bridge.setApiSettings(next).then(onSaved);

  const commitPort = () => {
    const n = Number(port);
    if (!Number.isInteger(n) || n < MIN_PORT || n > MAX_PORT) {
      setPortProblem(true);
      setPort(String(view.port));
      return;
    }
    setPortProblem(false);
    if (n !== view.port) save({ port: n, token: view.token });
  };
  const commitToken = () => {
    const clean = token.trim();
    setToken(clean);
    if (clean !== view.token) save({ port: view.port, token: clean });
  };
  const enter = (commit: () => void) => (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') commit();
  };

  return (
    <>
      <Row title="Port" help={`From ${MIN_PORT} to ${MAX_PORT}. Applies when you leave the field.`}>
        <input
          type="text"
          inputMode="numeric"
          aria-label="Port"
          value={port}
          onChange={(e) => setPort(e.target.value)}
          onBlur={commitPort}
          onKeyDown={enter(commitPort)}
        />
      </Row>
      {portProblem && (
        <p className="pf-notice">
          That port is not allowed. Use a number from {MIN_PORT} to {MAX_PORT}.
        </p>
      )}
      <Row
        title="Access token"
        help="Needed to open the Producer page and to call the API. Leave it empty to let any device on this network in."
      >
        <input
          type="password"
          autoComplete="off"
          aria-label="Access token"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          onBlur={commitToken}
          onKeyDown={enter(commitToken)}
        />
      </Row>
      <Row title="Producer page" help="Open on any phone on this network. It asks for the token.">
        <div className="pf-address">
          {view.producerUrls.map((url) => (
            <code key={url}>{url}</code>
          ))}
        </div>
      </Row>
      <p className="pf-status" role="status">
        {view.running
          ? `Listening on port ${view.port}${view.token ? ' (token required).' : ' (no token).'}`
          : (view.error ?? 'Not running.')}
      </p>
    </>
  );
}

/** The one list of Quick messages every Producer's browser shows. Each change is saved at once. */
export function QuickMessagesTab({ bridge }: PageProps) {
  const [messages, setMessages] = useState<QuickMessage[] | null>(null);
  const [draft, setDraft] = useState('');
  useEffect(() => {
    let live = true;
    void bridge.getQuickMessages().then((m) => live && setMessages(m));
    return () => {
      live = false;
    };
  }, [bridge]);
  if (!messages) return null;

  const save = (next: QuickMessage[]) => void bridge.setQuickMessages(next).then(setMessages);
  const add = () => {
    if (draft.trim() === '') return;
    save([...messages, { text: draft }]);
    setDraft('');
  };

  return (
    <div className="pf-quick">
      <p className="pf-quick-help">One tap on the Producer page sends one to the Operator.</p>
      <div className="pf-messages pf-messages-list" data-scrolls="true">
        {messages.map((m, i) => (
          <div className="pf-inline" key={i}>
            <input
              type="text"
              aria-label={`Quick message ${i + 1}`}
              maxLength={MAX_MESSAGE_LENGTH}
              value={m.text}
              onChange={(e) =>
                setMessages(
                  messages.map((old, j) => (j === i ? { ...old, text: e.target.value } : old)),
                )
              }
              onBlur={() => save(messages)}
            />
            <select
              aria-label={`Quick message ${i + 1} color`}
              value={m.color ?? ''}
              onChange={(e) => {
                const { color: _old, ...rest } = m;
                const next = e.target.value as NotificationColor | '';
                save(
                  messages.map((old, j) =>
                    j === i ? (next ? { ...rest, color: next } : rest) : old,
                  ),
                );
              }}
            >
              <option value="">No color</option>
              {NOTIFICATION_PALETTE.map((c) => (
                <option key={c.name} value={c.name}>
                  {c.label}
                </option>
              ))}
            </select>
            <Button
              aria-label={`Remove Quick message ${i + 1}`}
              onClick={() => save(messages.filter((_, j) => j !== i))}
            >
              Remove
            </Button>
          </div>
        ))}
      </div>
      <div className="pf-messages">
        <div className="pf-inline">
          <input
            type="text"
            aria-label="New Quick message"
            placeholder="New Quick message"
            maxLength={MAX_MESSAGE_LENGTH}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && add()}
          />
          <Button
            variant="primary"
            disabled={draft.trim() === '' || messages.length >= MAX_MESSAGES}
            onClick={add}
          >
            Add
          </Button>
        </div>
      </div>
    </div>
  );
}

/** How following is going, in plain words, for the Peers tab. */
function followText(view: FollowClientView): string {
  const name = view.master?.name ?? 'it';
  if (view.status === 'connecting') return `Connecting to ${name}…`;
  if (view.status === 'following') return `Following ${name}`;
  if (view.status === 'refused') return `Can't follow ${name}: ${view.reason ?? 'it was refused'}`;
  return (view.reason ?? '').startsWith('Looking for')
    ? (view.reason as string)
    : `Lost ${name}, looking for it`;
}

/** Peer discovery: the switch, this computer's name, and the other NeoPrompters found. */
export function PeersTab({ bridge }: PageProps) {
  const polled = usePeersView(bridge);
  // What the last save returned is newer than the poll, until the poll catches up.
  const [saved, setSaved] = useState<PeersView | null>(null);
  const view = saved ?? polled;
  useEffect(() => setSaved(null), [polled]);
  if (!view) return null;
  return <Peers view={view} onSaved={setSaved} bridge={bridge} />;
}

function Peers({
  view,
  onSaved,
  bridge,
}: {
  view: PeersView;
  onSaved: (view: PeersView) => void;
  bridge: PageProps['bridge'];
}) {
  const follow = useFollowView(bridge);
  /** The Peer whose token is being asked for, and why (null for the first ask). */
  const [asking, setAsking] = useState<{ id: string; message: string | null } | null>(null);
  const [token, setToken] = useState('');
  /** Why following could not start, when a token would not help. */
  const [problem, setProblem] = useState<string | null>(null);
  const start = async (peer: PeerView, given?: string) => {
    setProblem(null);
    const answer = await bridge.startFollowing(
      given ? { id: peer.id, token: given } : { id: peer.id },
    );
    setToken('');
    if (answer.ok) return setAsking(null);
    if (answer.needsToken) return setAsking({ id: peer.id, message: answer.message ?? null });
    setAsking(null);
    setProblem(answer.message ?? 'It could not be followed');
  };
  const [name, setName] = useState(view.name);
  useEffect(() => setName(view.name), [view.name]);
  const save = (change: DiscoveryChange) => void bridge.setDiscoverySettings(change).then(onSaved);
  const commitName = () => {
    const clean = name.trim();
    setName(clean);
    if (clean !== view.name) save({ name: clean });
  };

  return (
    <>
      <Row
        title="Find other NeoPrompters"
        help="Announce this computer on the local network and list the others. Off sends and listens for nothing."
      >
        <label>
          <input
            type="checkbox"
            aria-label="Find other NeoPrompters on this network"
            checked={view.enabled}
            onChange={(e) => save({ enabled: e.target.checked })}
          />{' '}
          On
        </label>
      </Row>
      <Row
        title="Computer name"
        help="How other NeoPrompters see this computer. Leave it empty to use the computer's own name."
      >
        <input
          type="text"
          aria-label="Computer name"
          placeholder={view.defaultName}
          maxLength={MAX_COMPUTER_NAME}
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={commitName}
          onKeyDown={(e) => e.key === 'Enter' && commitName()}
        />
      </Row>
      <Row
        title="Let other NeoPrompters follow this one"
        help={
          view.canShare
            ? "Another NeoPrompter on this network can show this one's Script and follow its reading position. They need the access token."
            : view.followingAnother
              ? 'Stop following first.'
              : 'Set an access token in Connection first.'
        }
      >
        <label>
          <input
            type="checkbox"
            aria-label="Let other NeoPrompters follow this one"
            checked={view.sharing}
            disabled={!view.canShare}
            onChange={(e) => save({ sharing: e.target.checked })}
          />{' '}
          On
        </label>
      </Row>
      {view.sharing && (
        <p className="pf-status">
          {view.followers.length > 0
            ? `Followed by: ${view.followers.join(', ')}`
            : 'Nobody is following yet.'}
        </p>
      )}
      <p className="pf-status">This computer: {view.self}</p>
      {follow.status !== 'idle' && follow.master && (
        <p className="pf-status" role="status" data-testid="following-status">
          {followText(follow)}{' '}
          <Button onClick={() => void bridge.stopFollowing()}>
            {follow.status === 'refused' ? 'Dismiss' : 'Stop following'}
          </Button>
        </p>
      )}
      {problem && (
        <p className="pf-notice" role="alert">
          {problem}
        </p>
      )}
      {view.error && (
        <p className="pf-notice" role="status">
          Couldn't search the network: {view.error}
        </p>
      )}
      {!view.enabled ? (
        <p className="pf-notice">
          Off. This computer is not announced, and other NeoPrompters are not listed.
        </p>
      ) : view.peers.length === 0 ? (
        <p className="pf-notice">No other NeoPrompters found on this network.</p>
      ) : (
        <ul className="pf-peers">
          {view.peers.map((peer) => (
            <Fragment key={peer.id}>
              <li data-peer>
                <b>{peer.name}</b>
                <small>{peer.followNote}</small>
                <code>{peer.address}</code>
                <span>{peer.version}</span>
                {peer.auth ? <Padlock /> : <span />}
                {follow.master?.id === peer.id &&
                follow.status !== 'idle' &&
                follow.status !== 'refused' ? (
                  <small>You are following this one</small>
                ) : peer.followable ? (
                  <Button aria-label={`Follow ${peer.name}`} onClick={() => void start(peer)}>
                    Follow
                  </Button>
                ) : (
                  <span />
                )}
              </li>
              {asking?.id === peer.id && (
                <li className="pf-peer-ask">
                  <label>
                    Access token for {peer.name}
                    <input
                      type="password"
                      autoComplete="off"
                      aria-label={`Access token for ${peer.name}`}
                      value={token}
                      onChange={(e) => setToken(e.target.value)}
                      onKeyDown={(e) =>
                        e.key === 'Enter' && token.trim() && void start(peer, token.trim())
                      }
                    />
                  </label>
                  <Button
                    aria-label="Follow with this token"
                    disabled={!token.trim()}
                    onClick={() => void start(peer, token.trim())}
                  >
                    Follow
                  </Button>
                  <Button onClick={() => setAsking(null)}>Cancel</Button>
                  {asking.message && <small role="status">{asking.message}</small>}
                </li>
              )}
            </Fragment>
          ))}
        </ul>
      )}
    </>
  );
}

function Padlock() {
  return (
    <svg
      role="img"
      aria-label="Needs a token"
      viewBox="0 0 16 16"
      width="14"
      height="14"
      fill="currentColor"
    >
      <title>Needs a token</title>
      <path d="M4 7V5a4 4 0 118 0v2h1v8H3V7h1zm2 0h4V5a2 2 0 10-4 0v2z" />
    </svg>
  );
}
