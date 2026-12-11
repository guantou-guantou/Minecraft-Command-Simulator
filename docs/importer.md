# Importer — handoff notes (supplement to AGENTS.md)

This file adds the importer to the rules in `AGENTS.md`. It does not replace anything there;
where the two differ, `AGENTS.md` wins for the app and this file wins for the importer.

Everything here is deliberately free of account names, server numbers, hostnames, keys and
tokens. Real values live only on the developer's machine and in `userData`, never in the repo.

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
| `progress` | `{ phase, done, total }` per batch |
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
- Block entity text (`BlockActorData`, packet 56) is **rejected by the server**: signs and container
  contents stay empty. The same is documented by an independent MIT client, so this is a server
  policy, not a bug here. Do not spend time on it again.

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

Timing: `NC_TP_SETTLE_MS`, `NC_CMDBLOCK_SETTLE_MS`, `NC_CMDBLOCK_LINGER_MS`, `NC_CMD_GAP_MS`,
`NC_CMD_TIMEOUT_MS`, `NC_LINGER_MS`, `NC_JOIN_GAP_MS`, `NC_MOD_SETTLE_MS`, `NC_READY_TIMEOUT_MS`,
`NC_CONNECT_TRIES`, `NC_CONNECT_GAP_MS`, `NC_GAP_MS`, `NC_SIGN_CLICK_MS`, `NC_SIGN_LINGER_MS`, `NC_SIGN_SEND`.

Transport/protocol switches: `NC_CHECKSUM`, `NC_AUTH_TICK_MS`, `NC_AUTH_TOKEN_ALG`, `NC_AUTH_FORM`,
`NC_AUTH_TOKEN_ENC`, `NC_JOIN_MCP`, `NC_LINK_*`, `NC_HANDSHAKE_UNCOMPRESSED`, `NC_MAX_DROPS`.

Debug: `NC_DEBUG`, `NC_SHOW_PYRPC`, `NC_SHOW_UPDATE`, `NC_CRYPTO_DEBUG`, `NC_LINK_DEBUG`,
`NC_AUTH_DEBUG`, `NC_OUT_DEBUG`, `NC_BATCH_DUMP`, `NC_INFLATE_DUMP`.

## Troubleshooting

| symptom | first thing to check |
|---|---|
| child exits with `导入器还没构建` | `npm run importer:build`, then confirm `dist-importer/importer/cli.js` exists |
| `无法安全存储凭据` | `safeStorage` is unavailable on this machine; the app refuses to store secrets |
| error `kind: risk` | the account hit risk control: stop, verify manually, then `rm` the marker / wait out `NC_RISK_COOLDOWN_MS` |
| `缺少链接握手的私钥` | import the link key in the panel (it is not shipped) |
| `设备注册失败` | the device registration was refused: check the reply text; as a fallback give `NC_DEVICE_*` of a device you own |
| `verify_sms` says the code is wrong | the code is single-use and short-lived; request a new one. If you changed the phone number: `importer:login` uses the SAVED number, so the panel now saves the typed number/account before it logs in (before 0.8.0 the code was sent to the new number and checked against the old one) |
| every command `rejected` | first check op (see "Waiting for op"), then whether the bot reached the area |
| `kind: permission` | the bot has no rights yet: `/op <bot>` in the game, then retry |
| import "finishes" but chat shows nothing | `NC_DEBUG=1` and look for `[raw] → id=78` and the flush |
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

## Still open

3. Item-entity cleanup during a big import (`kill @e[type=item]` on an interval).
4. A performance baseline on a large structure, recorded next to the plan numbers.
5. An end-to-end check that a packaged build (`desktop:dir`) really contains `dist-importer/`.

## 导入当前场景(0.8.0)

导入面板的“导入当前场景”按钮:渲染进程用 `src/plugins/importer/sceneBdx.ts` 把当前脚本场景(`panelState` 里的 `dim`,即视图面板正在看的维度,默认主世界)生成 BDX 内容,主进程 `importer:stage-bdx` 写到系统临时目录的 `mcsim-import/scene.bdx`(只含结构),再按场景原点走原来的 `importer:start`。导入流程本身没有改动,协议和风险提示同前。
