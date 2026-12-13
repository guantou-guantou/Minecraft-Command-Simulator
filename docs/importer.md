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
a bot, and rebuilds a structure (BDX / mcstructure / mcworld / schematic) inside the world through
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
  netease/          protocol pieces: join burst, PyRpc commands, block entities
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

IPC channels: `importer:status`, `importer:save-credentials`, `importer:clear-credentials`,
`importer:login`, `importer:forget-session`, `importer:pick-file`, `importer:start`,
`importer:cancel`, plus the `importer:event` stream.

## Credentials, session, device and keys

Everything lives under `app.getPath('userData')`, written with mode `0600` (only meaningful on macOS/Linux;
on Windows the protection is `safeStorage`/DPAPI) and **encrypted with `safeStorage`**:

| file | content | notes |
|---|---|---|
| `importer-settings.json` | account / phone (and password when stored), `enabled`, `consent` | the secret part is encrypted; `consent.version` is `CONSENT_VERSION` in `importer-core.cjs` |
| `importer-session.bin` | `{ uid, token, displayName, savedAt }` | reused by later runs; treated as expired after **1 hour** |
| `importer-key.bin` | the EC P-384 session key (PEM) | the chain must end at this key. An old plaintext `importer-key.pem` is moved into this file and deleted on first read |
| `importer-device.bin` | the device mpay registered for this install | see "Device" |
| `importer-link-key.bin` | the private key of the link handshake | the user imports it; see "Link handshake key" |
| `importer-risk-blocked` | the risk-control cooldown marker (plain, no secret) | one file shared by the app and the command line (`src/importer/state.ts`) |

Rules:

- If `safeStorage.isEncryptionAvailable()` is false, storing anything secret **fails loudly**; nothing is written in plaintext.
- The renderer never receives a password, a token, a key or a device. The child's `session`, `device` and `key` events are
  kept by the main process (`importerKeep` in `main.cjs`); the renderer only gets the session event with an empty token.
- **Signing in and importing are two actions.** SMS codes are needed once, for sign-in; the import itself always runs from the stored session.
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
| component claim | not needed | `POST /pe-purchase-item/ {item_id: res_id}` on the g79 gateway, DynamicToken auth |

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
  answers `22 您的帐号在另一处登录`.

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
    A second implementation reports the same behaviour.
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

  Open leads: (1) a "helper sign" flow — place a temporary sign, click it, write,
  then overwrite the block with the real one (`awaitChanges()` between steps may matter);
  (2) capture one working write from a client that can do it and diff the bytes.
- The `BlockRuntimeID` field of `ClickBlock` is **not validated**: a server that never pushes
  `UpdateBlock` (this one pushes none, even after `setblock`) still opens the editor when the field
  is 0. `writeSign` therefore defaults the id to 0 and only waits for `UpdateBlock` when one arrives.
- Network NBT uses unsigned string lengths and ZigZag integers, including collection lengths.
  The sign sample now round-trips byte-for-byte. The experimental sign check compares both
  UTF-8 Text fields by name. Live persistence still needs confirmation.

### Sign text (experimental)

Sign text defaults to `skip`. The desktop selector and `--sign-mode` on the CLI offer two additional modes.

- `write` imports the structure and attempts text updates on ordinary standing and wall signs after confirmed placement. The importer reads the target first, edits only the two text fields and their filtered counterparts, and checks a fresh reply. An empty string clears that face. A matching sign needs no edit. Wax and styling are outside the scope of text import.
- `verify` uses the same structure file and original paste coordinates after rejoining. The bot can move to signs. It sends no placement commands, item changes, command block updates or sign edits. No readable source signs is an error.

Preview locally with `import --file FILE --at "0 80 0" --dry-run --sign-mode verify`. Live CLI sign tasks require the NetEase `auth --connect --import-file FILE --import-at "0 80 0"` path. A plain command export cannot carry sign edits.
Writing has not been observed to work on any server so far — see the first entry under *Still open* — so treat `write` as an experiment and confirm the text in the game afterwards; `verify` is unaffected.
The result counts edits sent and signs matching on both sides separately. A missing reply, mismatched text, invalid target or skipped edit prevents a complete result. The offline fake link in `tests/importer-sign-sync.test.ts` exercises the production packet codec. Check the sign again in a separate session to test persistence.

## Content planning and reporting

The Electron bridge forwards lobby room IDs as strings, separately from rental numbers.
The risk notice is version 2 because imports can overwrite occupied container slots.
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

**Tile teleports.** The server only loads chunks around the player, so a structure wider than the
view distance cannot be `fill`-ed from one spot — the far batches come back `executeResult=false`
(measured: a whole large file rejected). `plan.ts` now records `batchCenters` (parsed from the
`fill` / `setblock` coordinates it generated), and `runPlan` moves the bot to a batch's centre when
it is farther than `NC_TP_RADIUS` (default 48) from where it stands, then waits
`NC_TP_BATCH_SETTLE_MS` (default 400). The command-block phase reuses the same `standing` position,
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

## Environment variables

Config: `NC_STATE_DIR`, `NC_DEVICE_ID`, `NC_DEVICE_UDID`, `NC_DEVICE_KEY`, `NC_DEVICE_UNIQUE_ID`, `NC_CLIENT_IP`, `NC_LINK_PRIVATE_KEY`, `NC_LINK_KEY_FILE`, `NC_KEEP_DEVICE_ID`,
`NC_SELF_SIGNED_ID`, `NC_PASSWORD_FILE`, `NC_RISK_COOLDOWN_MS`, `NC_ENGINE_VERSION`, `NC_PATCH_VERSION`.

