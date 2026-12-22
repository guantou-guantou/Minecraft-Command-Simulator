# Third-party notices

This project is released under the MIT license (see `LICENSE`). It also contains work that was
ported from, or cross-checked against, other projects. Those parts keep their original licenses and
attributions, listed below.

If you redistribute this project — source or binaries — keep this file and the license texts of the
projects you are actually shipping code from.

## Ported code

The following files began as a port of another implementation. The logic (endpoint paths, field
order, constants, defaults) is theirs; the TypeScript is ours.

| Our file | Source | License |
|---|---|---|
| `src/importer/naccount/crypto.ts` | `ncbuilder` → `internal/naccount` | MIT |
| `src/importer/naccount/mpay.ts` | `ncbuilder` → `naccount/login.go` | MIT |
| `src/importer/naccount/mpay-sms.ts` | `ncbuilder` → `internal/naccount/phone.go` | MIT |
| `src/importer/naccount/link.ts` | `ncbuilder` → `internal/naccount/link.go` (handshake and framing) | MIT |
| `src/importer/netease/commands.ts` | `ncbuilder` → `internal/netease/aicommand.go` (message shape) | MIT |
| `src/importer/netease/join.ts` | `ncbuilder` → `internal/netease/join.go` (message list and order) | MIT |
| `src/importer/naccount/api.ts` (`searchServer`, `enterServer`, header signing) | `ncbuilder` → `internal/naccount/api.go` | MIT |
| `src/importer/identity.ts` (chain assembly) | `ncbuilder` / gophertunnel login shape | MIT |
| `src/importer/plan.ts` (tile size, command rate, fill limits) | `ncbuilder` → `cmd/a/load1.go`, `cmdspeed.go` (measured values) | MIT |
| `src/importer/auth/verify-server.ts` (token shape) | `ncbuilder` → `internal/auth/server.go` | MIT |
| `src/importer/netease/challenge.ts` (the 16 AES keys of the post-join challenge, already XORed with `0x7c`) | `ncbuilder` → `internal/netease/challenge.go` | MIT |
| `src/importer/transport/netease.ts` (face selection and container/sign interaction sequence) | `acacia-bot` — <https://github.com/acacia-rs/acacia> | MIT |

## License texts that must travel with the ported code

### ncbuilder

Copyright (c) 2026 ncbuilder contributors — <https://github.com/zhangjietao888/ncbuilder>, MIT.
This is the full text of its `LICENSE` file as published at the time of writing; it covers the
files marked "ncbuilder" in the table above.

```
MIT License

Copyright (c) 2026 ncbuilder contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### acacia-bot

Acacia — <https://github.com/acacia-rs/acacia>, MIT. The packaged `acacia-bot` 0.1.0 declares MIT in
its `Cargo.toml` and README. Its container/sign interaction facts and face-selection logic informed
the corresponding TypeScript code; the implementation here is this project's own.

```
MIT License

Copyright (c) Acacia contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### gophertunnel and go-raknet

ncbuilder carries (modified) copies of both. This project does not copy their code; the login and
RakNet message shapes used here follow the public descriptions of the protocol. Both are MIT:
gophertunnel, Copyright (c) 2019 Sandertv; go-raknet, Copyright (c) 2019 Sander ten Veldhuis.

## Protocol facts

