# Peer discovery

Read this before touching `src/discovery/`. Why it exists and what it may send: `docs/adr/0006-peer-discovery-uses-local-multicast.md`. Vocabulary (Peer, Computer name, Master, Slave): `GLOSSARY.md`. This feature only discovers: nothing connects to a Peer, and no Peer has a Master or Slave role yet.

## Shape

- `src/discovery/index.ts`: `createDiscovery({ transport, clock, id, defaultName, version, store })`. Headless; the transport is injected. Everything that touches the network goes through one function, `reconcile()`, which compares what should be on the wire (settings on or off, the Computer name, and what the API said through `announce(port, auth)` / `withdraw()`) with what is, and sends goodbyes and announcements to match. Nothing is sent before `start()`. `apply(change)` takes a Preferences change, `tick()` re-queries and expires Peers, `networkChanged()` restarts, `stop()` says goodbye then closes.
- `src/discovery/settings.ts`: the settings (`enabled`, `name`), their normalizing and the store interface. **Pure, no Node imports, and the only discovery file a renderer may import values from.** `index.ts` reaches `src/api`, which reaches `node:http`; a value import of it into a renderer breaks the build and typecheck does not notice. `src/packaging/discovery.guard.test.ts` fails on that.
- `src/discovery/bonjourTransport.ts`: the one place that imports `bonjour-service` (also guarded). `bonjour-service` reports a service only the first time it sees it, so a Peer that keeps answering would never refresh. The transport keeps one long-lived browser (first sight and goodbyes) and opens a short-lived one on every `requery()`, which reports every Peer that answers that round.
- `src/discovery/networkWatcher.ts`: reports a change in the set of non-internal IPv4 addresses (IPv6 rotates by itself, loopback never matters). The library does not notice a new network.
- `src/discovery/fakeTransport.ts`: the transport for tests.
- `src/main/main.ts` wires it: starts discovery, a `tick()` every 60 s, the watcher every 5 s, `powerMonitor` `resume` calls `networkChanged()`, and IPC `discovery:peers` / `discovery:set` for Preferences. `src/main/apiController.ts` tells discovery where the API listens (`ApiPresence`), so an announcement exists only while the API server runs, on its current port. Settings persist in `discovery-settings.json` in userData (`src/main/fileDiscoverySettingsStore.ts`).
- On quit, `will-quit` waits (at most 1.5 s) for the goodbyes, then calls `app.exit(0)`. Calling `app.quit()` again from inside a prevented `will-quit` never exits.

## What is announced

Service `_neoprompter._tcp`, instance name `<Computer name> (<first 6 of id>)`, host `<computer name>.local`, the API port, and TXT `id`, `name`, `version`, `auth` (`1` when an API token is set, else `0`) and, only while sharing is on, `follow` (the version of following this app speaks, `FOLLOW_PROTOCOL` in `settings.ts`, now `1`). Never the token, the Script, the mode or the position; a follower reads those from `GET /api/status` once it connects. The `id` is random, made once per install and kept in `discovery-settings.json`: it lets a NeoPrompter filter out its own announcement, and it is the stable identity a Slave remembers a Master by across restarts (a name or an address can change). It keeps instance names unique too, because `bonjour-service` does not rename on a collision (it stops the service). Keep TXT to simple string pairs; the library mishandles empty, boolean and duplicate values.

## Rules

