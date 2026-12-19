# Metaspace Bubbles

A voice bubble on TON: a lightweight, framework-free HTML/Canvas prototype of a
starry room bound to a `.ton` domain. Entry and listening are free; speaking is
paid in `Æ`. White stars are listeners, golden stars are speakers who turned on
speaking with `Æ`.

**Live demo:** <https://metaspace.bogatara.ru/> (mirror: <https://metaspace.su/app/>)

![Metaspace prototype](docs/screenshot.png)

## What works in the prototype

- **Starry room, not a text page.** The app opens directly into the room and
  mostly shows stars: the canvas is the night sky, and each participant is a
  glowing star (white = listener, gold = speaking). A compact icon dock holds
  the controls; all other text is inside sheets.
- **Live presence and voice** — every visitor joins the room as a listener and
  hears the speakers without a microphone: a listener builds a receive-only
  WebRTC connection to every speaker, while a speaker offers audio to everyone
  present (up to 32 listeners, 8 speakers) with a self-hosted coturn TURN
  fallback. Speaking is two taps: the first buys the TON lease, the second
  starts the microphone, so the wallet app switch never happens while the mic
  is live. Signaling is a small Node WebSocket relay.
  iOS/WebView may block remote audio autoplay: a speaker icon appears in the
  dock, and any tap (or that icon) starts playback. This was added after an
  iPhone could see the room but not hear an Android speaker.
- **Room ledger on TON** — one `MetaspaceLedger` contract holds prepaid `Æ` per
  room and wallet (mainnet
  `UQDST8kD3S_fPw9aJDA9VDlnhd581-U2Q8Lpz3BAPl14akSA`). **Charge in** starts from
  10 Æ; **Charge out** returns the remaining room credit minus a 5% commission.
  The same balance pays for speaking and chat, so it survives a browser reload.
- **Speaking** — turning speaking on converts the current room credit into a
  lease of whole minutes at `1 Æ/min`. **Turn speaking off** sends
  `StopSpeaking` and refunds unused whole minutes. The app stops the microphone
  when the lease expires. Voice itself is still WebRTC; the contract records
  who paid for a lease, the relay carries the media.
- **Chat** — any wallet-connected participant with room credit can send a
  message for `1 Æ`. The message is a successful `Chat` transaction; the client
  reads the public TON history via `tonapi.io`. Messages are not stored in the
  contract state and stay public on TON.
- **Donate** — any amount can be sent to the Metaspace treasury with a normal
  TEP-74 jetton transfer. There is no fixed amount and no burn action in the UI.
- **Broadcast recording (MVP)** — the red circle button records what the room
  device hears (remote speakers plus your own microphone while speaking) and
  saves a WAV to TON Storage as a separate bag. The results sheet plays it
  back, shows the BagID and offers a direct WAV download. Format: 16 kHz mono
  PCM, ~1.9 MB/min. The bag is public; encryption / `.ton`-domain gating is
  not implemented yet.
- **Create a space** — domains owned by the connected wallet are listed via TON
  DNS; **Create space · 300 Æ** checks the owner, sends 300 Æ to `SpaceFactory`,
  burns 10 Æ, holds 290 Æ and deploys a `SpaceVault`. The app then enters the
  new room (the RoomLedger is global and already works for any `.ton` name).
- **TON Storage fallback** — the scene (`index.html`, assets, vendor,
  manifests) is published as a TON Storage bag and can be opened as
  `tonsite://metaspace.ton`. The app has no dependency on `space.json` for its
  core flow. Room credit, chat and donations are on TON, so they keep working
  if the website is down. The TON Connect manifest falls back to a copy on
  `raw.githubusercontent.com` for TON Site sessions. Voice still needs the
  signaling relay, which runs on the same server: if only the web endpoint
  fails, voice also needs another relay; if the whole server is down, a second
  TON Storage seed is needed.
- **Language** — English by default, EN / RU switch in the header
  (`localStorage` `metaspace.lang`).
- Zero frontend dependencies, no build step, one HTML file plus vendored TON
  Connect / `@ton/core` bundles.

