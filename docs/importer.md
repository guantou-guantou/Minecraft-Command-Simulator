# Importer — handoff notes (supplement to AGENTS.md)

This file adds the importer to the rules in `AGENTS.md`. It does not replace anything there;
where the two differ, `AGENTS.md` wins for the app and this file wins for the importer.

Real account names, server numbers, hostnames, keys and tokens stay outside this repository —
they live on the developer's machine and in `userData`.

**Keep this file current.** Every change to the importer ships with an edit here — a new IPC
channel, a new environment variable, a protocol fact, a fixed bug that a future reader could
re-introduce. The internal working notes under `docs/导入器-*.md` are gitignored on purpose (they
contain real addresses); this file is the version that goes into the repository.

## What the importer is

The importer logs into a NetEase Minecraft **rental server** with a normal account, joins it as
a bot, and rebuilds a structure (BDX, mcstructure, or a `.mcsim` script's starting scene; `.mcworld` and `.schematic` are NOT implemented, `load.ts` says so) inside the world through
the server's AI command channel. Command-block *contents* go out as a separate packet
(`CommandBlockUpdate`), because a command cannot carry them.

It is a Node-only module. It never runs in the renderer.

## Where the code lives

```
src/importer/
  cli.ts            command line; `gui` and `sms` subcommands are what the app uses
  gui.ts            what the main process spawns: JSON config on stdin, JSON events on stdout
  entry.ts          stable exports (plan / run / transport / login) for in-process use
  identity.ts       session key + gateway chain assembly (shared by cli and gui)
  plan.ts           cells -> phases/batches of commands, plus the command-block list
  runner.ts         sends the plan, collects receipts, teleports first
  load.ts           structure file -> cells
  naccount/         NetEase account: mpay (password + SMS), uni_sauth, pe-auth, chain, address
  transport/        RakNet + NetEase login + the command channel
  netease/          protocol pieces: join burst, PyRpc commands, block entities, MCP decoder
src/plugins/importer/
  index.tsx         panel registration
  ImporterPanel.tsx the UI (no protocol imports — it only talks to `desktop.importer*`)
electron/importer-core.cjs   main-process bridge: credentials, session, child process
```

## Hard boundaries

- `src/ui` and `src/plugins` must not import `src/importer/*`.
  `tests/core-boundary.test.ts` enforces this: the renderer only sees `window.desktop.importer*`.
- The importer may use `node:fs`, sockets and crypto — it is not part of the "core runs in plain
  Node without side effects" set, and it must not be pulled into `src/language|engine|nbt|bdx|convert`.
- All network access happens in the child process. The renderer's CSP forbids direct connections.

## How the app runs it

```
renderer  ImporterPanel ── window.desktop.importer* ──▶ main process
main      electron/importer-core.cjs ── spawn(execPath, [cli, 'gui'], {ELECTRON_RUN_AS_NODE:'1'})
child     dist-importer/importer/cli.js gui   stdin: one JSON config   stdout: one JSON event per line
```

Events (`src/importer/gui.ts`, mirrored in `src/ui/desktop.ts` as `ImporterEvent`):

| event | meaning |
|---|---|
| `stage` | `login / address / chain / connect / plan / import`, with `start` or `done` |
| `progress` | `{ phase, done, total }` — **both counted in commands**, emitted after each batch and once more at the end so the bar reaches 100% |
| `log` | human text (child stderr is forwarded here too) |
| `session` | `{ uid, token, displayName, reused }` — the main process encrypts and keeps it |
| `result` | `{ ok, summary }` at the end |
| `error` | `{ kind: risk \| auth \| network \| plan \| internal, message }` |
| `exit` | child exit code |

**Terminal.** The panel has one area, "terminal and log": every `log` event of the child (stages, warnings, stderr) goes there too, so there is no separate log box; the input line is enabled only while the child is connected in terminal mode. The terminal: `importer:start` with `terminal: true` makes the child keep the connection (`GuiConfig.terminal`, `runGui`). Without `file`/`at` it only logs in, joins and waits; **with** them it imports on the same connection and then stays connected until `importer:cancel` or a remote disconnect (the panel's "open the terminal together with an import" box, on by default). The child reads its config from the first stdin line (`guiMain`; a stream that ends without a newline still works) and every later line is one command; the main process keeps stdin open only in terminal mode and `importer:terminal-send` writes a line. Each line goes through `transport.sendBatch` one at a time (leading `/` stripped; it shares the pacer with the import, and a `tp` typed mid-import can move the bot away from the area being built) and comes back as a `terminal` event `{ command, outcome, ms, message?, output? }`.

The main process owns one login/import/terminal child. The panel reads the current run from
`importer:status` on mount and follows `run` and `exit` events, including across script tabs.
A result with a live terminal leaves **Disconnect** available. Cancel and command requests carry
the run ID. Only the owning child's close releases the slot. If the connection ends while the
terminal is waiting for input, the child exits without requiring stdin to close. Automatic import
retries use the final transport for this wait.

Reading what the server says back (chat, system messages, CommandOutput, extra receipt fields) was tried and **taken out again** because it did not work on the live server. `src/importer/netease/server-text.ts` and its test still exist but nothing calls them; the terminal shows only the receipt (success or failure).

**YAML config.** The panel's "Import YAML config" button calls `importer:pick-yaml` and fills the
server, structure file, target coordinates and sign mode from a YAML file (`examples/importer.yaml`
is the template). Relative `file` paths are resolved against the YAML file's directory, and a
missing structure file fails right away. Login data
(`login`, `account`, `password`, `mobile`, `code`, ...) is refused with an error that does not repeat
the value: sign in through the panel. Fields the file leaves out keep the panel's values, except that
a different server number or room id empties a missing `serverId` and `serverPassword`
(`serverFields` in `src/plugins/importer/yamlServer.ts`). The parser and normalizer live in
`electron/importer-core.cjs` (`parseImporterYaml`, `normalizeImporterYaml`, `loadImporterYaml`) and
use `js-yaml` with a schema that keeps numbers as text, because a 19-digit room id does not fit a
JavaScript number. Covered by `tests/importer-yaml.test.ts`.

**Preview before sending.** `importer:preview` runs the child with `previewOnly: true` (`previewImport` in `gui.ts`): it loads the file and plans the import, emits one `plan` event (`PlanSummary`: counts, the box from/to, container item-slot and command-block numbers, the blocks that cannot be written with a reason each, warnings) and exits. The container-slot count includes both plain items written by `replaceitem` and NBT items rebuilt through the console workbench. It does not log in or connect, so it works without an account. The panel shows it as a check page (target, area, dimension, contents, overwrite risk, the list of what will not be written) and only starts the import after the overwrite box is ticked. The importer never switches dimension: everything goes into the dimension the bot joins in, and the page says so.

**Result groups.** The panel sorts a finished run into four groups (`src/plugins/importer/result.ts`): *confirmed* (commands and container slots the server answered, signs read back with the same text), *failed* (the run stopped, commands never sent, command-block contents never written, signs that could not be written), *skipped* (what the planner could not write, entities) and *not confirmed* (refused commands, which can mean "already there", commands without an answer, command blocks that were only sent, signs without a matching read-back). The banner says success only when nothing is left in the last three groups; since the server never answers command-block writes, a structure with command blocks always ends as "sent, not confirmed". The copy-log buttons hide the typed server and account values, phone numbers, long ids, tokens, addresses and user names in paths (`redact.ts`).

IPC channels: `importer:preview`, `importer:terminal-send`, `importer:status`, `importer:save-credentials`, `importer:clear-credentials`,
`importer:login`, `importer:forget-session`, `importer:pick-file`, `importer:pick-yaml`, `importer:start`,
`importer:cancel`, plus the `importer:event` stream.

## Credentials, session, device and keys

Everything lives under `app.getPath('userData')`, written with mode `0600` (only meaningful on macOS/Linux;
on Windows the protection is `safeStorage`/DPAPI) and **encrypted with `safeStorage`**:

| file | content | notes |
|---|---|---|
| `importer-settings.json` | account / phone (and password when stored), `enabled`, `consent` | the secret part is encrypted; `consent.version` is `CONSENT_VERSION` in `importer-core.cjs` |
| `importer-session.bin` | `{ uid, token, displayName, savedAt, sdkuid?, mpayToken? }` | reused by later runs. Without the mpay session it is treated as expired after **1 hour**; with `sdkuid` + `mpayToken` it stays loadable and the GUI refreshes the game token with `refreshGameToken`, then writes the newer session back |
| `importer-key.bin` | the EC P-384 session key (PEM) | the chain must end at this key. An old plaintext `importer-key.pem` is moved into this file and deleted on first read |
| `importer-device.bin` | the device mpay registered for this install | see "Device" |
| `importer-link-key.bin` | the private key of the link handshake | the user imports it; see "Link handshake key" |
| `importer-risk-blocked` | the risk-control cooldown marker (plain, no secret) | one file shared by the app and the command line (`src/importer/state.ts`) |

Rules:

- If `safeStorage.isEncryptionAvailable()` is false, storing anything secret **fails loudly**; nothing is written in plaintext.
- The renderer never receives a password, a token, a key or a device. The child's `session`, `device` and `key` events are
  kept by the main process (`importerKeep` in `main.cjs`); the renderer only gets the session event with an empty token.
- **Signing in and importing are two actions.** SMS codes are needed once, for sign-in; the import itself always runs from the stored session.
  The main process forwards `sdkuid` and `mpayToken` to the child. Reused sessions probe the game token with
  `pe-user-detail`; when it is stale and the mpay session is present, the GUI calls `refreshGameToken`
  (same device) and emits the refreshed session for the main process to store encrypted, so no SMS code
  is needed. A reused, still-valid session from an older main process (which passed only `uid`/`token`)
  is not written back by the GUI, so the stored mpay fields are not overwritten with a partial session.
- The importer is **off by default**: `status().enabled` and `consented` gate the panel; `start`, `login`, `send-sms`, `save-credentials`
  and `import-link-key` call `requireConsent`. Change the text the user accepts -> bump `CONSENT_VERSION`.
- The child gets `NC_STATE_DIR=<userData>`; without it (command line) it uses `~/.mcsim-importer`. Never write a machine-specific path.

## Device

mpay ties every login to a registered device: it issues the device id **and** the AES key that encrypts the login
parameters, so neither can be made up (ncbuilder notes the same). `naccount/device.ts` registers one the first time it is
needed (`POST /mpay/games/<game id>/devices`, `registerDevice`), the child reports it as a `device` event and the main
process stores it encrypted. No device identity is shipped. `NC_DEVICE_ID` + `NC_DEVICE_UDID` + `NC_DEVICE_KEY` override it for debugging.
`NC_CLIENT_IP` sets the address the client reports (empty by default).

**Confirmed against the live service (2026-12-09):** the registration needs `system_version` (without it mpay answers 400, code 1003); with it a fresh device registers, signs in by SMS and imports. Login works with an empty reported address.

**Uplink SMS.** When `get_sms` answers with `reply_sms` (code 1373), the user texts the given content to the given number and then signs in with an **empty code**; `verify_sms` is sent with `smscode=` empty and `up_content=<the content NetEase gave>`. Requesting the code again only repeats the request.

## Link handshake key

`naccount/link.ts` needs the private key that decrypts the link server's answer. It is **not in the repository**.
`link-keys.ts` reads it from `NC_LINK_PRIVATE_KEY` (PEM, or base64 DER), `NC_LINK_KEY_FILE`, or `<state dir>/link-private-key`.
In the app the user imports it once (panel button -> `importer:import-link-key`). The user gets the key themselves; we neither ship nor download it. `extractLinkKey` in `importer-core.cjs` accepts a PEM, the base64 of the DER, or a Go source file holding it as a string constant (ncbuilder's `internal/naccount/link.go`, constant `linkServerPriv`, pieces joined with `+`); the key is parsed as RSA before it is kept, `importer-core.cjs` stores it encrypted and
passes it to the child as `NC_LINK_PRIVATE_KEY`.

## Risk-control cooldown

A `RiskControlError` writes `importer-risk-blocked` (`recordRiskHit`). For `NC_RISK_COOLDOWN_MS` (default 30 min) the
child (`gui`, `sms`, command line) and the main process (`start`, `login`) refuse to log in. The panel shows the time left
and a button that calls `importer:clear-risk` (the user confirms they finished the check by hand).

## Two scenes: rental server and online lobby

The importer joins either kind of world. The panel has a **scene** selector and also infers it from
the number you type (`4-8` digits → rental, `15-20` digits → lobby).

| | Rental server | Online lobby room |
|---|---|---|
| what the user types | the 4-8 digit rental number | the **19-digit `room_id`** from the room QR code (`from: onlineLobby`) |
| address | `POST /rental-server-world-enter/get {server_id, pwd}` | `POST /online-lobby-room-enter {password, room_id, lobby_manifest_version, check_visibility}` then `POST /online-lobby-game-enter` |
| chain `netease_sid` | `<server_id>:RentalGame` | `<room_id>:LobbyGame` |
| component claim | not needed | `POST /pe-purchase-item/ {item_id: res_id}` on the g79 gateway, `tok17(md5(token), path, body)` auth |

Notes that cost us a lot of time:

- The 4-6 digit room number players see is **not** the `room_id`. Only the QR code (or
  `/online-lobby-room/get`) gives you the 19-digit one. A local-LAN room (`from: "room"`) has no
  19-digit id at all — that is a different, WebRTC-based system.
- `/user-item-purchase` on `x19apigatewayobt.nie.netease.com` is the **PC launcher** path. The mobile
  client uses `/pe-purchase-item/` on the g79 gateway with a single-field body. `502` ("already
  owned") and `44` ("too frequent") are both successes.
- `online-lobby-room-enter` answers `501 物品还未获得` until the account owns the room's component.
  Joining once from the official client silently claims it, which is why the error disappears after
  a phone login with the same account.
- The lobby server **ignores the standard `CommandRequest`**; only the PyRpc magic-command channel
  works there (we use it anyway).
- A bot and a phone cannot be online with the **same account** at the same time: the claim call then
  answers `22 您的帐号在另一处登录`. The same message is also returned when the purchase endpoint is
  sent the `dynamicToken` variant instead of the required `tok17(md5(token), path, body)` variant;
  that is a signing error, not an account collision. `claimRoomResource()` now always uses `tok17`.

## Three numbers that are easy to confuse

| what | shape | where it goes |
|---|---|---|
| rental server **number** | 4–8 digits | `GameStart.room_name`; also the search key when resolving the id |
| server **id** | ~19 digits | `netease_sid: "<id>:RentalGame"`, `rental-server-world-enter/get` |
| rental **password** | often empty | `world-enter` `pwd` |

The id is looked up from the number with `POST /rental-server/query/search-by-name`
(`searchServer()` in `naccount/api.ts`), so the UI only asks for the number.

**Precision trap:** the id exceeds `Number.MAX_SAFE_INTEGER`. Passing it through IPC as a number
silently changes the last digits (`…456789` → `…068000`), and the chain request then fails with an
unhelpful error. `validateConfig` rejects unsafe integers and asks for a string.

## Build and test

- `npm run importer:build` runs `tsc -p tsconfig.importer.json` into `dist-importer/`.
  The artifact is shipped: `build.files` includes `dist-importer/**`.
- `desktop`, `desktop:dir`, `desktop:dist` call `npm run importer:build` **after**
  `npm run docs:html` and before `vite build`. `tests/docs-html.test.ts` asserts that the scripts
  start with `npm run docs:html && `; keep that order.
- `desktop:dir` and `desktop:dist` end with `npm run desktop:check`. The checker finds the
  `release/win*-unpacked` output (for example `win-unpacked` on x64 or `win-arm64-unpacked` when
  cross-building on an arm64 Mac), requires the packaged app version to match this checkout, and
  verifies `resources/app/dist-importer/importer/cli.js` plus the GUI, planner, NetEase transport
  and package files are present and non-empty. `MCCS_DESKTOP_DIR` overrides the unpacked-directory
  path for tests. The same check is a step in the Windows CI workflow.
- The CI workflow builds the importer before `docs:html`, because the same test also asserts that
  `docs:html` is immediately followed by `npx vite build`.
- `npm test` covers `tests/importer-*.test.ts` (protocol codecs, plan, SMS login, GUI/bridge).
- Two failures in `tests/acp-transcript.test.ts` ("on Windows a bare command is looked up on PATH…")
  are pre-existing and only pass on Windows. They are unrelated to the importer.

## Protocol facts worth keeping

These were measured against a live rental server; do not "clean them up".

- Packet ids are **varint** (`200` → `c8 01`). Writing a single byte desynchronises the server.
- `CommandBlockUpdate` field order: `is_block(u8)`, BlockPos (x zigzag, **y unsigned**, z zigzag),
  `mode`, `needs_redstone`, `conditional`, command / last output / name / filtered name,
  `should_track_output`, `tick_delay` (**fixed i32 LE**, not varint), `execute_on_first_tick`.
- Facing and the conditional *bit* are block states, written by `setblock`, not by the packet.
  `conditional` in the packet and `conditional_bit` in the state must agree.
- A command block with `needs_redstone=false` ("always active") runs on its own; one with
  `needs_redstone=true` needs a redstone block **adjacent on any side**. `ExecuteOnFirstTick` does
  not gate this — measured, so do not "compensate" for it in `plan.ts`.
- `fill` / `setblock` that would change nothing come back as `executeResult=false`. That is
  idempotency, not failure.
- **Teleport first.** The server only loads chunks around the player; a `fill` in an unloaded chunk
  is rejected. `runPlan` sends `execute run tp @a[name="<bot>"] …` (option `teleport`) and waits
  `NC_TP_SETTLE_MS` before the first batch. Skipping this made every command fail once.
- **The server only accepts command-block writes from a player within about 13 blocks** (measured on `scene03.bdx` with marker blocks: every lost block was farther than 13.8, every kept one nearer than 13.3, whatever the length of the command; 670 B and 1433 B commands were kept). `runPlan` therefore groups command blocks by position (`NC_CMDBLOCK_REACH`, default 6 blocks), teleports the bot above each group (`NC_CMDBLOCK_MOVE_MS` wait), then writes it. The old 512 B packet budget is not a server limit and no longer blocks anything. Whether a very long command (1943 B) is accepted when the bot stands next to it is still untested.
- **Command-block packets are sent in chunks** (`NC_CMDBLOCK_CHUNK`, default 16, then flush and `NC_CMDBLOCK_GAP_MS`, default 300). Sending them all at once lost most of the contents (blocks were all there, commands empty). A command whose packet is over 512 B is no longer dropped: it is sent last and alone (`NC_CMDBLOCK_LONG=0` skips it); both cases are listed in the log. Whether the server accepts a long one is **untested**.
- **Ordered delivery must hand buffered packets to `this.onPayload`** (the handler `BedrockLink` installs), not `this.o.onPayload`, and must mark them delivered; otherwise a reordered batch is lost or delivered twice and the continuous CTR stream desyncs (`decrypt checksum mismatch`). Locked by `tests/importer-session-order.test.ts`.
- **Flush before returning.** The cipher/compressor is asynchronous. `runPlan` writes the
  command-block packets and then must `flush()` and linger (`NC_CMDBLOCK_LINGER_MS`); returning
  immediately loses them while the log still shows them as sent.
- Block entity text (`BlockActorData`, packet 56) needs an **open editor session** first. What we
  know for certain (measured 2026-12-12 against a live rental server):
  - `ClickBlock` inside `InventoryTransaction(30)` **does** open it: the server answers with a
    `BlockActorData(56)` carrying the *editor-state* NBT (`FrontText`/`BackText`, plus a
    `TextOwner` and `LockedForEditingBy` we must not touch).
  - `PlayerAction(28) StartItemUseOn` does **not** work — the session is dropped with `reason=180`.
  - `ContainerClose(0xFF)` after writing also gets the session dropped with `180`.
  - `PlayerAction(29) StopItemUseOn` is accepted but does not commit anything.
  - Sending 56 with only `Text` rewritten, or with `Text` + `FilteredText` rewritten, is **silently
    ignored** — read back by clicking again, the server still reports the old text.
  So the editor session is established and the NBT round-trips, but the commit is still missing.

  **What was tried after that** (all against a live lobby room, 2026-12-12):
  - minimal NBT `{FrontText:{Text},BackText:{Text}}` — ignored;
  - writing 50 ms / 150 ms / 400 ms / 800 ms after the click — ignored at every gap;
  - the three-step click (`PlayerAction 0x38` press → `ClickBlock` → `PlayerAction 0x3a` release)
    built to the same shape — the server then **stops sending the editor-state 56 at
    all**, so the press/release packets are interfering rather than helping. Most likely our
    `runtimeEntityId` is wrong: `readRuntimeEntityId()` reads it from `StartGame`, and the press
    packet is the only thing that consumes it.
  - a freshly placed sign reports `TextOwner: ""` and `LockedForEditingBy: -1`, so "not the owner"
    is **not** the reason either.

  Also ruled out (2026-12-12, same session):
  - `runtimeEntityId` is correct: `StartGame` says `runtimeId=2219` and the only `MovePlayer(19)`
    carrying it is our own teleport, so the press packet had the right id all along;
  - echoing the server's own editor-state NBT straight back changes nothing;
  - teleporting **with `facing <sign>`** changes nothing;
  - a fresh sign reports `TextOwner: ""`, `LockedForEditingBy: -1`.

  The second lead (capture the real client's write and diff the bytes) was done: see the first entry
  under *Still open*. The "helper sign" flow was not pursued.
- The `BlockRuntimeID` field of `ClickBlock` is **not validated**: a server that never pushes
  `UpdateBlock` (this one pushes none, even after `setblock`) still opens the editor when the field
  is 0. `writeSign` therefore defaults the id to 0 and only waits for `UpdateBlock` when one arrives.
- Network NBT uses unsigned string lengths and ZigZag integers, including collection lengths.
  The sign sample round-trips byte-for-byte. The sign check compares both UTF-8 Text fields by
  name. Live NetEase runs have written and read back both faces; see "Sign text" below.

### Sign text

Sign text defaults to `write` for structure imports, in the desktop panel and for the CLI
`import` / `auth --import-file --connect` paths. `--sign-mode` still offers `skip`, `write`, and
`verify`; `skip` remains available when command export cannot carry sign tasks.

- `write` (default) imports the structure, places each source sign on the fixed console, writes both
  FrontText and BackText plus their filtered fields with `BlockActorData(56)`, copies it to the
  target, restores the target block id/states, and verifies both faces with a fresh read. An empty
  string clears that face. Wax and styling are outside the scope of text import.
- `skip` leaves sign blocks untouched and does not write text.
- `verify` uses the same structure file and original paste coordinates after rejoining. The bot can
  move to signs. It sends no placement commands, item changes, command block updates or sign edits.
  No readable source signs is an error.

Preview locally with `import --file FILE --at "0 80 0" --dry-run --sign-mode verify`. Live CLI sign
tasks require the NetEase `auth --connect --import-file FILE --import-at "0 80 0"` path. A plain
command export cannot carry sign edits.
On the NetEase transport, `write` uses the placement writer described below: it places each sign on
a temporary workbench, sends `BlockActorData(56)`, copies it to the target, restores the target
block id/states, then verifies both faces by a fresh read. Transports without the placement method
keep the older click-based fallback. The `NC_SIGN_PLACE=1` entry on `auth --sign` remains available
for a direct single-sign probe.
Live verification: on 2026-12-16 the 96×96 test structure at `200 -60 600` wrote and read back all
36 ordinary standing signs; every sign's FrontText and BackText matched on a fresh read (36/36).
The standalone placement probe also survived a reconnect. Wall signs and other sign variants are
not separately validated yet, and wax/styling remain out of scope.
The result counts edits sent and signs matching on both sides separately. A missing reply, mismatched
text, invalid target or skipped edit prevents a complete result. The offline fake link in
`tests/importer-sign-sync.test.ts` exercises the production packet codec. Check the sign again in a
separate session to test persistence.

## Content planning and reporting

The Electron bridge forwards lobby room IDs as strings, separately from rental numbers.
The risk notice is version 3 because imports can overwrite occupied container slots and sign text.
After placement, the `items` phase writes ordinary stacks to their original slots. Unknown
metadata, invalid slots and complex items are reported in `degraded`. Opaque item tags stay
with the stack through file conversion. Never flatten a tagged stack to an ordinary item.
Condition flags come from the block state when present. Result events count item command
receipts separately from command block sends. Neither confirms persistence. A partial result
needs inspection, including rejections that may mean no change. Reconnection keeps the last
completed batch and its counters. Test with `tests/importer-content.test.ts` and the importer
bridge, runner and NBT tests. Live persistence has not been verified by these offline tests.

## Waiting for op

A bot that joins a rental server is an ordinary player. `fill` / `setblock` need the `build`
permission, which the owner grants with `/op <bot>` — the client cannot grant it to itself. Without
this step every command comes back `executeResult=false`, which reads exactly like an unloaded chunk.

`runPlan` now waits before the first batch, in two layers:

1. **The permission table.** The server pushes PyRpc `PermissionStateInit` after `StartGame`; the
   payload carries this player's flags (`permission`, `teleport`, `mine`, `build`, `opencontainers`,
   …). `readPermissionState()` in `transport/netease.ts` finds it, accepting the flags as booleans
   **or** as `0/1`, and `transport.permissions()` exposes `{ build, teleport, raw }`.
   `build === true` skips the probe entirely.
2. **A harmless probe.** The table is only pushed at join time, so it cannot see a grant that
   happens later. The runner sends an in-place teleport —
   `execute run tp @a[name="<bot>"] <its own position>` — which changes nothing, needs no loaded
   chunk, and still requires the permission. Repeat every `NC_PERM_POLL_MS` (default 4000) until a
   batch comes back `ok`.

While waiting, the runner emits `{ type: 'permission', state: 'waiting' | 'granted' | 'timeout',
attempts, waitedMs }` and the panel prints "waiting for operator rights (attempt 3, 12 s) — run
/op <bot>". After `NC_PERM_TIMEOUT_MS` (default 120000) it throws, and `errorKind()` maps the
message to `kind: 'permission'` so the UI can say what to do. `RunOptions.waitForPermission = false`
skips the whole check.

If the payload shape ever changes, `readPermissionState` returns `null` and the probe path takes
over — never treat "could not parse" as "no permission".

## Pacing, tile teleports and the batch linger

Three waits used to stack up on every batch, and one of them was pure waste:

| wait | where | default now |
|---|---|---|
| command pacing | `CommandPacer` (runner) + `transport.pacer` | 2400/s (two pacers, so ~1200/s effective) |
| **batch linger** | `sendBatch` after `Promise.all` | **0** — was 1200 ms **per batch** |
| phase gap | between `prepare` / `place` / `restore` | 400 ms |

The per-batch linger was the reason a big structure took minutes: with 64 commands per batch, a
15 000-command import is ~250 batches, so 250 × 1.2 s ≈ 5 minutes of nothing. `sendBatch` now takes
`{ lingerMs }` and only the one-shot CLI paths pass it; between batches the next batch is already
queued, so waiting there bought nothing.

**No wait after a batch.** `NeteaseTransport.sendBatch` waits `options.lingerMs` (default 0) after a batch; it once ignored the option and always slept `NC_LINGER_MS` (1200 ms), which cost 1.2 s per batch again (`tests/importer-netease-transport.test.ts` locks it). Only the one-shot CLI paths pass `lingerMs`.

**Tile size.** `fill` boxes are cut at 16-block x/z edges (`DEFAULT_TILE`, one game chunk; `NC_TILE` overrides, 48 also works) and the boxes are ordered tile by tile (z tile, x tile, then y, z, x). The old 64 tile and the old y-first order made one batch span the whole structure width, so its centre was far from most of its commands and the far fills landed in unloaded chunks and were lost. A batch now stays within a tile or two of its `batchCenter`.

**Tile teleports.** The server only loads chunks around the player, so a structure wider than the
view distance cannot be `fill`-ed from one spot — the far batches come back `executeResult=false`
(measured: a whole large file rejected). `plan.ts` now records `batchCenters` (parsed from the
`fill` / `setblock` coordinates it generated), and `runPlan` moves the bot to a batch's centre when
it is farther than `NC_TP_RADIUS` (default 48) from where it stands, then waits
`NC_TP_BATCH_SETTLE_MS` (default 1000; it was 400 plus the 1200 ms linger that every batch used to wait, so a fresh chunk got about 1.6 s to load; 400 lost blocks, 1000 is the compromise and is untested on a live server). The command-block phase reuses the same `standing` position,
so it does not walk back to the original spot.

**Command blocks are distance-sensitive.** The server silently drops `CommandBlockUpdate` writes for
blocks farther than ~13 blocks from the player. The phase groups the blocks greedily within
`NC_CMDBLOCK_REACH` (default **10** — measured writes succeed up to 13, three blocks kept as margin
for the client/server position skew), teleports to each group, and flushes every
`NC_CMDBLOCK_CHUNK` (default **32**) writes with `NC_CMDBLOCK_GAP_MS` (default **150**) between.
`NC_CMDBLOCK_MOVE_MS` (default **250**) is the settle after each teleport.

Those four numbers are the write speed: with `reach 6 / chunk 16 / gap 300 / move 600` a few hundred
spread-out blocks took minutes because the greedy cover produced hundreds of groups. Raising reach
is the big win (area grows with the square), the rest is trimming. Do not "simplify" the grouping
away — the failure is silent.

## Watchdog and resume

Dropping the connection mid-import used to abort the run. Now:

- `runPlan` numbers batches across all phases and reports each finished one through
  `onBatchDone(n)`; `resumeFrom` skips the first *n* batches without resending them.
- Every batch races a `NC_BATCH_TIMEOUT_MS` (default 60000) watchdog, so a silently dead socket
  fails the batch instead of hanging the panel.
- `gui.ts` wraps the run in a reconnect loop: on a throw it closes the transport, waits
  `NC_RESUME_GAP_MS` (default 3000), dials again with the same identity and continues from the
  cursor, up to `NC_RESUME_TRIES` (default 3) times. Each retry is logged with the batch it resumes
  from.

## MCP check-num and the local solver (2026-12-22)

`GetMCPCheckNum [first, [smallSalt, ...]]` asks for the `SetMCPCheckNum [answer]` reply. The first
argument is not opaque: a hex-encoded, rotor-encrypted, zlib-compressed Python 2.7 module.
`src/importer/netease/mcp.ts` decodes it locally:

1. classic six-rotor `rotor.decrypt`;
2. zlib inflate;
3. mask the first 130 bytes with `0x9c`, then reverse the whole buffer;
4. custom Python 2.7 marshal: tag `M` is a code object with the field order in
   `McpMarshalReader`; tags `b`/`m` are RC4 strings with key
   `8d06e8c8b7d7b7284651ae04`; `b` strings go into the marshal string-ref table, `m` strings do not.

The `CalcCheckNum` code object carries the two per-challenge salts in `co_consts[2]` and
`co_consts[3]`. With `md5(salt1 + body + salt2)`:

```text
valM = md5(salt1 + smallSalt + "0" + salt2)                     # static client value c = 0
tmps = [((ord(c) * 2 + 5) ^ 255) for c in valM]
       + [engineVersion, osName, patchVersion, sys.platform,
          RUNTIME_PLATFORM, 12, localPlayerId]
h3   = md5(salt1 + "".join(str(x) for x in tmps) + salt2)
flag = setting.is_nolauncher() and not record.is_pccocos()       # false on observed Windows
sign = md5(salt1 + valM[16:] + "False[]3" + h3 + valM[:16] + salt2)
answer = [valM, sign, flag, [], "", "", 3, h3]
```

The protected runtime's third arithmetic opcode is XOR, not `&`; replacing `ord` with `len`
produced 248 per character (`(1 * 2 + 5) ^ 255`). The boolean expression is `and not`, not `or`.
Both pre-update live vectors in `tests/importer-mcp.test.ts` reproduce the client's h1/h2/h3
exactly; they are evaluated with a frozen copy of the old environment. After the 2026-12-22
evening client update, the official Windows values are engine `3.10.31.303787`, patch
`3.10.32.303812`, `windows`/`win32`, runtime platform `0`, check version `3`. An official
`GetStaticCheckNumClient("testsalt")` result (its value and salts are kept
in a local file only) is checked as well. A client update can change these values: re-read
`record.get_engine_version()` / `record.get_patch_version()` and the module salts, then update
this constant and its tests.

`answerCheckNum` in `transport/netease.ts` now computes the reply locally and sends
`checkNumReply(answer)` — `["SetMCPCheckNum", answer, null]`; the answer list is the RPC argument
list and is not wrapped again. The old gateway call was removed: a live join on 2026-12-22 reached
`GetMCPCheckNum` and `POST https://g79apigatewayobt.minecraft.cn/api/phoenix/transfer_check_num`
answered HTTP 404 with an HTML "404 Page Not Found". That path belongs to a third-party phoenix
relay (the reference implementation points it at `prism.adblanlu.qzz.io`), not the official
gateway, so it was never a usable official route and `transferCheckNum` in `naccount/api.ts` was
deleted. No relay is contacted.

The `localPlayerId` input is the mod API's player id: the StartGame `entityId`
(`entityUniqueId` in the transport), the same value the join burst sends as `playerId` in its
`ModEventC2S` messages. It is not the packet-level runtime entity id. `NC_MCP_PLAYER_ID` overrides
it for A/B probing. The official script calls `client.extraClientApi.GetLocalPlayerId()` here.
On the updated 2026-12-22 client, a probe reading that value from inside a normal Python game
callback (the `Update` function) returned the StartGame `entityId`, and the client's own
`GetCheckNum("testsalt")` vector reproduced exactly when `localPlayerId` was set to that same
value. A Frida call from an external, non-game thread still returned `-1`, so probes have to run
inside the game's Python callback context. A live join also shows the server's
`VoicePlayersUidSyncClientEvent` carrying the same `playerId` as the StartGame `entityId`.
The server's accept/reject signal for the answer has not been isolated (no ack was seen after
the reply), so that remains the live check. The temporary `/tmp/mcp-compare.log` diagnostics
were removed with the gateway comparison.

## Environment variables

Config: `NC_STATE_DIR`, `NC_DEVICE_ID`, `NC_DEVICE_UDID`, `NC_DEVICE_KEY`, `NC_DEVICE_UNIQUE_ID`, `NC_CLIENT_IP`, `NC_LINK_PRIVATE_KEY`, `NC_LINK_KEY_FILE`, `NC_KEEP_DEVICE_ID`,
`NC_SELF_SIGNED_ID`, `NC_PASSWORD_FILE`, `NC_RISK_COOLDOWN_MS`, `NC_ENGINE_VERSION`, `NC_PATCH_VERSION`.

Permission: `NC_PERM_POLL_MS`, `NC_PERM_TIMEOUT_MS`.
Live-server switches (behaviours a live run has to confirm): `NC_AI_PREFIX=0`, `NC_AI_WRAP_BOT=0`, `NC_JOIN_EMPTY_E=0`, `NC_JOIN_LOWER_MODULES=1`.
Resume: `NC_RESUME_TRIES`, `NC_RESUME_GAP_MS`, `NC_BATCH_TIMEOUT_MS`.

Tiles: `NC_TILE`, `NC_TP_RADIUS`, `NC_TP_BATCH_SETTLE_MS`, `NC_CMDBLOCK_REACH`, `NC_CMDBLOCK_CHUNK`,
`NC_CMDBLOCK_GAP_MS`, `NC_CMDBLOCK_MOVE_MS`, `NC_CMDBLOCK_SETTLE_MS`, `NC_CMDBLOCK_LINGER_MS`.

Timing: `NC_TP_SETTLE_MS`, `NC_CMDBLOCK_SETTLE_MS`, `NC_CMDBLOCK_LINGER_MS`, `NC_CMD_GAP_MS`,
`NC_CMD_TIMEOUT_MS`, `NC_LINGER_MS`, `NC_JOIN_GAP_MS`, `NC_MOD_SETTLE_MS`, `NC_READY_TIMEOUT_MS`,
`NC_CONNECT_TRIES`, `NC_CONNECT_GAP_MS`, `NC_GAP_MS`, `NC_SIGN_CLICK_MS`, `NC_SIGN_LINGER_MS`, `NC_SIGN_SEND`,
`NC_INV_WAIT_MS` (wait for a window-0 inventory refresh before clicking a block; default 800).
Item cleanup: `NC_KILL_ITEM_INTERVAL` (seconds; default 30, clamp 1–300; `0` disables). At batch/group boundaries the runner sends `kill @e[type=item]` once the interval has elapsed. The selector is global, not limited to the target area.

Transport/protocol switches: `NC_CHECKSUM`, `NC_AUTH_TICK_MS`, `NC_AUTH_TOKEN_ALG`, `NC_AUTH_FORM`,
`NC_AUTH_TOKEN_ENC`, `NC_JOIN_MCP`, `NC_MCP_PLAYER_ID`, `NC_LINK_*`, `NC_HANDSHAKE_UNCOMPRESSED`, `NC_MAX_DROPS`.

Debug: `NC_DEBUG`, `NC_SHOW_PYRPC`, `NC_SHOW_UPDATE`, `NC_CRYPTO_DEBUG`, `NC_LINK_DEBUG`,
`NC_AUTH_DEBUG`, `NC_OUT_DEBUG`, `NC_BATCH_DUMP`, `NC_INFLATE_DUMP`, `NC_INV_DUMP`.

Item-stack probes: `NC_CONSOLE_DEMO=1` with `NC_CONSOLE_TARGET=x,y,z` and `NC_ANVIL_NAME=<name>`
renames one item and clones the chest to the target (`NC_CONSOLE_FLOOR` selects the floor material,
default `minecraft:stone`); `NC_READ_CHEST_AT=x,y,z` with `NC_EXPECT_CHEST_NAME=<name>` opens an
existing chest, reads its slots, and checks that the item NBT buffer contains the expected name.
Both still use `--stack-probe` as their entry point.

Sign probes: `NC_SIGN_PLACE=1` with `auth --sign "x y z" --sign-text ... --sign-back ...` places the
sign with a held oak_sign and writes it. `NC_SIGN_ITEM_SLOT` and `NC_SIGN_ITEM_ID` (network id,
default 391) override the inventory item used for the trial; `NC_SIGN_REQUIRE_EDITOR=1` makes the
flow fail unless `OpenSignEditor` is actually received (the server does not send it in practice).
`NC_READ_SIGN_AT=x,y,z` with `NC_EXPECT_SIGN_FRONT` / `NC_EXPECT_SIGN_BACK` (and `--stack-probe`)
re-reads a sign and requires both faces to match.

## Troubleshooting

| symptom | first thing to check |
|---|---|---|
| lobby: `501 物品还未获得` | 0.10.0 automatically claims the free room component before entry. If 501 persists, check the claim result and room ID, or join once with the official client |
| lobby: `22 您的帐号在另一处登录` | first check the claim signing variant (`pe-purchase-item` requires `tok17(md5(token), path, body)`); if correct, the same account is signed in elsewhere — sign it out first |
| lobby: nothing works but `tp` does | `setblock`/`say` may be rejected because the target block is unchanged — verify at a known-air position first |
|---|---|
| child exits with `导入器还没构建` | `npm run importer:build`, then confirm `dist-importer/importer/cli.js` exists |
| `无法安全存储凭据` | `safeStorage` is unavailable on this machine; the app refuses to store secrets |
| error `kind: risk` | the account hit risk control: stop, verify manually, then `rm` the marker / wait out `NC_RISK_COOLDOWN_MS` |
| `缺少链接握手的私钥` | import the link key in the panel (it is not shipped) |
| `设备注册失败` | the device registration was refused: check the reply text; as a fallback give `NC_DEVICE_*` of a device you own |
| `verify_sms` says the code is wrong | the code is single-use and short-lived; request a new one. If you changed the phone number: `importer:login` uses the SAVED number, so the panel now saves the typed number/account before it logs in (before 0.8.0 the code was sent to the new number and checked against the old one) |
| every command `rejected` | first check op (see "Waiting for op"), then whether the bot reached the area — look for `[tile] → x,y,z ok` lines |
| no `[tile]` lines at all | the structure is small enough to fit in `NC_TP_RADIUS` (only the opening teleport runs), or the bot name in `@a[name=…]` does not match |
| `kind: permission` | the bot has no rights yet: `/op <bot>` in the game, then retry |
| import "finishes" but chat shows nothing | `NC_DEBUG=1` and look for `[raw] → id=78` and the flush |
| the progress bar never fills even though the import finished | `progress.done` and `progress.total` must be the same unit (commands); a batch counter against a command total never reaches it |
| chain request fails with a strange id | the 19-digit id passed through as a number; pass it as a string |

## Where the user-facing text lives

`README.md` has a section **导入到游戏（可选，风险自负）** that covers what this module does, how
credentials are stored, and the five risks a user accepts by using it (account risk, only on servers
you own, server load, block entities that cannot be written, and the do-not-bypass rule for the risk
breaker). Keep it in sync with the code: if the credential storage, the op-wait behaviour or the
rate limit changes, that section is wrong until it is updated.

## Licensing

The project is MIT. The parts of this module that were ported from public MIT projects are listed,
file by file, in `THIRD-PARTY-NOTICES.md` at the repository root — update that table when you port
more code, and keep the MIT notice with it. Credentials, captures and session files never belong in
git (`.gitignore` covers `session*.json`, `*.hexlog`, `dist-importer/`).

## Verified end to end

On 2026-12-09 the whole flow ran on a live rental server with the default settings (none of the `NC_AI_*` / `NC_JOIN_*` switches set): device registration, uplink-SMS sign-in, the link handshake with a user-imported key, chain, join, blocks, command-block contents and command execution. So the leading `e` message, the capitalised module names and the `execute run` prefix are known to work; whether each one is *required* is still untested.

## PlayerAuthInput: why the player must send it

Bedrock movement is client-authoritative: the server derives a player's position, facing and physics
**only** from `PlayerAuthInput(144)`. Until 2026-12-13 this importer never sent one (an earlier attempt
used packet id `0xaf`, which is a different packet entirely), and the consequences were:

- the bot floated — the server kept dragging its position down;
- the skin never loaded in the player list;
- `tp <bot> <pos> facing <target>` had no effect;
- block-entity edits were judged "player is not next to the block" and silently dropped.

**Correction, measured 2026-12-13 (evening):** the skin missing from the player list had a second,
independent cause — the `clientData` we signed carried `SkinResourcePatch: ""`, so the player had a
texture but no geometry to draw it with. Sending `PlayerAuthInput` does not repair that. The default
is now the standard `geometry.humanoid.custom` reference (an id, not an asset); a captured template
still wins over it. So "the avatar does not load" is **not** a reliable sign that the bot has not
finished joining, and it was never evidence about block-entity writes either way.

The packet is 92 bytes with no input flags. Two details are not in the public protocol tables:

1. **One extra reserved byte after `delta`.** The field order below `interactYaw` is
   `tick (varuint64) → delta (vec3) → reserved (bool) → [4 optional branches, each present only when
   its `input_data` bit is set] → analogMove (vec2) → cameraOrientation (vec3) → rawMove (vec2)`.
   Omitting the reserved byte shifts everything after `delta` by one and the server answers
   `Disconnect(180)` within a second.
2. **`InputFlagStartFlying` (bit 42) must be set on every frame.** Without it the server refuses to
   treat the player as flying and keeps pulling the position down. Sending that bit alone is not
   enough: on 2026-12-17 `UpdateAbilities(187)` still reported `flying=false` and the player sank a
   block every few seconds until the bot also sent `RequestAbility(184)` for ability 9 with a
   **ZigZag-encoded** ability id (raw 9 decodes as -5 and is dropped). After the corrected request,
   the marker test stayed at the same block through three seconds, and `flying=true` was confirmed.

`input_data` is **not** a bitfield on the wire: it is a count followed by the ids of the set flags
(`varuint32 count`, then `zigzag varint32` per id). Sending zero flags is one byte, `00`.

Two more facts about interactions (measured, not documented):

- A `ClickBlock` only commits if **two more `PlayerAuthInput` frames** follow it (v1.20.50+).
  Sending the click alone leaves the edit session open but uncommitted.
- Stand **in front of** the target block, one block lower, and face it. Standing inside the block,
  or not facing it, makes the server ignore the interaction.

- `BlockPickRequest(34)` carries its `BlockPos` as three ZigZag varints. Its Y must be ZigZag too;
  writing Y as unsigned pointed the pick at the wrong block. A corrected request returned the
  source block's picked item with its `Items` NBT and a `(+DATA)` marker in the display lore.

`MobEquipment(31)` is also required: without it the server's idea of "what this player is holding"
stays at its default, which shows other players a bot holding an item forever and can make a
`ClickBlock` count as "using an item" rather than "editing a block".

## Command blocks must target a loaded chunk

`CommandBlockUpdate(78)` writes the block's content, but the command it holds runs on the **server**.
A command that targets coordinates outside the bot's loaded area fails silently and the block looks
"empty" even though it was written correctly. When testing, point the command at a block adjacent to
the import site — that mistake cost an hour on 2026-12-13.

Also: `setblock` needs the full block id. `standing_sign` is rejected by the server; the working form
is `minecraft:standing_sign`.

## Prior art: a packet that was identical and still rejected

A login rejection (reason 246) once looked exactly like the sign problem does now: every layer that
could be observed matched the working client — RakNet handshake datagrams, fragment count and sizes,
the compressed stream, the chain signatures, the client data key by key — and the server still said
no. The cause was one field with the wrong *alphabet*: the JWT header's `x5u` (the client public key)
was written with base64url (`-` `_`) where the server decodes standard base64 (`+` `/`). The bytes
looked like a key and decoded to nothing, so the chain was rejected as a whole.

Two lessons carried over to the current work: comparing structure is not comparing meaning, and a
rejection with no error text is usually a *semantic* mismatch rather than a missing packet.

Two facts about joining this server came from the same investigation and are worth keeping:

- it does not send the vanilla `StartGame`; the join is triggered by a different packet, and the
  follow-up burst has to go out **immediately** after it, or the server answers with a kick hint;
- joining is allowed to be retried — a handful of attempts, spaced by seconds — and the second
  attempt is often the one that lands.

## Keeping the login alive

The chain is `mpay login → uni_sauth → pe-authentication`, and only the last hop's token (`uid` +
`token`) used to be kept. That token lives for tens of minutes, so every expiry meant another SMS
code even though the mpay session underneath (`sdkuid` + `mpayToken`) outlives it by hours.

Both are now stored — in the CLI cache and, encrypted, in the app's own session file — and an
expired token is renewed by replaying `uni_sauth` and `pe-authentication` with them, without the
phone. Only a dead mpay session falls back to asking for a code. One caveat: the code that writes
the cache must keep these fields when it refreshes the token, or the next expiry loses the seed.

## Facts measured against a standard (non-NetEase) server

These are **not** evidence about the NetEase rental server, which differs from a standard server in framing, protocol numbers and command receipts. Nothing here may be used to decide how NetEase behaves.

The offline transport targets any Bedrock server; running it against a dedicated server on
2026-12-13 turned up these, all of which cost time to find:

- **RakNet's own protocol number is not the Bedrock one.** Vanilla servers want `11` (the rental
  server wants `8`); passing the Bedrock protocol version instead produces
  `IncompatibleProtocolVersion (0x19)`, which looks like a handshake timeout.
- **Batch framing differs.** A standard server (protocol >= 818) sends `0xFE | [varint len][packet]`
  before compression is negotiated and `0xFE | alg | deflate(...)` after, with **no total length**
  and **raw deflate, not zlib**. The NetEase build wants `0xFE | alg | total length | ...`. Getting
  this wrong makes the server drop every batch silently.
- **`SetLocalPlayerAsInitialized` (0x71) is what starts the world.** Until it is sent, no chunks
  arrive at all.
- **Both positions in `StartGame` can be sentinels.** A dedicated server sends
  `player_position = (0.5, 32769.6, 0.5)` and `spawn_position = (0, -16384, 0)`; the real position
  only arrives in `MovePlayer(19)`, typically after a teleport. Reporting a sentinel back in
  `PlayerAuthInput` is a good way to never be treated as a player.
- **`input_data` has two encodings in the wild**: a count followed by flag ids (what the rental
  server accepts) and the schema's `varint128` bitflags. `NC_AUTH_BITSET_STYLE=varint` switches.
- **A vanilla server sends no `CommandOutput`** for commands from this client. Receipts must not be
  invented: before this was found, every command reported `ok` because the transport never waited.
- **Item ids are per-version data, not constants.** `minecraft:oak_sign` is `383` in 1.21.93
  (minecraft-data, MIT); a transaction carries an item instance, not just an id
  (`network_id`, `count`, `metadata`, `has_stack_id`, `block_runtime_id`, then a length-prefixed
  extra block).

## Item stacks and anvil rename (measured 2026-12-15)

The `ItemStackRequest` channel is no longer just a guess. Against the live rental server:

- The packet id is 147 and the request body is now verified: request ids use the raw `4n+1` values
  the real client sends (`5, 9, 13`), actions use the standard take/place/consume/optional layout,
  and `custom_names` + `cause` follow them. Every response is an `ItemStackResponse(148)` with
  `status=0`.
- The anvil flow works: take the item into the cursor, place it in anvil input, then one
  `CraftRecipeOptional` + `consume` + `place` request renames it. The third action must place the
  result back into the **source slot**; placing into the first empty slot answers `status=50`.
  The third 148 lists the new stack id and `custom_name` (container 12, same slot).
- The anvil, smithing table and enchanting work in every non-spectator mode. Some modes charge an XP
  level for anvil naming; without one the server can reject the third anvil request with `status=9`
  (`InvalidCraftResult`), which looks like an invalid name but is not. The bot therefore stays in
  creative flight and still tops up one XP level before naming as a safeguard.
  `ensureAnvilExperience()` sends `xp 1L @s` immediately before each console naming operation; the
  importer already requires command permission for `setblock`/`replaceitem`. A live test with the
  bot at zero XP then created the combined named/enchanted/trimmed item successfully.
- Opening a chest after the anvil works, but **not while holding a stale snapshot of the renamed
  item**: its NBT and stack id changed, and the server answers with a window-0 inventory refresh
  instead of `ContainerOpen`. Use an unchanged hotbar item (or a genuinely empty hotbar slot) to
  open the chest, then take/place the renamed item by its new stack id. `place` into an occupied
  chest slot also answers `status=50`; use an empty slot.
- `ContainerOpen` is packet 46 and `ContainerClose` is packet 47. Closing the anvil does not make
  the server resend window 0; `replaceitem` as a trigger sends an empty window-0 snapshot.
- The console workbench flow (`setblock` a platform, anvil rename, open chest, stack move, clone)
  now completes on the live server and logs `consoleImport ok`. A new session then read the target
  chest back: slot 1 held the renamed item with its 87-byte NBT buffer containing the expected
  custom name.
- The importer uses this workbench for supported container items with NBT (the GUI/CLI live paths
  pass `nbtItems: true` to the planner): `tag.display.Name`, `tag.ench`, `tag.Trim`, and combinations
  of those fields. Zero-valued server bookkeeping fields `tag.RepairCost` and `tag.Damage` are
  tolerated because they add no user-visible data; non-zero values still degrade. Default
  block-item `Block` records generated for plain items (a standing bell with direction 0, or
  state-less blocks such as conduit) and zero-valued banner `tag.Type` are also tolerated;
  other block states and non-zero banner types still degrade. The whole container is rebuilt on
  the workbench — ordinary stacks via `replaceitem`, named stacks via the anvil, enchantments via
  `/enchant`, trims via a smithing table — then copied to the target with the source container's
  block states. Planning gives those
  items a `consoleContainers` task and the runner counts their slots in
  `containerSlots`/`itemSlots`. Supported container types are chest, trapped chest, barrel, hopper,
  dispenser, dropper, and all 16 dyed shulker boxes plus the undyed and base shulker IDs (capacity is
  5/9/27 per `CONTAINER_SIZE`). Supported nested container items use the recursive +DATA path below;
  nested items with other display data, shulker-inside-shulker, unknown tags and container types
  outside that set still degrade. Enchanted/trimmed stacks must be count 1, and conflicting or
  over-level enchantments are rejected at planning time.
- Reading a pre-existing chest after a reconnect has one extra wrinkle: the server does not resend
  `UpdateBlock` for a block that was already there, so its runtime id is unknown. A temporary chest
  next to it (same state) yields the chest runtime id; clicking the target with that id opens it.
  The old probe then removes the temporary block and the temporary floor used to stand on. The
  fixed-console path avoids touching the target at all: it reuses the runtime id learned from the
  source chest and stands on an existing adjacent block (`x-1`, `x+1`, `z±1`, or the chest top).

### Enchantments and armor trims (measured 2026-12-16)

- The fixed console now carries a smithing table (`layout.smithing`), separate from the anvil,
  source chests, signs and their standing positions. The table is placed once with the console
  platform and removed by the same cleanup command.
- `tag.ench` is applied with `/enchant`. After a command changes an item, the server sends a
  NORMAL `InventoryTransaction` (30) whose window-0 Container action carries the new stack id and
  NBT; the transport applies that action to its local inventory. Without this the next stack
  request still uses the old id and fails with status 49.
- A trimmed item is rebuilt in the same workbench. Inputs are placed as armor→container 3 slot 51,
  material→container 4 slot 52, template→container 62 slot 53; `CraftRecipe` uses recipe network
  id 1082 (from this server's CraftingData, overridable with `NC_SMITHING_TRIM_RECIPE`), then
  consumes one of each and writes the CreatedOutput (container 61 slot 50) back to the player's
  hotbar work slot. Source containers are 29 for the hotbar work slot and 12 for temporarily
  staged main-inventory trim ingredients; direct `place` actions are used because the cursor
  destination is rejected after a command-driven item update.
- Planner, inventory transaction parser, console layout and the `tests/fixtures/enchant-trim-test.bdx`
  fixture are covered by unit tests. The fixture was imported live at `[245,-40,645]`; the chest at
  `[246,-39,646]` was read back after a fresh reconnect with all three items:
  - slot 0: diamond sword, `ench` sharpness 5 + unbreaking 3;
  - slot 1: diamond chestplate, `Trim` material `gold` / pattern `sentry`;
  - slot 2: plain apple ×5.

### Additional container types (measured 2026-12-16)

- Stack-request container ids are not the same as window types, and the protocol-898 server uses
  different ids from newer Bedrock enum tables. Measured: chest / trapped chest / hopper / dispenser
  / dropper → `container 7`; barrel → `container 59`; every shulker box → `container 31`. Window
  types observed: chest/barrel/shulker `0`, hopper `8`, dispenser `6`, dropper `7`.
- The planner now accepts all shulker box colors, plus the shulker block-entity `facing` field, and
  the console batch maps each task's `block.id` to the measured stack container id. The source
  container is created with the target block type and states, read back, and only then copied.
- Live verification: `compat64.bdx` imported at `[450,-60,800]` with 56 console workbench containers
  (seven per container type), zero degraded blocks, 136/136 item slots, 120/120 container slots,
  zero rejected/timeouts and `importComplete=true` (about 8.4 minutes). The earlier failure at
  `302,-59,720` was the zero-XP anvil case described above, not a container-id problem.

### Nested container NBT via creative +DATA (measured 2026-12-17)

- `BlockPickRequest(34).selected_slot` is the **currently selected** hotbar slot, not a destination.
  Selecting a different slot first (MobEquipment 31) is required before the pick request. The new
  `NeteaseTransport.pickBlockWithData` does that selection, and `pickBlockItemWithData` waits for
  the picked stack and parses its block-entity NBT.
- A +DATA item can be moved into an open container with a direct `ItemStackRequest` place:
  source container `29` for the selected hotbar slot, destination `stackContainerForBlock` value
  (`7` storage/hopper/dispenser/dropper, `59` barrel, `31` shulker box). The source slot becomes
  empty and the destination stack keeps its whole NBT. The server adds
  `display.Lore = ["(+DATA)"]` to the picked item; a nested block item also carries `Block` (its
  block id/states) and `tag` (the block-entity NBT, including `Items`). The low-level sequence is
  `pickBlockItemWithData` + `insertHotbarItemIntoOpenContainer`; `pickBlockWithDataIntoContainer`
  performs pick/open/place/close for a target block in one call.
- Live source matrix: chest, trapped chest, barrel, hopper, dispenser, dropper, `shulker_box`,
  `undyed_shulker_box` and all 16 colored shulker boxes were placed with a known item, picked with
  +DATA, inserted into a chest, reopened and compared byte-for-byte. Every one preserved `Items`
  containing the known item. Live target matrix: a +DATA chest item was inserted into every one of
  those 24 target container types; all answered `status=0` and the reopened slot matched. This
  required the measured destination ids above.
- Additional source blocks tested with +DATA: furnace, blast furnace and smoker (`Items`), brewing
  stand (`Items`), chiseled bookshelf (with a valid book; `Items`), jukebox (`RecordItem`), lectern
  (`book`), decorated pot (`item`), campfire/soul campfire, beacon, command/repeating/chain command
  blocks and structure block all returned block-entity NBT. Structure block settings are handled
  separately through `StructureBlockUpdate(90)` (below); the other blocks are not in
  `CONTAINER_SIZE` and are not planned for import yet.
- A shulker box item inside another shulker box is rejected by the server (`ItemStackRequest`
  status 55). `nestedContainerProblem` rejects that at planning time and the workbench builder
  refuses it instead of flattening the item.
- Importer integration: a container block item with `Block.states` and `tag.Items` becomes a
  recursive `ConsoleItemSpec.nested`. The fixed-console batch path builds a temporary inner block
  on the platform, fills ordinary items with commands, special items through the existing
  workbench, recursively builds deeper nested items, picks the finished block with +DATA, and moves
  the item into its parent slot. `ConsoleItemSpec` keeps the `Block.states` so chest facing and
  similar states survive.
- Live nested test: a chest containing a red shulker box whose slot 1 held a chest with 2 apples
  was built with `consoleContainers`; the result was `ok`, and after `endConsole` a fresh clone of
  the target was read back with the red shulker's nested chest NBT intact. The fully nested item
  had `(+DATA)` lore added by the server. A second live run placed a diamond sword with
  `display.Name = "Nested Blade"` and Sharpness II inside the nested shulker box; the clone
  readback preserved both `display.Name` and the `ench` list.
- Limits: nested items whose block NBT carries unsupported fields (for example `display.Name` on
  the nested container) still degrade. The single-container `consoleContainer` fallback only
  accepts non-nested items; imports use the fixed-console batch path. Each nested stack occupies one
  outer slot in the confirmation and item totals. The data bar counts the nested container item
  and recursively counts nested containers and named, enchanted or trimmed items inside it.
  An item with several of these properties counts once.

### Structure block settings via StructureBlockUpdate(90) (measured 2026-12-24)

- A `structure_block` cell with BDX `entityNbt` is no longer degraded. The plan keeps its block
  state in the initial place phase and records a `StructureBlockTask` with the original actor NBT,
  after moving only its `x`/`y`/`z` fields to the destination. It does not create an extra structure
  block.
- After placement, `NeteaseTransport.writeStructureBlocks` builds the protocol-898
  client-to-server `StructureBlockUpdate(90)` and sends it while standing near the block. It carries
  the structure name, filtered name (empty unless the BDX has one), dataField, mode, include-players
  and show-bounding-box flags, palette name, ignore flags, size, offset, last editor id, rotation,
  mirror, animation mode/seconds, integrity, seed, pivot, redstone save mode, trigger and waterlogged
  flags. **`StructureBlockType` and `RedstoneSaveMode` are signed zigzag varint32s.** Sending mode 1
  as a plain varint made the server read `-1` (invalid) and switch the block to Data mode; this was
  the cause of the first wrong readback.
- The server replies with a `BlockActorData(56)` update for the target. The runner compares
  `structureName`, `data`, the three sizes and the three offsets against the source and stops the
  import on a mismatch. Live test at `210,150,210` using the authentic structure block in
  `tests/fixtures/test_structure.mcstructure`: the readback had block state `save`, `data=1`,
  `structureName="mystructure:test_structure"`, size `3/3/3`, offset `0/-1/0`, integrity `100`,
  `showBoundingBox=1` and the source `lastTouchedPlayerId`; result `ok=true`, no degraded blocks.
  MCP was answered locally during the same connection.
- Modes: the same live path was also tested with two adjacent structure blocks in `load` and
  `corner` modes. Both returned the requested `data=2`/`data=3`, their block states matched, and the
  result counted 2/2 confirmed structure blocks. Save mode was tested earlier.
- Limits: packet 90 has no wire field for the NBT-only `removeBlocks` flag and `isPowered` is a
  runtime redstone state. A follow-up probe sent the full actor over `BlockActorData(56)` after
  packet 90; the source `removeBlocks=1` did not appear in the authoritative actor (it read 0), and
  the extra 56 produced no readback, so that route is not used. A source structure block with
  `removeBlocks=1` remains unconfirmed. This path restores existing structure blocks in a BDX, not
  structure-block items in containers.
- The native banner-pattern / player-head item experiment remains parked behind
  `NC_NATIVE_NBT_PROBE=1`. Its live tests showed the server's authoritative actor after the
  `BlockActorData(56)` write (and after an interaction click) still had no `Patterns` or
  `SkullOwner`, and `+DATA` returned no such fields. By default those items still degrade.

### In-game progress panel (measured 2026-12-16)

- `NeteaseTransport.actionbar()` sends a multi-line `titleraw @a actionbar`; each line is a rawtext
  component, with `{"translate":"\n"}` between lines and `§` colour codes inside the text. The
  action bar carries up to five lines:
  `ＭＣＣＳ 结构导入 | 阶段 物品 | 剩余 06:18 | 已用 03:12`, a block bar, an item bar, a data bar
  (NBT items + sign NBT + command blocks whose command text is non-empty), and a stats line with
  containers / slots / commands / signs / content command blocks / retries / rejects. Empty command
  blocks are written with their update packet but excluded from the data bar and the command-block
  count on the action bar. The confirmation page counts all planned command blocks, including empty ones.
- Rawtext rows start with `§6§lＭＣＣＳ` and use no square brackets around the title or bars;
  block/item/data bars use 80 `▏` cells with aqua / green / light-purple fills, yellow leading
  segment, dark-gray remainder. The title is format-neutral: direct `.bdx`, `.mcstructure` and `.mcsim` files
  all use the same `cells → plan` path, so the panel says 结构导入 rather than naming BDX. Rows
  whose total is zero are omitted (for example a run with no items loses the item row; the data row is hidden
  only when there are no NBT items, sign tasks or non-empty command blocks).
- ETA replaces elapsed as the primary clock. It is estimated from measured per-command /
  per-container / per-sign durations with initial values of 40 ms / 9 s / 3 s and 100 ms per
  content command block, and pending phase work is included. The display shows `剩余 MM:SS` (no `~` prefix) and falls back to `--:--` until
  work is scheduled. `已用` remains a secondary value in white.
- Long workbench phases keep a heartbeat (default 1500 ms, `NC_ACTIONBAR_HEARTBEAT_MS`) so the
  panel does not fade during slow container work. Normal updates are throttled by
  `NC_ACTIONBAR_INTERVAL_MS` (default 600 ms). Set `NC_ACTIONBAR=0` to disable the HUD; HUD commands
  are paced and never fail an import.
- The container retry counter (`Transport.retryCount()`) is shown in the stats line. Source opens
  and content readbacks re-read the current `blockRids` entry on every attempt, fall back to the
  placement RID, and retry up to five times. This removes intermittent `源容器打开失败` / `回读失败`
  failures after smithing or anvil operations.
- Live verification after the server reset (manual op restored, new server address discovered by
  search): `MCCS-panel-test.bdx` imported 56 blocks, 8/8 item slots and 5/5 NBT items in 23.2 s
  (the same file took about 51.7 s on the earlier, already overloaded server). A sign-only plan
  matched 2/2 signs; a command-block plan executed its content and reported `数据 1/1` /
  `命令方块 1/1` while an empty command block in the same plan stayed out of both counters.
- Final 0.10.0 validation: the 64×64 combined sample `MCCS-integrity-64.bdx` imported successfully
  with 5328 blocks, 4 containers / 14 item slots (9 NBT items), 6 double-sided signs and 6 command
  blocks (4 with content, 2 empty). The confirmation page reports 14 container slots, and the run
  completed without degraded blocks; the command-block content path was also verified separately
  by activating a test block and observing its marker block.

### Dropped-item cleanup (2026-12-24)

- `runPlan` starts an interval at the permission gate. At every phase batch and between long
  console/sign/command-block/structure-block groups it calls `maybeCleanItems`; if
  `NC_KILL_ITEM_INTERVAL` has elapsed, it sends the literal `kill @e[type=item]` and resets the
  interval. Default is 30 seconds; values are clamped to 1–300 seconds, and `0` disables it.
- The cleanup is skipped for `signMode=verify`. Rejected/no-op cleanup commands are logged once and
  never abort the import. Because the command is global, it can also clear item entities outside the
  target area; set `NC_KILL_ITEM_INTERVAL=0` to turn it off.
- The cleanup is checked at batch/group boundaries, so one long in-flight transport call is not
  interrupted mid-way. A unit test uses a delayed mock batch to assert that the command is sent
  after the interval. The t4 baseline above finished in 5.18 s, so its default 30 s interval did
  not fire during that run; the cleanup command itself is therefore covered by the unit test, not
  by a live item-entity observation.

### Large-structure baseline and target ticking (measured 2026-12-24)

- `t4_200x200.bdx` (41,761 non-air blocks, 846 commands, 14 batches) imported at
  `(210,150,210)` with the target platform at high altitude. The runner result was
  `ok=true`: 846/846 commands accepted, 0 rejected, 0 timeouts, `summary.ms=5178` — about
  **8,065 blocks/s** and 163 commands/s end to end (permission wait, target-ticking setup and
  the 1.2 s load wait included; the 169 separate cleanup fills afterwards are not included).
- The target covers 13×13 = 169 chunks. The old target-ticking code skipped any target over 100
  chunks, and the test run then lost 318 of 846 commands as chunks unloaded. `beginTargetTickingArea`
  now partitions the rectangle into strips of at most 100 chunks (up to 8 areas). For this target
  it created `mcsimtarget1` (x 208..415, z 208..303) and `mcsimtarget2` (z 304..415); both adds
  succeeded and the retry produced no rejected commands. Stale target areas are removed at the
  start and end of the run.
- The spawned platform was removed afterwards with 169 chunk-aligned `fill ... air` commands; all
  succeeded. This cleanup is separate from the periodic dropped-item cleanup below.
- Existing 100×100 baseline (10,841 blocks, 246 commands): 3.84 s. The 200×200 result above is
  the current large-structure end-to-end measurement. The progress panel learns command timing from
  its first batches; its conservative 40 ms initial command estimate was not changed.

### Import speed and command-block safety (measured after reset, 2026-12-16)

- The NetEase transport already paces commands; the runner no longer applies a second 2400/s pacer
  for ordinary plans. Plans containing command blocks keep the old paced path until their 78-content
  writes are re-verified; the final 64×64 sample with six command blocks and the smaller content
  probe both passed, while a command-block-heavy large structure was not rerun.
- When the target ticking area is active (structure fits in 100 chunks), ordinary plans skip the
  per-batch teleports because the whole target stays loaded. Plans containing command blocks keep
  the old per-batch teleports; the 64×64 combined sample passed with this path.
- The target ticking area now stays active through the command-block content phase, including the
  final flush and `NC_CMDBLOCK_LINGER_MS` wait; it is removed only after the 78 packets are sent. The
  previous order removed the area before the content phase, which could silently drop contents for
  large command-block structures.
- NBT items: hotbar clear/set is one command batch, all enchant commands for an item are sent in one
  batch and the final inventory NBT is verified, fixed waits and polling intervals in the
  workbench/container paths were reduced, and already-at-target console moves are skipped.
- A regression test covers the target-ticking cleanup order for command-block plans.
- Fresh-server checks: a 100x100 ordinary structure (10,841 blocks, 246 commands) imported in
  3.84 s with 0 rejected / 0 timeout and `importComplete=true`; command-block content was verified
  by activating it and observing the marker block it set. Large command-block structures were not
  run again in the same pass (the server had just been reset after command-block overload).

### Fixed console batches (measured 2026-12-16)

- One import opens one **fixed console** at the centre of the structure, `min(planTop + 16, 300)`
  above the target, and keeps it loaded with a named ticking area (`mcsimconsole`, circle radius 1)
  for the console/sign phases. The robot processes up to four source chests (or four source signs)
  there, then visits the target for each one.
- The **initial placement** phase uses a temporary rectangular ticking area `mcsimtarget` covering
  the target chunks (skipped when it would exceed the 100-chunk limit) plus reliable, server-position
  verified teleports per command batch. The runner only relies on tickingarea without `preload` as
  a keep-alive; it still teleports per batch. `tickingarea add … true` is rejected by this rental
  server, so the code does not send it.
- Workbench operations must **not** trust the last window-0 snapshot for choosing empty slots or
  the opening item: after an anvil closes the server sends partial window-0 contents. The console
  session captures one full 36-slot snapshot at join, reserves a fixed `workSlot` and a separate
  untouched opener from it, and never reuses slots from later partial snapshots. If the hotbar has
  no empty slot, the original item in `workSlot` is parked in a dedicated staging chest
  (`layout.staging`) and restored when the session ends. The staging chest is never cloned.
- A chest is first cloned with `clone … masked` (keeps the source), read back from the target and
  compared slot-for-slot (id, count, NBT bytes, ignoring stack ids) with the source chest. Only then
  does `clone … masked move` remove the source. Signs follow the same copy → verify → move path and
  are verified before and after restoring the target block type/orientation.
- If any source or target check fails, the session is **tainted**: the platform and unconfirmed
  source chests/signs are left in place (never filled with air while they still hold data), the
  original parked hotbar item is restored if possible, and the runner stops instead of clearing the
  workbench. On success the platform is filled with air and the ticking area is removed.
- Live verification on 2026-12-16 with the 96x96 test structure at `200 -60 600`: 7395 commands,
  0 rejected, 0 timeouts, 144/144 container slots confirmed, 36/36 signs matched on both sides, exit 0; the
  console-ticking area was removed and the platform was cleaned.
- The old single `consoleContainer`/`writeSignPlaced` methods remain as fallbacks for transports
  without the batch API; the live NetEase path uses `beginConsole` / `consoleContainers` /
  `writeSignsPlaced` / `endConsole`. Tests were added in
  `tests/importer-console-batch.test.ts`.

The working pieces live in `src/importer/netease/item-stack.ts`, `block-entity.ts`,
`NeteaseTransport.anvilRename`, `consoleContainers`, `writeSignsPlaced`, `beginConsole` and
`endConsole`; planning and the runner carry `consoleContainers` and `consoleContainer` tasks.

## Console floor and sign placement probe (measured 2026-12-15)

- The console workbench floor is configurable with `NC_CONSOLE_FLOOR` (default
  `minecraft:stone`). `buildConsoleCommands` fills the floor and writes an explicit support block
  under both the anvil and the chest, so a partially applied `fill` cannot leave the anvil in mid-air.
  `consoleImportDemo` checks the anvil and its support with `testforblock` and stops if either is
  missing. A live run reported `checks=ok,ok` and still completed the import.
- A sign can now be written by genuinely placing it. With `NC_SIGN_PLACE=1` on `auth --sign`, the
  bot holds a real `minecraft:oak_sign` (taken from the inventory snapshot; network id 391 on this
  server), clicks the top face of a temporary support block, waits for the sign to exist, and sends
  `BlockActorData(56)`. The server did **not** send `OpenSignEditor(51)`, but the 56 sent right
  after placement was accepted: the same-session read-back matched, and a new session after reconnect
  read back the same front/back text. The 56 uses the client field order, `LockedForEditingBy = -1`,
  and `TextOwner` set to the player's XUID.
- The NetEase runner now uses this placement method for `sign-mode=write`: it places the sign on
  a temporary workbench above the structure bounds, writes it, clones it to the target, restores
  the source block id/states with `setblock` (text survives the state/id rewrite), then moves beside
  the target and verifies it by a fresh click/read. `NC_SIGN_PLACE=1` remains for the standalone
  CLI probe. The text fields are protocol-verified; the rendered block has not had a separate
  player visual check.

## Still open and resolved history

1. **Sign block NBT — resolved for the placement path.** Reading works, and the placement writer is
   the working path used by the NetEase runner for the default `sign-mode=write`. The history below
   records why the older click-only path failed; that path remains only as a fallback for transports
   without the placement method. The double-sided live verification is in the "Sign text" section
   above. The official client's own save packet was read (the method is kept in private notes), which
   settled the remaining questions about its contents:

   - the client's `BlockActorData` is **349 bytes**, field order `BackText`, `FrontText`, `IsWaxed`,
     `LockedForEditingBy`, `id`, `isMovable`, `x`, `y`, `z`;
   - `LockedForEditingBy` is **-1** on the wire — the entity id that appears in the editor's own
     state never leaves the client;
   - `TextOwner` carries the player's **XUID** (8 hex digits in the capture), not an empty string;
   - an importer packet built with those values is **byte for byte identical** to the client's;
   - the click is an `InventoryTransaction` `UseItem`/`click_block` carrying the held item, a click
     position inside the block, and the sign's block runtime id.

   With all of that in place — hand-placed sign, arrival confirmed to zero blocks, correct facing,
   20 Hz reporting, no impostor `setblock` — the click-only path returns the real text but the write
   is still discarded. Every observable was checked before that conclusion was accepted: packet
   contents, distance, facing, session, item in hand, timings at both ends of the range. This history
   applies to the fallback path only; the placement writer is the working path.

   One more fact matters as much as the packet shape: **the first `tp` issued after joining is
   routinely ignored** — the command is acknowledged, the entity does not move, and every later
   interaction is then refused as out of reach. Several earlier runs tested a sign from fifty
   blocks away without noticing. Placement now teleports, waits for the server's own position echo,
   compares it with the target, and retries until they agree.

   Four cheap hypotheses were then tested on the same server, and all four are closed:

   - **`TextOwner` is the player's XUID.** The importer's own XUID is the value that appears in the
     client's packet, so this field was already right.
   - **The server answers nothing.** With every inbound packet logged for several seconds after a
     write, nothing arrives that refers to the block — no revert, no error, no hint. The drop is
     silent, which is now measured rather than assumed.
   - **Waiting does not help.** Twenty to forty-five seconds of reporting before the write, and the
     same write in creative mode, are both refused exactly as before.
   - **The idle traffic matches.** Capture of the real client standing still for half a minute has
     the same shape as the bot's: 35-byte input packets at 20 Hz plus 7–10 byte acknowledgements,
     and a 33-byte server packet at roughly one per input in both. There is no periodic message the
     client sends that the importer does not.

   The join itself was then compared against the real client by capture, counting packets and their
   sizes only (the contents are encrypted):

   - the shape of the join matches — handshake, a fragmented login burst, then the same small
     acknowledgement and status packets in the same order;
   - the login is around 9.5 KB from the client and 2.7 KB from the importer, the difference being
     how well the skin compresses (a solid-colour placeholder skin is almost free), and supplying a
     real skin template closes that gap without changing the write;
   - the importer sends more acknowledgements, which inflates totals but adds nothing the client
     lacks.

   So the join does not appear to be missing packets. What remains is either a field inside one of
   them or server-side accounting tied to the client instance — and telling those apart needs the
   a way to read the client's send path before encryption. That click-only path is now only the
   fallback for transports without the placement method; the placement writer above is the working
   path.

   Three bugs found on the way are worth remembering, because each of them made the earlier tests
   meaningless: the CLI replaced the target block with a blank sign before writing (so "readback is
   empty" was the importer reading its own sign), the click transaction reported the block's centre
   as the player position, and `ClientCacheStatus` was sent with a one-byte id (`81`) where the
   packet id is a two-byte varint (`81 01`), which the server parses as a `Login` with a garbage
   body and answers by dropping the session.

2. **Item stacks (`ItemStackRequest`, packet 147).** The anvil-rename, chest-transfer, enchant and
   smithing-trim pieces work on the live rental server (see the section above), the cloned chest was
   read back after a reconnect, and the runner executes `consoleContainers` for chest items whose
   supported NBT is `display.Name`, `ench`, `Trim`, or a combination, for chest/trapped chest,
   barrel, hopper, dispenser, dropper and every shulker box color. Nested containers are now handled
   recursively by building the inner block, picking it with +DATA and moving the item into its parent;
   heads, banners and container types outside that set still need their own working flows.
3. **Item-entity cleanup during a big import — resolved 2026-12-24.** The runner sends
   `kill @e[type=item]` at `NC_KILL_ITEM_INTERVAL` (default 30 s) boundaries; see the cleanup
   section above. Scheduling is covered by a delayed-mock unit test; the t4 baseline did not run
   long enough to trigger the default interval on a live server.
4. **Performance baseline on a large structure — resolved 2026-12-24.** `t4_200x200.bdx`
   (41,761 blocks, 846 commands) completed in 5.178 s with zero rejected commands; see the
   large-structure baseline above. Target ticking areas are now split into ≤100-chunk regions.
5. **Packaged-build check — resolved 2026-12-24.** `desktop:dir`/`desktop:dist` end with
   `npm run desktop:check`, which checks the unpacked app for the importer files; the Windows CI
   workflow runs the same check. See "Build and test".

## 直接导入 .mcsim 文件(2026-12-24)

导入面板的结构文件输入和文件选择器现在都接受 `.mcsim`。`loadStructureFile` 把脚本的**起始场景**
（和「导出整个场景为 .bdx」一致，不是运行后的实时世界）转成 `cells`，随后走和其他结构文件相同的
`planImport` 流程。命令方块链按命令方块导入；`block(...)` 里的容器物品、方块实体 NBT、实体信息
都通过 `exportSceneBlocks` 保留（实体本身仍和以前一样只提示未导入）。

- `include "file.mcsim"` 按项目规则解析：向上找到最近的 `mcsim.json` 时以它所在目录作为项目根，
  否则以所选文件所在目录为根。项目内的 `../` include 也能解析。
- 起始场景优先使用主世界；只有主世界没有可导出内容且恰好只有一个其他维度时才自动使用那个维度。
  有主世界内容但同时声明了其他维度时，会给出“其他维度未包含”的警告；主世界为空而有多个其他维度时
  会提示先按维度导出。
- 这是**起始场景**导入：不会执行脚本里的命令来生成运行后的世界。要导入运行后的场景，仍使用
  「导入当前场景」或先导出当前场景。脚本里定义的函数不会随结构写入服务器；命令块调用
  `/function` 时，需要另行部署对应的函数文件。
- 放置坐标仍由面板的「粘贴到」决定；`.mcsim` 脚本坐标不会自动成为粘贴坐标。
- 文件路径可以在面板里手填，也可以通过文件选择器选择；YAML 配置和命令行使用同一个加载器。

## 导入当前场景(0.8.0)

导入面板的“导入当前场景”按钮:渲染进程用 `src/plugins/importer/sceneBdx.ts` 把当前脚本场景(`panelState` 里的 `dim`,即视图面板正在看的维度,默认主世界)生成 BDX 内容,主进程 `importer:stage-bdx` 写到系统临时目录的 `mcsim-import/scene.bdx`(只含结构),默认按场景原点放置，手动填写的「粘贴到」坐标优先。确认页支持改坐标、恢复场景原点和离线 3D 预览。落点变化后旧确认失效，重新通过 `importer:preview` 计算范围；`importer:start` 使用确认过的坐标。BDX 内方块偏移不变，指令文本里的绝对坐标不会自动平移。
