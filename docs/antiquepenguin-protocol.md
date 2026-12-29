# Antique Penguin protocol notes

Captured from `play.antiquepengu.in` (Ruffle 0.8.0, AS2 client `media.antimonydev.com/boots.swf`) on 2026-12-29. All values below are synthetic. Raw captures with real credentials stay outside the repo.

The server is Houdini, speaking SmartFoxServer classic XML plus `%xt%` packets over WebSocket. `AntiquepenguinAdapter` extends `HoudiniAdapter`. It differs from CPZero in four ways:

- the SmartFox version
- the login reply format
- the player string layout
- the world list is static

## Endpoints

| Purpose | URL |
|---|---|
| Login (`login.antimonydev.com:6113`) | `wss://ruffle.antimonydev.com/login/` |
| World (`world.antimonydev.com:9876`) | `wss://ruffle.antimonydev.com/play/` |

- **Paths need the trailing slash.** Both paths come from the Ruffle `socketProxy` config and keep their trailing `/`.
- **No servers.xml.** The worlds are hardcoded in the play page and passed to `game.startup(...)`:
  - `/` lists world `100` as **Blizzard** with language `en`.
  - `/pt/` lists the same world `100` as **Zero Grau** with language `pt`.
  - The adapter keeps both names in a static table. `language: "pt"` selects Zero Grau.
- **No Origin header needed.** A probe without an `Origin` header completes `verChk` and `rndK` on both paths.

## Handshake (login and game)

```
>> <msg t='sys'><body action='verChk' r='0'><ver v='153' /></body></msg>
<< <msg t="sys"><body action="apiOK" r="0" /></msg>
>> <msg t='sys'><body action='rndK' r='-1'></body></msg>
<< <msg t="sys"><body action="rndK" r="-1"><k>houdini</k></body></msg>
```

`verChk` must be `153`. A probe sending `253` (the CPZero value) gets `apiKO` on both paths.

## Login server

```
>> <login z='w1'><nick><![CDATA[USERNAME]]></nick><pword><![CDATA[LOGIN_HASH]]></pword></login>
<< %xt%l%-1%101%LOGINKEY%%100,0%
```

- `args[0]` is the bare player id and `args[1]` is the login key.
- There is no raw login data string and no confirmation hash.
- `args[3]` is world populations as `serverId,bars`.
- `LOGIN_HASH` is the standard Houdini hash. This was verified against a capture and by a live login.
- The page loads invisible reCAPTCHA, and `onSubmit` calls `game.finishedCaptcha(token)`. The server does not enforce it: the login XML carries no token, and a live login without a browser succeeded.

## Game server

```
>> verChk, rndK (as above)
>> <login z='w1'><nick><![CDATA[USERNAME]]></nick><pword><![CDATA[WORLD_HASH]]></pword></login>
<< %xt%l%-1%%
>> %xt%s%u#gp%-1%101%
>> %xt%s%j#js%-1%101%LOGINKEY%en%
<< %xt%gp%-1%...%  %xt%js%-1%0%0%0%0%  %xt%lp%-1%PLAYER%500%0%1440%TIMESTAMP%30%0%2%None%7%
<< %xt%gps%...%  %xt%jr%100%100%PLAYER...%  %xt%ap%...%
```

- `WORLD_HASH = swap(md5(loginKey + rndK)) + loginKey`, with no `#confirmation` suffix. This was verified against a capture.
- `nick` is the username.

### Post-join burst (client to server)

`i#gi`, `i#gof`, `gue`, `b#gb`, `n#gn`, `l#mst`, `l#mg`, `p#pgu`, `u#glr`, `f#epfga`, `i#qpa`, `f#epfgr`

## Packets observed

The real client puts the current room id in the room field, for example `%xt%s%u#sp%100%x%y%`. The adapter sends `-1`, as it does for CPZero.

### Client to server

| Packet | Args | Notes |
|---|---|---|
| `j#jr` | room, x, y | Preceded by `u#gp` |
| `u#sp` | x, y | |
| `u#sf` | frame | |
| `u#sb` | x, y | Snowball |
| `u#h` | none | Heartbeat |
| `s#uph` | item | |
| `i#gi` | none | Server replies `gi%room%item%item...` with the inventory |
| `t#at` / `t#rt` | id, n / 1 | Toy actions. Meaning unverified |
| `g#gm`, `p#pg`, `u#gp` | playerId | Player card lookups |
| `j#jp` | ownerId + 1000 | Join igloo, with no coordinates. The server replies `jr%{ownerId + 2000}`. `joinIgloo(ownerId)` adds the 1000 |
| `g#go`, `g#gf`, `g#gr`, `g#af`, `g#ur` | | Igloo furniture and layout |
| `e#sig`, `g#or`, `fue`, `gue`, `i#qpp`, `st#gsbcd`, `st#gps`, `st#gmres` | | Meanings unverified |

## Player string

Player strings in `lp`, `jr` and `ap` have 20 fields. The `gp` profile string has 15 fields and a different layout.

```
101|nickname|0|2|413|0|0|0|0|0|0|0|0|0|1|300|250|1|1|30
```

| Index | Field |
|---|---|
| 0, 1 | id, nickname |
| 3, 4 | color, head. Head verified: an `s#uph` item showed up here in later `jr` / `ap` strings |
| 2, 5–11 | approval, face, neck, body, hand, feet, flag, photo (inferred from the CPZero layout) |
| 12–14 | Unidentified |
| 15, 16 | x, y. Verified: a `j#jr` to (300, 250) put those values here |
| 17 | frame (inferred) |
| 18, 19 | Unidentified. Possibly member and age |

Because indices 18 and 19 are unidentified, the adapter leaves `member`, `memberDays` and `avatar` unset rather than reporting CPZero offsets.

## Open items

- `lp` carries no inventory; its `args[5]` is a number. The adapter reports `inventory: []`, and the real list arrives in `gi`, which is forwarded untranslated.
- Server-side `uph` and the igloo reply room (`ownerId + 2000`) are not translated, so `client.joinIgloo` never sees a `join_igloo` response.
- It is untested whether sending room id `-1` instead of the current room is accepted for every handler.
- Chat (`m#sm`) and emotes (`u#se`) were not captured.
- Joining Zero Grau with `pt` is inferred from the `/pt/` page, not captured.
