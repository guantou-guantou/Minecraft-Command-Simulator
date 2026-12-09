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
| `src/importer/naccount/link.ts` | `ncbuilder` → `internal/naccount/link.go` (handshake and framing; the structure of the code is ours) | MIT |
| `src/importer/netease/commands.ts` | `ncbuilder` → `internal/netease/aicommand.go` (message shape) | MIT |
| `src/importer/netease/join.ts` | `ncbuilder` → `internal/netease/join.go` (message list and order) | MIT |
| `src/importer/naccount/api.ts` (`searchServer`, `enterServer`, header signing) | `ncbuilder` → `internal/naccount/api.go` | MIT |
| `src/importer/identity.ts` (chain assembly) | `ncbuilder` / gophertunnel login shape | MIT |
| `src/importer/plan.ts` (tile size, command rate, fill limits) | `ncbuilder` → `cmd/a/load1.go`, `cmdspeed.go` (measured values) | MIT |
| `src/importer/auth/verify-server.ts` (token shape) | `ncbuilder` → `internal/auth/server.go` | MIT |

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

### gophertunnel and go-raknet

ncbuilder carries (modified) copies of both. This project does not copy their code; the login and
RakNet message shapes used here follow the public descriptions of the protocol. Both are MIT:
gophertunnel, Copyright (c) 2019 Sandertv; go-raknet, Copyright (c) 2019 Sander ten Veldhuis.

## Reference only (no code taken)

Used to confirm protocol behaviour, or as a second opinion when a measurement was ambiguous:

- **ncbuilder** — <https://github.com/zhangjietao888/ncbuilder>, MIT.
  Its README documents the same server-side limits we hit independently (sign text, container NBT).
- **PhoenixBuilder** — credited by ncbuilder for the `load1` splitting idea.
- **flowers-for-machines** — credited by ncbuilder for `signnbt`; our sign NBT was derived from a
  packet capture instead, and matches.

## Generated data

- **@minecraft/vanilla-data** (Mojang, MIT) — `src/language/ids.generated.ts` and
  `src/language/block-states.generated.ts` are generated from the pinned version of this package by
  `npm run ids:gen`. Do not edit those files by hand; bump the version, regenerate, commit both.

## Runtime and build dependencies

Installed through `package.json`; their licenses ship with `node_modules` and are not duplicated here.

- Runtime: `react`, `react-dom`, `@codemirror/*`
- Build/dev: `electron`, `electron-builder`, `vite`, `typescript`, `@vitejs/plugin-react`,
  `@types/*`, `@minecraft/vanilla-data`

## Provenance of the rest of the importer

Everything else in `src/importer/` was written for this project from the public Bedrock protocol (packet layouts as
described by gophertunnel), from ncbuilder's documented behaviour, and from our own measurements against a live
server (recorded in `docs/importer.md`). An earlier version of five places (the command wrapper, the command receipt, the
join burst, the check-number request and the command block packet) had been written while reading another person's
unlicensed source; those places were rewritten from the sources above, the references to that source were removed,
and the extra behaviours that only that source mentioned are now switches (`NC_AI_PREFIX`, `NC_AI_WRAP_BOT`,
`NC_JOIN_EMPTY_E`, `NC_JOIN_LOWER_MODULES`) that a live run has to confirm.

## What is deliberately not here

- No account credentials, session tokens, server numbers, hostnames or packet captures. They are
  runtime data, never repository content.
- The private key of the link handshake. It is provided by the user at run time (`src/importer/naccount/link-keys.ts`).
- No NetEase or Mojang assets. Skin and resource-pack files are provided by the user at runtime.

## Trademarks

Minecraft is a trademark of Mojang Studios. This project is not affiliated with Mojang, Microsoft or
NetEase. The importer talks to a server with the user's own account and does what the user asks it
to do there.
