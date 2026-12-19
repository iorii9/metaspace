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
  Fuel: `1 Æ / min per participant`; **Charge 30 Æ** sends 30 Æ from your
  wallet to the treasury, **Burn 10 Æ** burns 10 Æ on-chain. Viewing is free;
  **Turn voice on** requests the microphone, joins the room and starts the
  fuel burn. **Voice transport is live**: WebRTC P2P mesh (up to 8 peers) with
  a self-hosted coturn TURN fallback. Mute/unmute and the participant list are
  in the room; voice stops when you leave or fuel reaches zero.
- **Gallery** — six gifts/NFTs (Pepe, Redo, Sunclock, StÆ, Combs, Academy).
  Picking one changes the room accent and becomes the room's centerpiece
  (placeholder art for now).
- **Create a space** — domains owned by the connected wallet are listed via
  TON DNS (`tonapi.io`). **Create space · 300 Æ** checks the domain owner,
  sends a TEP-74 transfer of 300 Æ to `SpaceFactory`, and the factory burns
  10 Æ, holds 290 Æ and deploys a `SpaceVault` bound to the creator wallet and
  the domain. The vault address is computed client-side from the same init
  data and confirmed on chain (`active`).
- **TON Storage scene** — the runnable scene (`index.html`, assets, vendor,
  TON Connect manifest) is published as a seed bag on the Metaspace TON
  Storage node; the BagID is stored in `app/space.json` and shown in the
  "What is this" sheet. The Webdock copy is a fast cache of the same scene.
  The `.ton` `storage` record is the remaining owner-signed step.
- **Links & About** sheets — what the room can show and the protocol's rules
  in one paragraph.
- **Language** — **English by default**, with an **EN / RU** switch in the
  header. The choice is stored in `localStorage` (`metaspace.lang`); all
  strings live in one `STR` dictionary.
- Zero frontend dependencies, no build step, ~50 KB of HTML (plus the vendored
  TON Connect / `@ton/core` bundles).

Live on-chain: **TON Connect** wallet connection, the **30 Æ charge** to the
treasury, the **10 Æ burn** (TEP-74 burn on the Æ jetton
`EQDptzse--Atn4hDt2dGl3TxAN0Ak6taYXEiNKOg7EAibChH`, 7 decimals), **space
creation** through `SpaceFactory` (mainnet
`UQDGu5URJLEciEL3XypnKj4pYijEwxLNSyqlwwXtjs4pNwBR`): 300 Æ → 10 Æ burned,
290 Æ held, `SpaceVault` deployed, and **voice transport** (WebRTC mesh +
TURN). Not real yet: an SFU, server-side voice billing, the `.ton` storage
record, quest contracts and the close/refund button in the UI (contract close
is implemented and tested).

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
| `app/assets/icon.png` | Icon for TON Connect manifest |
| `app/assets/avatar.webp` | New Metaspace emblem (also the app background) |
| `app/tonconnect-manifest.json` | TON Connect dApp manifest |
| `app/vendor/` | Self-hosted TonConnect UI, `@ton/core` bundle and a Buffer polyfill |
| `voice/` | WebRTC signaling + TURN credential server (`ws`, Node) |
| `scripts/publish-scene.sh` | Rebuilds the scene dir, publishes to TON Storage, writes the BagID |
| `contracts/` | `SpaceFactory` / `SpaceVault` (Tact), sandbox tests, deploy scripts |
| `contracts/deployments/` | Deployed contract addresses (mainnet) |
| `deployments/ton-storage.json` | Current TON Storage BagID and source path |
| `docs/DESIGN.md` | Design decisions behind the prototype |
| `docs/OPS.md` | Services, ports, deploy and verification commands |

## Wallet & Æ payments

The header **Wallet** button opens the TON Connect modal (Telegram, Gram Wallet,
Walt, …). After connecting, the app shows the truncated address and the wallet's
`Æ` balance (via `tonapi.io`). TON Connect UI and `@ton/core` are vendored in
`app/vendor/`, so the page has no external JS dependency; the manifest is
`app/tonconnect-manifest.json`.

| Action | Message | Target |
| --- | --- | --- |
| Charge 30 Æ | TEP-74 `transfer#0f8a7ea5`, destination = treasury | sender's Æ jetton wallet, 0.1 TON gas |
| Burn 10 Æ | TEP-74 `burn#595f07bc` | sender's Æ jetton wallet, 0.05 TON gas |

