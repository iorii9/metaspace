# Metaspace Bubbles

A voice bubble on TON: a lightweight, framework-free HTML/Canvas prototype of a
room bound to a `.ton` domain. Entry and viewing are free; speaking runs on
`Æ` fuel that burns right inside the room.

**Live demo:** <https://metaspace.bogatara.ru/> (mirror: <https://metaspace.su/app/>)

![Metaspace prototype](docs/screenshot.png)

## What works in the prototype

- **Space lobby** — starfield on `<canvas>`, a glowing orb, and floating
  shortcuts. The scene tilts with the pointer, or with the gyroscope on mobile
  (`DeviceOrientationEvent`), plus a parallax starfield.
- **Root room `metaspace.ton`** — hearth with flickering flame and sparks.
  Fuel demo: `1 Æ / min per participant`, charge `30 Æ` = 30 minutes of voice,
  burn `10 Æ` for sparks. Viewing is free; the voice toggle starts/stops the
  fuel burn.
- **Gallery** — six gifts/NFTs (Pepe, Redo, Sunclock, StÆ, Combs, Academy).
  Picking one changes the room accent and becomes the room's centerpiece
  (placeholder art for now).
- **Create a space** — pick your `.ton` domain (`sunclock.ton` is the pilot,
  `metaspace.ton` is the protocol root). Terms shown: **300 Æ** on creation —
  **10 Æ burned**, **290 Æ held** for the creator's wallet while they own the
  domain. Voice is a separate `Æ` balance.
- **Links & About** sheets — what the room can show and the protocol's rules
  in one paragraph.
- **Language** — **English by default**, with an **EN / RU** switch in the
  header. The choice is stored in `localStorage` (`metaspace.lang`); all
  strings live in one `STR` dictionary.
- Zero dependencies, no build step, ~30 KB of HTML.

Not real yet: no wallet connection, no transactions, no contracts, no voice
stream. Fuel and creation are demo state in memory; TON Connect, SpaceVault
contracts and a WebRTC/SFU voice layer are the next steps.

## Run locally

The site root is `app/`:

```bash
cd app
python3 -m http.server 8000
# open http://localhost:8000
```

Deploy = serve `app/` as static files (Caddy `file_server`, nginx, GitHub
Pages, TON Site — anything).

## Files

| Path | What |
| --- | --- |
| `app/index.html` | The whole client: markup, styles, i18n (`STR`), scene, state |
| `app/space.json` | Room metadata (`domain`, palette, voice price, creation terms, languages) |
| `app/assets/facets/*.webp` | Gallery images |
| `docs/DESIGN.md` | Design decisions behind the prototype |

## Design in one page

- **Space = `.ton` domain + SpaceVault.** A `.ton` domain (TEP-81 NFT) is the
  entry point. The domain's `storage` record points to a TON Storage bag with
  the scene manifest (`space.json` + HTML), and the manifest references the
  `SpaceVault` contract. Any NFT can theme/decorate a space, but the `.ton`
  domain is mandatory.
- **Rules on-chain, content as a hash.** Ownership, entry rules, payment,
  quest state and prizes live in TON contracts. Scenes, images and audio live
  in TON Storage as a `BagID` — referenced, not stored in the chain.
- **TON Storage is public.** Anyone with a `BagID` can fetch it. Private zones
  are therefore encrypted: the key is handed out by a key-holder service after
  the SpaceVault check. Never store secrets unencrypted in TON Storage.
- **No timers in TVM.** A contract only runs on an incoming message. "Paid for
  an hour" is an `expiresAt` in SpaceVault checked on entry; per-second burning
  is an optional keeper/client-driven mode.
- **Voice** — WebRTC + SFU (LiveKit / mediasoup style). VK calls are not
  embeddable, only linked.
- **Client** — small HTML/CSS/SVG/Canvas modules, gyroscope, sprites and
  lightweight GLB. No heavy web SDK.

## Roadmap

1. TON Connect wallet connection and real `Æ` balance.
2. `SpaceVault` contract (creation: 10 Æ burn + 290 Æ hold) + testnet deploy.
3. Scene manifest pinned to TON Storage, `.ton` storage record.
4. WebRTC/SFU voice rooms.
5. Invite links, nested quest bubbles, AR anchors via QR markers.

## О проекте

Голосовой пузырь на TON: лёгкий HTML-прототип комнаты, привязанной к
`.ton`-домену. Вход и просмотр бесплатны, речь — за `Æ`, топливо сгорает прямо
в комнате. Интерфейс — английский по умолчанию, переключатель **EN / RU** в
шапке. Прототип не проводит реальных транзакций: TON Connect и контракты —
следующий шаг.

## License

MIT — see [LICENSE](LICENSE). Contributions and issues are welcome: run it
locally, try it on a phone (gyroscope, small screen), and tell us what breaks.