Live on-chain: TON Connect, the room ledger (charge-in, charge-out, speaking
leases, 1 Æ chat), the treasury donation transfer, space creation through
`SpaceFactory` (mainnet
`UQDGu5URJLEciEL3XypnKj4pYijEwxLNSyqlwwXtjs4pNwBR`), and voice transport
(WebRTC mesh + TURN) and broadcast recording to TON Storage. Not real yet: an
SFU, server-side voice verification, encrypted / `.ton`-gated recordings, quest
contracts, and the UI for closing a SpaceVault and returning its 290 Æ hold.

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
| `app/index.html` | The whole client: starfield, voice, ledger calls, chat, i18n |
| `app/space.json` | Catalog metadata (ledger, fees, creation terms, storage bag) |
| `app/assets/avatar.webp` | Metaspace emblem / icon |
| `app/assets/avatar-192.png`, `app/assets/icon.png` | Icons for TON Connect |
| `app/tonconnect-manifest.json` | Primary TON Connect dApp manifest |
| `app/tonconnect-manifest-fallback.json` | Manifest for TON Site / mirror sessions |
| `app/vendor/` | Self-hosted TonConnect UI, `@ton/core` and Buffer polyfill |
| `voice/` | Signaling + TURN credential server (`ws`, Node) |
| `scripts/publish-scene.sh` | Republish the scene bag, write the new BagID |
| `contracts/contracts/ledger.tact` | `MetaspaceLedger`: credit, chat, speaking lease |
| `contracts/contracts/space.tact` | `SpaceFactory` / `SpaceVault` (creation and hold) |
| `contracts/tests/` | Sandbox tests (space + ledger) |
| `contracts/deployments/` | Mainnet addresses (factory, ledger) |
| `deployments/ton-storage.json` | Current TON Storage BagID and source path |
| `docs/DESIGN.md` | Design decisions behind the prototype |
| `docs/OPS.md` | Services, ports, deploy and verification commands |

## Wallet & Æ payments

The header **Wallet** button opens the TON Connect modal (Telegram, Gram Wallet,
Walt, …). After connecting, the app shows the truncated address and reads the
wallet's `Æ` balance via `tonapi.io`. TON Connect UI and `@ton/core` are
vendored in `app/vendor/`, so the page has no external JS dependency.

| Action | Message | Target |
| --- | --- | --- |
| Charge in (≥10 Æ) | TEP-74 `transfer#0f8a7ea5` + `Charge{room}` | sender's Æ jetton wallet → ledger's Æ wallet |
| Charge out | `Withdraw{room}` on the ledger | ledger's Æ wallet → user (95%) and owner (5%) |
| Chat (1 Æ) | `Chat{room, text}` on the ledger | ledger contract; message lives in the transaction |
| Speak | `Speak{room}` on the ledger | ledger contract; converts room credit to 1 Æ/min lease |
| Stop speaking | `StopSpeaking{room}` on the ledger | ledger contract; refunds unused whole minutes |
| Donate (any amount) | TEP-74 `transfer#0f8a7ea5` | project ops wallet |
| Create space (300 Æ) | TEP-74 transfer + `CreateSpace{domain}` | `SpaceFactory` |

- `Æ` jetton master:
  `EQDptzse--Atn4hDt2dGl3TxAN0Ak6taYXEiNKOg7EAibChH` (7 decimals).
- Ledger mainnet:
  `UQDST8kD3S_fPw9aJDA9VDlnhd581-U2Q8Lpz3BAPl14akSA`.
- Treasury/owner:
  `UQDYwXMkBRg52a3-5pVdnaIVBfRtWA9nKkvP8B5X2IJ5PXWT`.
- Withdrawal commission: `5%` in `contracts/contracts/ledger.tact`
  (`WITHDRAW_FEE_BPS`) and in the client `chargeNote`.

Verified on mainnet on 19.12.2026: ledger deploy, 10 Æ charge, one `Chat`
message, and a `Withdraw` that returned the remaining credit minus the 5% fee.
The on-chain smoke script is `contracts/scripts/smoke-ledger.ts` (it spends real
Æ; use it deliberately).

## Contracts

`contracts/contracts/ledger.tact` (Tact 1.6.13, mainnet):

- **MetaspaceLedger** — global room cashier. `SetJettonWallet` (owner only) binds
  its own Æ wallet; `Charge` notifications credit `(room, sender)`, `Chat`
  debits 1 Æ, `Speak` converts the room credit into minutes, `StopSpeaking`
  refunds unused whole minutes, and `Withdraw` sends the remainder (95%) plus
  the fee (5%) to the owner. Chat and spent speaking minutes accumulate as
  tracked revenue; the owner-only `Sweep` message sends it to the owner without
  touching user credit. `balanceOf(key)` and `speakingUntil(key)` getters take a
  hash of `room + wallet`.