Treasury is the project ops wallet (`UQDYwXMk…5PXWT`), set in `TON.treasury`
in `app/index.html` and in `app/space.json` → `tonconnect`. To point at another
treasury, change both. The manifest URL is pinned to the main domain
(`https://metaspace.bogatara.ru/tonconnect-manifest.json`) and works for the
mirror too.

Verified on mainnet: the burn opcode is supported by the Æ jetton wallet — a
10 Æ burn moved the balance by exactly 10 Æ; the transfer body matches
`@ton/core` byte-for-byte. For a local run on `localhost`, the manifest URL
still points to the public domain (fine for testing the modal; wallets check the
manifest over the network).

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
- **Voice** — WebRTC. v1 uses a P2P mesh (max 8) with TURN; an SFU
  (LiveKit / mediasoup style) is the next step for larger rooms. VK calls are
  not embeddable, only linked.
- **Voice signaling** — small Node WebSocket relay (`voice/server.js`) that
  only forwards SDP/ICE and issues coturn REST credentials; media stays
  peer-to-peer / relayed by TURN and never passes through the signaling
  process.
- **Client** — small HTML/CSS/SVG/Canvas modules, gyroscope, sprites and
  lightweight GLB. No heavy web SDK.

## Roadmap

1. ~~TON Connect wallet connection and real `Æ` balance.~~ Done.
2. ~~`SpaceVault` contract (creation: 10 Æ burn + 290 Æ hold) + deploy.~~ Done
   (mainnet; sandbox-tested; QA create → close → refund passed).
3. Scene in TON Storage — **done** (BagID in `app/space.json`). `.ton`
   storage record — manual owner step.
4. WebRTC voice transport — **done** (mesh + TURN); SFU for larger rooms —
   next.
5. Invite links, nested quest bubbles, AR anchors via QR markers.

## Contracts

`contracts/contracts/space.tact` (Tact 1.6.13):

- **SpaceFactory** — mainnet
  `UQDGu5URJLEciEL3XypnKj4pYijEwxLNSyqlwwXtjs4pNwBR`, owner = ops wallet.
  Receives the 300 Æ TEP-74 transfer with `CreateSpace{domain}`, burns 10 Æ,
  holds 290 Æ in its own Æ wallet, deploys `SpaceVault` and stores a
  `VaultRecord` keyed by `(creator, sha256(domain))`. Refunds on wrong amount,
  duplicate and on close.
- **SpaceVault** — `init(creator, domainHash, domain, factory)`; `CloseVault`
  (creator or factory) → factory refunds 290 Æ to the creator. Address is
  deterministic from the init data.
- Domain ownership is verified client-side through TON DNS (`tonapi.io`); an
  on-chain keeper attestation is the next hardening step (TVM contracts cannot
  call another contract's getters synchronously).

```bash
cd contracts
npm install
npm run build   # tact compile → build/
npm test        # sandbox lifecycle tests
npx tsx scripts/deploy.ts   # deploy SpaceFactory from ~/.config/metaspace/ops.seed
```

Deploy log: `contracts/deployments/mainnet.json`. Verified on mainnet: vault
created for `qa-ops.ton`, 10 Æ burned, 290 Æ refunded on close.

## О проекте

Голосовой пузырь на TON: лёгкий HTML-прототип комнаты, привязанной к
`.ton`-домену. Вход и просмотр бесплатны, речь — за `Æ`, топливо сгорает прямо
в комнате. Интерфейс — английский по умолчанию, переключатель **EN / RU** в
шапке. Уже ончейн: TON Connect, заряд 30 Æ в казну и сжигание 10 Æ, создание
пространства с холдом SpaceVault. Голос — живой WebRTC-mesh через собственный
TURN. Сцена опубликована в TON Storage (BagID в `app/space.json` и на экране
«Что это»). Осталось: SFU, серверный биллинг голоса, DNS-запись `storage`
домена `metaspace.ton` (подписывает владелец `advisioner.ton`).

## License

MIT — see [LICENSE](LICENSE). Contributions and issues are welcome: run it
locally, try it on a phone (gyroscope, small screen), and tell us what breaks.
