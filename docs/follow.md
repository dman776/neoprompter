# Following another NeoPrompter (the Slave side)

Read this before touching `src/follow/`. The decision and its limits: `docs/adr/0007-a-master-shares-its-script-with-slaves.md`. What a Master serves and streams: `docs/api-design.md` (Follow routes). What the core does with it: `docs/scroll-model.md` and `docs/script-model-and-import.md`. Vocabulary: `GLOSSARY.md` (Master, Slave, Followed Script).

## Shape

- `src/follow/index.ts`: `createFollowClient({ transport, scheduler, store, dispatch, notify, ownName })`. Headless; the network, the timers and the settings file are injected. `follow(master)`, `stop()`, `masterFound(peer)`, `getView()`, `subscribe()`. A `MasterRef` is the Peer's id, name, address and port plus the token. The view is `{ status, master, reason }` with `status` one of `idle`, `connecting`, `following`, `lost`, `refused`.
- `src/follow/sse.ts`: `createSseParser`, a pure server-sent event parser that copes with chunks ending anywhere (mid-line, between CR and LF, before the blank line). `end()` settles a trailing CR.
- `src/follow/settings.ts`: `FollowSettings` (`tokens` by Master id, `following`), its normalizer and a memory store. The file is `follow-settings.json` (`src/main/fileFollowSettingsStore.ts`). The token for a Master is saved only once following it has worked, and `following` is cleared by `stop()` but not by quitting, so a later slice can resume.
- `src/main/followHttp.ts`: the real transport. Plain HTTP with `Authorization: Bearer`, `X-Neoprompter-Name` set to this computer's Computer name (the Master lists it as a follower), the stream read through `fetch`. `status` 0 means nobody answered (5 seconds to answer, none for the stream itself).
- `src/main/main.ts` wires it: IPC `follow:start` (`{ id, token? }`, finds the Peer in the discovery view, uses the saved token when none is given, returns `{ ok, needsToken?, message?, view? }`), `follow:stop`, `follow:get` and the `follow:view` broadcast; a 2 second check that hands a lost Master's new address to `masterFound`. Preload: `startFollowing`, `stopFollowing`, `getFollowView`, `onFollowView`.

## What it does

1. `connect` opens `GET /api/follow?protocol=1`. `hello` must name protocol 1 and the Master's id (a different id at that address is "lost", not accepted; a newer protocol is refused).
2. As soon as hello is accepted it fetches `GET /api/script` and dispatches `startFollowing` (or `startFollowing` again for another Master, which keeps what the Slave had, or `followScript` for the same Master). Then each `state` goes to the core as `followState` without `revision` and `at`. The first one shown makes it `following` and saves the token.
3. A state whose `revision` differs fetches the Script again and sends `followScript` first, but only while the Master is in Run mode: a Master in Edit mode saves each keystroke, so the Slave holds its Script and position until the Master is back (the core sets `masterEditing`).
4. Silence for 3.5 seconds (`WATCHDOG_MS`, three heartbeats), a `bye`, or the stream ending is "lost": `followFreeze` (the core stops where it is), the Notification "Lost <name>" once per outage (not for a Master it never reached, not again for each failed retry), and retries after 1, 2, 5 and then every 10 seconds (`RETRY_MS`) for as long as the Operator has not stopped. Discovery finding the Master again (by id, perhaps at a new address) retries at once. A good connection starts the waits over.
5. Only the Operator can fix a wrong token (401), a Master that needs a newer version (400, or a newer protocol in hello), or a Script refused with 401: those are `refused`, with a reason, and not retried. A 403 (sharing off), a 503 (full) and a network error keep retrying with a reason.
6. `stop()` sends `stopFollowing` (the core puts back the Slave's Script, position, speed and mode), closes the stream and cancels every timer. Anything still in flight is void (`generation`).

While the client is `connecting`, `following` or `lost`, main tells discovery (`setFollowing`): the NeoPrompter stops announcing `follow`, cannot switch sharing on, and its own followers get a `bye` within a second. So there are no chains and no loops, and what the Operator chose for sharing comes back when it stops.

## What the Operator sees

- **Preferences, Network, Peers** (`src/preferences/NetworkPage.tsx`): a **Follow** button on each Peer that can be followed. The first click sends no token, so main uses the one saved for that Master; if there is none, or the Master refused it, `follow:start` answers `needsToken` and an inline password field asks for it (with the Master's own reason), and a wrong token asks again. A status line says how it is going with **Stop following** (**Dismiss** after a refusal), the followed Peer's row says "You are following this one", and the sharing switch says "Stop following first".
- **The pill** (`src/operator/FollowPill.tsx`, in the Button bar, both modes) shows "Following <name>…", "Following <name>", "… <name> is editing", an amber "Lost <name> · looking for it" or "Looking for <name>" (resuming), and "Can't follow <name>: <reason>" with **Dismiss**. The Notification "Lost <name>" is the client's `notify`.
- **Edit mode asks first** while following (including while lost): an in-app dialog ("Stop following <name> and go to Edit mode?", **Stop following** or **Stay in Run mode**; Escape stays). It is not `window.confirm`, which would stop anything driving the window. Choosing Stop calls `stopFollowing`, then switches mode. When refused or idle it does not ask.
- **Inactive while `CoreState.following` is set** (`RunMode.tsx`, `Transport.tsx`, `LiveView.tsx`, `useKeyBindings.ts`): the transport keys, the direction lamps, the Script lock and the speed meter are `inert` and dimmed; the Live view ignores a hand drag, the wheel, click to play and the middle click and has no scrollbar; Key bindings do nothing. The text size, the Reading line and the Output switch stay the Operator's. The core rejects all of this anyway (`docs/script-model-and-import.md`); the UI only says so.
- **After a restart** `resumeSaved()` (main calls it at launch) looks for the Master it was following: the pill says "Looking for <name>" at once, and when discovery finds that Peer by id (the 2 second check in `main.ts` hands over its address) it connects with the saved token and follows again. With no saved token it forgets that it was following. Until the Master is found the Operator's own Script is shown.

## Trying it

Two real instances on one machine need different userData, API ports, ids and names: `NEOPROMPTER_USER_DATA=/tmp/m npm start` with an `api-settings.json` of `{ "port": 4781, "token": "abc" }` and a `discovery-settings.json` of `{ "id": "m", "enabled": true, "name": "FOH Mac", "sharing": true }`, and `/tmp/s` with port 4782. From the Slave's Operator window the preload calls work (`window.neoprompter.startFollowing({ id, token })`); the Peers list shows the Master as "Can be followed" first.

Tests: `src/follow/follow.test.ts` (a fake transport, scheduler, store and core), `sse.test.ts`, `settings.test.ts`, and `src/main/followHttp.test.ts` (the real transport against the real Master routes, and a real Slave core fed by the client against a real Master core, over HTTP and real clocks).

## Not verified

Several Slaves on several machines at once (two real instances on one machine were), Windows and Linux, a Master on another network segment, a real change of the Master's address while it is lost, and how it feels with a long outage in front of a Talent.