Permission: `NC_PERM_POLL_MS`, `NC_PERM_TIMEOUT_MS`.
Live-server switches (behaviours a live run has to confirm): `NC_AI_PREFIX=0`, `NC_AI_WRAP_BOT=0`, `NC_JOIN_EMPTY_E=0`, `NC_JOIN_LOWER_MODULES=1`.
Resume: `NC_RESUME_TRIES`, `NC_RESUME_GAP_MS`, `NC_BATCH_TIMEOUT_MS`.

Tiles: `NC_TP_RADIUS`, `NC_TP_BATCH_SETTLE_MS`, `NC_CMDBLOCK_REACH`, `NC_CMDBLOCK_CHUNK`,
`NC_CMDBLOCK_GAP_MS`, `NC_CMDBLOCK_MOVE_MS`, `NC_CMDBLOCK_SETTLE_MS`, `NC_CMDBLOCK_LINGER_MS`.

Timing: `NC_TP_SETTLE_MS`, `NC_CMDBLOCK_SETTLE_MS`, `NC_CMDBLOCK_LINGER_MS`, `NC_CMD_GAP_MS`,
`NC_CMD_TIMEOUT_MS`, `NC_LINGER_MS`, `NC_JOIN_GAP_MS`, `NC_MOD_SETTLE_MS`, `NC_READY_TIMEOUT_MS`,
`NC_CONNECT_TRIES`, `NC_CONNECT_GAP_MS`, `NC_GAP_MS`, `NC_SIGN_CLICK_MS`, `NC_SIGN_LINGER_MS`, `NC_SIGN_SEND`.

Transport/protocol switches: `NC_CHECKSUM`, `NC_AUTH_TICK_MS`, `NC_AUTH_TOKEN_ALG`, `NC_AUTH_FORM`,
`NC_AUTH_TOKEN_ENC`, `NC_JOIN_MCP`, `NC_LINK_*`, `NC_HANDSHAKE_UNCOMPRESSED`, `NC_MAX_DROPS`.

Debug: `NC_DEBUG`, `NC_SHOW_PYRPC`, `NC_SHOW_UPDATE`, `NC_CRYPTO_DEBUG`, `NC_LINK_DEBUG`,
`NC_AUTH_DEBUG`, `NC_OUT_DEBUG`, `NC_BATCH_DUMP`, `NC_INFLATE_DUMP`.

## Troubleshooting

| symptom | first thing to check |
|---|---|---|
| lobby: `501 物品还未获得` | the account does not own the room component yet — join once with the official client, or claim via `pe-purchase-item` |
| lobby: `22 您的帐号在另一处登录` | the same account is signed in on a phone; sign it out first |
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
   treat the player as flying and keeps pulling the position down.

`input_data` is **not** a bitfield on the wire: it is a count followed by the ids of the set flags
(`varuint32 count`, then `zigzag varint32` per id). Sending zero flags is one byte, `00`.

Two more facts about interactions (measured, not documented):

- A `ClickBlock` only commits if **two more `PlayerAuthInput` frames** follow it (v1.20.50+).
  Sending the click alone leaves the edit session open but uncommitted.
- Stand **in front of** the target block, one block lower, and face it. Standing inside the block,
  or not facing it, makes the server ignore the interaction.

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

## Facts measured against a standard (non-NetEase) server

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

## Still open

1. **Block-entity NBT (signs).** Reading works wherever it was tried; **writing has never been
   seen to work.** The 2026-12-13 late session narrowed it down hard:

   - a sign written by hand in the game reads back correctly, so the read path and the network NBT
     parser are sound;
   - the official client's own copy of a block entity carries `FrontText`/`BackText`, each with
     `FilteredText`, `HideGlowOutline`, `IgnoreLighting`, `PersistFormatting`, `SignTextColor`,
     `Text` and `TextOwner` (an 8-hex id), plus root `IsWaxed`, `LockedForEditingBy`, `id: "Sign"`,
     `isMovable`, `x`/`y`/`z` — the same field set this importer builds, with varint lengths and
     zigzag integers;
   - the client sends `LockedForEditingBy` = **its own runtime entity id** while editing, and the
     server rewrites it to `-1` on store; `-1` on the wire means "nobody is editing";
   - replaying the server's *own* `BlockActorData` with only the text bytes changed is still
     dropped, so content, encoding and timing are not the cause;
   - clicking a sign does **not** make a server answer with `OpenSignEditor(51)`; a real client
     opens its editor locally and only sends the text packet;
   - capture diffing gives the client's shape: **two packets** when the editor opens, **one** when
     it saves. Packet counts survive encryption; byte sizes do not, because one server compresses
     continuously and the other per packet.

   What is missing is therefore a packet or field the client sends that has never been observed.
   Encrypted captures, two full memory dumps (one taken within a second of saving) and a debugger
   all failed to expose it: send buffers live for milliseconds, and the client's anti-debug
   terminates the process under a debugger. `NC_SIGN_DUMP=<file>` records every inbound 56.

2. Item-entity cleanup during a big import (`kill @e[type=item]` on an interval).
3. A performance baseline on a large structure, recorded next to the plan numbers.
4. An end-to-end check that a packaged build (`desktop:dir`) really contains `dist-importer/`.

## 导入当前场景(0.8.0)

导入面板的“导入当前场景”按钮:渲染进程用 `src/plugins/importer/sceneBdx.ts` 把当前脚本场景(`panelState` 里的 `dim`,即视图面板正在看的维度,默认主世界)生成 BDX 内容,主进程 `importer:stage-bdx` 写到系统临时目录的 `mcsim-import/scene.bdx`(只含结构),再按场景原点走原来的 `importer:start`。导入流程本身没有改动,协议和风险提示同前。