The online-lobby joiner (`src/importer/naccount/api.ts` → `enterLobbyRoom` / `enterLobbyGame` /
`claimRoomResource`) follows facts published by **[@TeaPieyyds](https://github.com/TeaPieyyds)**:

- the 19-digit `room_id` is the `entity_id` from `/online-lobby-room/get` (or a `onlineLobby` QR code),
  not the 4–6 digit room number players see;
- the mobile client claims a room's component through **`POST /pe-purchase-item/`** on the g79 gateway
  with a body of just `{"item_id": "<res_id>"}`, authenticated with a **DynamicToken** (md5 of
  `md5(token) + body + salt + path`, then a 16-char transform) — not the PC `/user-item-purchase`
  endpoint on the x19 gateway, and not the raw mpay token;
- `online-lobby-room-enter` needs `{password, room_id, lobby_manifest_version, check_visibility}`, and
  reply codes `502` ("already owned") and `44` ("too frequent") both count as success;
- the lobby server **ignores the standard `CommandRequest`**; commands only work through the PyRpc
  "magic command" channel (`ModEventS2C / aiCommand / ExecuteCommandEvent`).

Packet layouts and constants were determined by observing the official client's behaviour on the
wire — captures from our own session, the server's replies, and differential tests against a live
server. Field order and enum values are reproduced as facts; the code in `src/importer/proto/` and
`src/importer/transport/` is ours.

This covers:

- the field order and `input_data` encoding of `PlayerAuthInput`;
- the reserved byte after `delta` that the server expects;
- `InputFlagStartFlying` on every frame;
- a `ClickBlock` needing two follow-up `PlayerAuthInput` frames to commit (v1.20.50+);
- `BlockFace = 0` for sign and container interactions.

## Reference only (no code taken)

Read while working on the importer, to confirm protocol behaviour when a measurement was ambiguous.
Each row says what was taken.

| Project | License | What we used it for |
|---|---|---|
| **ncbuilder** — <https://github.com/zhangjietao888/ncbuilder> | MIT | Its README documents the same server-side limits we hit independently (sign text, container NBT) |
| **PhoenixBuilder** — <https://github.com/DreamOneX/PhoenixBuilder> | **AGPL-3.0** | not read directly; named by ncbuilder as the origin of its `load1` splitting idea |
| **flowers-for-machines** | **AGPL-3.0** (the mirror at <https://github.com/TeaPieyyds/Prism> ships an AGPL-3.0 copy, `Prism-toolbox/flowers-for-machines/LICENSE`) | not read directly; named by ncbuilder as the origin of its `signnbt`. Our sign NBT comes from our own packet captures |
| **Prism mirror** — <https://github.com/TeaPieyyds/Prism> | GPL-3.0 at the root, **AGPL-3.0** under `Prism-toolbox/` | nothing beyond the lobby facts already credited to its maintainer in `README.md` |

None of the AGPL-licensed projects' files are included in this repository; only the facts in the rows above were taken.

## Generated data

- **@minecraft/vanilla-data** (Mojang, MIT) — `src/language/ids.generated.ts` and
  `src/language/block-states.generated.ts` are generated from the pinned version of this package by
  `npm run ids:gen`. Do not edit those files by hand; bump the version, regenerate, commit both.

`src/web/brotli/dictionary.generated.ts` holds the static dictionary and the word transformations of
RFC 7932 (appendices A and B), extracted by `scripts/gen-brotli-dictionary.mjs`. The encoder and the
decoder next to it are our own code. The RFC asks for this text to travel with what is taken from it:

```
Copyright (c) 2016 IETF Trust and the persons identified as authors of the code. All rights reserved.

Redistribution and use in source and binary forms, with or without modification, are permitted
provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this list of conditions
   and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions
   and the following disclaimer in the documentation and/or other materials provided with the
   distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED
WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A
PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR CONTRIBUTORS BE LIABLE FOR
ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR
TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF
ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

## Runtime and build dependencies

Installed through `package.json`; their licenses ship with `node_modules` and are not duplicated here.

- Runtime: `react`, `react-dom`, `@codemirror/*`
- Build/dev: `electron`, `electron-builder`, `vite`, `typescript`, `@vitejs/plugin-react`,
  `@types/*`, `@minecraft/vanilla-data`

## Provenance of the rest of the importer

Everything else in `src/importer/` was written for this project from the public Bedrock protocol (packet layouts as
described by gophertunnel), from ncbuilder's documented behaviour, and from our own measurements against a live
server (recorded in `docs/importer.md`). That record covers the command wrapper, the receipt handling, the join burst,
the check-number request and the command block packet. Behaviours a live server still has to confirm sit behind
switches (`NC_AI_PREFIX`, `NC_AI_WRAP_BOT`, `NC_JOIN_EMPTY_E`, `NC_JOIN_LOWER_MODULES`).

## What is deliberately not here

- No account credentials, session tokens, session files or packet captures. They are runtime data,
  never repository content.
- The private key of the link handshake. It is provided by the user at run time (`src/importer/naccount/link-keys.ts`).
- No asset files from Mojang or NetEase — no textures, models, sounds, language files, skins or
  resource packs. Those are read from the user's own installation at run time.
- Endpoint hostnames and the request shape of the mobile client do appear in `src/importer/naccount/`
  (`api.ts`, `login-template.*`): they are what a client has to send to talk to the service, and they
  are published by the client itself on every request. The device-specific fields in the template
  (`udid`, `first_udid`, `deviceid`, `client_login_sn`, `ip`) are replaced at run time by the device
  this install registers (`device.ts`, `pe.ts`); the copies in the file are empty.

## Trademarks

Minecraft is a trademark of Mojang Studios. This project is not affiliated with Mojang, Microsoft or
NetEase. The importer talks to a server with the user's own account and does what the user asks it
to do there.