- **On by default**, one Preferences switch (Network > Peers) for announcing and listening. Off says goodbye, closes the transport, and sends and asks for nothing; on again announces the latest port, name and token.
- **Sharing** (`sharing` in the settings; Preferences > Network > Peers, "Let other NeoPrompters follow this one"): off by default, and only possible while an access token is set (`canShare` in the view, learned from the `auth` the API controller passes to `announce`). Clearing the token switches it off and saves that. While on and the API runs, the announcement carries `follow`; otherwise it has none. A Peer's `follow` becomes `followable` and a plain `followNote` in the Peers list: its version is the one this app speaks, a newer one ("needs a newer version"), or none ("sharing is off, or it is an older version"). Following is `docs/adr/0007-a-master-shares-its-script-with-slaves.md`: the Master side (the routes and the stream) is in `src/api/follow.ts`, described in `docs/api-design.md`; `identity()` gives the id and the name Peers see for the Master's `hello`; the main process adds the connected Slaves' names to the Peers view (`PeersView.followers`, shown as "Followed by" while sharing is on). The Slave side is `src/follow/` (`docs/follow.md`). Each Peer in the view carries its `port`, which following needs. While this NeoPrompter follows another, main calls `setFollowing(true)`: the announcement drops `follow`, the view shows `sharing: false`, `canShare: false` and `followingAnother: true`, and `apply({ sharing: true })` is refused, so a Slave is never followable (no chains, no loops); the saved choice is kept and comes back when following stops. The id is not something Preferences can change (`DiscoveryChange`).
- **Computer name**: empty means the computer's own name (the first label of the hostname; macOS reports `Name.localdomain`). Trimmed, capped at 40 characters.
- **The list** leaves out this computer, ignores a Peer with no private address (`isPrivateAddress`, the same rule as the API), shows IPv4 first, and is sorted by name. It is a polled view (3 s), not a push.
- **Disappearing**: a Peer leaves on its goodbye packet. The library never expires records itself (a crashed Peer would stay up to 8 hours), so `tick()` re-queries and drops a Peer not heard for three rounds (about three minutes). A clean quit, a port change, a name change and switching off all send a goodbye first.
- **Failure**: a transport error, or an announce that fails, becomes `view.error` in plain words (`describeNetworkError`) and shows only in Preferences, never in Run mode or on the Output. While it shows, the next `tick()` restarts; a network change restarts too. The error clears when a restart works or any Peer is heard.
- **Restart** (network change, wake from sleep, retry): goodbye if possible, forget the Peers, close, browse, announce again. Addresses of VPN and virtual adapters are published and cannot be limited, so a Peer's address is a candidate, not proof it is reachable.

## Peers added by address

For a computer where multicast does not work. `addManual({ address, port?, token? })` on the discovery object, `removeManual(address, port)`, and `manual: ManualPeer[]` in `discovery-settings.json` (`{ address, port, id? }`, at most 8, normalized by `normalizeManualPeers`). The injected `probe` (`src/main/httpProbe.ts`, `GET /api/status` with the token) tells who answers: `ProbeResult` is `ok` with id, name, version, auth and follow, `needsToken` (401/403) or `unreachable`. Only a private IP literal is accepted, as with the API, so nothing public is ever contacted and there is no DNS. The token typed when adding goes to the follow settings by the Peer's id (`rememberToken`), where following already looks (`tokenFor`), so it asks for it once. Each saved Peer is asked again at start, on every `tick()` and on a network change; no answer shows it as "Not answering" but keeps it, and an id the network also announces is shown once (the discovered one). It works while discovery is switched off: it only connects to what the Operator typed. It never counts as a Peer by multicast, so `error` and the expiry rounds do not touch it. `GET /api/status` carries `id`, `name`, `auth` and `follow` (`peerInfo` in `createApiServer`, wired in `apiController.ts`) so the probe can tell a NeoPrompter from any other web server.

## Trying it

`NEOPROMPTER_NO_DISCOVERY=1` keeps a run off the network (the e2e tests set it). To see a Peer without a second machine, publish a stand-in from a Node script in this repo:

```js
const { Bonjour } = require('bonjour-service');
new Bonjour().publish({
  name: 'Stage-PC (zzzzzz)',
  type: 'neoprompter',
  port: 4780,
  host: 'Stage-PC.local',
  txt: { id: 'zzzzzz-1', name: 'Stage-PC', version: '0.4.2', auth: '1' },
});
```

Then open Preferences > Network > Peers. A listener (`new Bonjour().find({ type: 'neoprompter' })`) in another process shows what this app announces and when its goodbye arrives.

Tests: `src/discovery/discovery.test.ts` (fake transport and clock), `bonjourTransport.test.ts` (two transports over the real multicast loopback; needs a multicast capable interface), `networkWatcher.test.ts`, and the Peers tab in `src/preferences/preferences.dom.test.tsx`.

## Not verified

Windows (multiple network cards, virtual adapters and Apple Bonjour installed are reported to lose responses with `multicast-dns`; the fallback is raw `multicast-dns`, one instance per interface), Linux next to Avahi, whether macOS shows its Local Network prompt for a packaged unsigned build, and a real multicast failure or network change (only simulated in tests). A manual address list is the likely fallback for a network that blocks multicast.