`contracts/contracts/space.tact`:

- **SpaceFactory** (mainnet
  `UQDGu5URJLEciEL3XypnKj4pYijEwxLNSyqlwwXtjs4pNwBR`) receives 300 Æ with
  `CreateSpace{domain}`, burns 10 Æ, holds 290 Æ, deploys `SpaceVault` and
  stores a record keyed by `(creator, sha256(domain))`.
- **SpaceVault** — `CloseVault` by creator or factory triggers a 290 Æ refund.
  Domain ownership is verified client-side via TON DNS; a keeper attestation is
  still the next hardening step.

```bash
cd contracts
npm install
npm run build          # tact compile
npm test               # SpaceVault + MetaspaceLedger sandbox tests
npm run deploy         # SpaceFactory
npm run deploy:ledger  # MetaspaceLedger
npm run sweep:ledger   # owner-only: send tracked chat/speaking revenue to owner
```

Deploy logs: `contracts/deployments/mainnet.json` and
`contracts/deployments/mainnet-ledger.json`.

## Design in one page

- **Space = `.ton` domain + SpaceVault.** The domain's `storage` record points
  to a TON Storage bag with the scene. The RoomLedger is global and keyed by
  room name in its storage.
- **Rules on-chain, content as a hash.** Ownership, prepaid credit, speaking
  leases and chat receipts live on TON. Scenes, images and audio live in TON
  Storage as a `BagID`.
- **TON Storage is public.** Anyone with a `BagID` can fetch it. Private zones
  need encryption with a key held by a gatekeeper.
- **No timers in TVM.** A contract runs on incoming messages only. A speaking
  lease is an `expiresAt`; the client stops the microphone when it expires.
- **Voice** — WebRTC P2P mesh (max 8 speakers, 32 listeners) with TURN; a
  listener is receive-only and can join/listen for free. An SFU is next. iOS
  audio is unlocked on the first tap; a speaker icon appears if playback was
  initially blocked.
- **Fallback** — the static app is in TON Storage; the ledger, chat and
  donations do not need the website. Voice signaling and the TON Storage seed
  still need server infrastructure; use a second seed for whole-server
  resilience.
- **Client** — small HTML/CSS/SVG/Canvas modules, no heavy web SDK.

## Roadmap

1. ~~TON Connect wallet connection and real `Æ` balance.~~ Done.
2. ~~`SpaceVault` contract + deploy.~~ Done.
3. ~~Scene in TON Storage.~~ Done; `.ton` `Site`/`Storage` records are the owner
   step.
4. ~~WebRTC voice transport.~~ Done; SFU next.
5. ~~On-chain room ledger: charge in/out, chat, speaking lease, donate.~~ Done.
6. Second TON Storage seed / second signaling relay; invitation links; nested
   quest bubbles; AR anchors via markers.

## О проекте

Голосовой пузырь на TON: лёгкий HTML-прототип комнаты, привязанной к
`.ton`-домену. Вход и прослушивание бесплатны. Белые звёзды — слушатели,
золотые — те, кто включил говорение за `Æ`. На экране почти нет текста:
звёздное пространство и компактный док с иконками.

Ончейн-касса комнаты (mainnet
`UQDST8kD3S_fPw9aJDA9VDlnhd581-U2Q8Lpz3BAPl14akSA`): **Зарядить** от 10 Æ,
**Разрядить** с комиссией 5%, говорение `1 Æ/мин`, чат `1 Æ` за сообщение.
**Donate** — любая сумма в казну. Чат и баланс комнаты остаются рабочими,
если сайт недоступен, потому что живут в TON; сцена лежит в TON Storage.
Для голоса нужен сигнальный релей, для TON Storage — сид. Интерфейс —
английский по умолчанию, переключатель **EN / RU** в шапке. Создание
пространства — 300 Æ через `SpaceFactory` (10 burn + 290 hold). Осталось:
SFU, второй сид TON Storage/релей, DNS-записи `Site`/`Storage` для
`metaspace.ton`, keeper-attestation домена и квесты.

## License

MIT — see [LICENSE](LICENSE). Contributions and issues are welcome: run it
locally, try it on a phone (microphone, gyroscope, small screen), and tell us
what breaks.
