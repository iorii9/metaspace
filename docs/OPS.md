# Metaspace ops (20.12.2026, updated with the 1000 Æ gate and free room chat)

This host is bogatara (Webdock, `193.182.134.44`). All services are managed by
systemd; Caddy terminates HTTPS and serves the static app.

## Static sites

| URL | Root |
| --- | --- |
| <https://metaspace.bogatara.ru/> | `/var/www/metaspace.app` |
| <https://metaspace.su/> (landing) | `/var/www/metaspace.su` |
| <https://metaspace.su/app/> (mirror) | `/var/www/metaspace.su/app` |
| `tonsite://metaspace.ton` (TON Site ADNL) | `/var/www/metaspace.app-ton` |

Deploy from `/home/iurii/metaspace`:

```bash
sudo cp -a app/. /var/www/metaspace.app/
sudo rm -rf /var/www/metaspace.su/app && sudo mkdir -p /var/www/metaspace.su/app
sudo cp -a app/. /var/www/metaspace.su/app/
sudo find /var/www/metaspace.app /var/www/metaspace.su/app -type d -exec chmod 755 {} +
sudo find /var/www/metaspace.app /var/www/metaspace.su/app -type f -exec chmod 644 {} +
sudo python3 scripts/build-ton-site.py
sudo systemctl restart metaspace-site-static
```

Repo files are mode `600`; without the `chmod` step Caddy returns `403`.

The TON Site backend (`metaspace-site-static`) serves
`/var/www/metaspace.app-ton`, not the Caddy root. `scripts/build-ton-site.py`
copies `app/` there, injects
`<base href="https://metaspace.bogatara.ru/">` and skips the optional
`space.json` fetch. It must be rerun after every app deploy. Reason: the magic
TON gateway serialises asset requests by about 30 seconds each, so a multi-file
app stalls in Telegram's TON Site browser even when the root HTML arrives.
Only the root HTML goes through ADNL; JS/CSS/images come from the HTTPS app. The
HTTPS sites keep using `/var/www/metaspace.app` and `/var/www/metaspace.su/app`.

The landing page was updated in place with the new emblem (`assets/emblem/full.webp`),
`assets/avatar-*.png`, `assets/og.webp`, and aligned `.emblem-hit` hotspots.

**TON Connect manifests:** each app origin uses its own manifest. The primary
app at `https://metaspace.bogatara.ru/` points at
`/tonconnect-manifest.json` (`url: https://metaspace.bogatara.ru`). The mirror
at `https://metaspace.su/app/` points at `/app/tonconnect-manifest-su.json`
(`url: https://metaspace.su/app/`, icon on the same origin). Pointing the
mirror at `/tonconnect-manifest.json` (404) or giving it the primary `url`
made the TON Connect handshake bounce in wallet in-app browsers. Keep the
per-origin manifests in sync with `app/`.

Any `.ton` TON Site origin uses the dynamic manifest from the HTTPS relay:
`GET https://metaspace.bogatara.ru/voice/tonconnect-manifest?domain=<host>`
returns `{"url":"https://<host>","name":"Metaspace","iconUrl":
"https://metaspace.bogatara.ru/assets/icon.png"}`. The manifest is fetched over
HTTPS (fast, CORS open) while its `url` still identifies the `.ton` site, so
TonConnect does not bounce on a cross-origin `url`; serving a manifest file from
the TON Site itself would add another slow ADNL subresource request.

## Voice: signaling + TURN

- **Signaling**: `/home/iurii/metaspace/voice/server.js` (Node, `ws`), listens on
  `127.0.0.1:8795`. Service: `metaspace-voice.service`. Caddy routes `/voice*`
  on both app domains to it. Health: `https://metaspace.bogatara.ru/voice/health`.
- **Presence**: the client connects only after the wallet gate opens the room.
  It announces `speaking=0` for listeners and `speaking=1` for speakers; old
  clients that did not send the flag are treated as speakers. The wallet address
  is sent as `account=0:...`; see "Entry gate and free chat" below. Up to 32 listeners and 8 speakers
  per room. The server relays `peer-joined` / `peer-state` / `peer-left`, so
  the UI can draw white listener stars and gold speaker stars.
  Liveness: the client sends `{type:"ping"}` every 12 s and receives
  `{type:"pong", peers:[...]}`; the pong carries the authoritative roster, so a
  missed `peer-joined` is repaired on the next heartbeat. The server pings the
  socket every 30 s and terminates connections that stopped answering. On
  `visibilitychange`/`pageshow`/`online` the client reopens the presence socket
  (`refreshPresence(true)`) so a phone returning from the background or the
  wallet immediately sees every star. Wallet connect/disconnect now opens or
  closes the room: unlock the gate, reconnect presence with the new account under
  the new wallet, or close presence, voice and the chat modal and show the gate.
- **Media**: WebRTC P2P mesh (max 8 speakers) with a TURN fallback. A listener
  opens receive-only peers to speakers; a speaker offers audio to every peer
  present, so listeners hear. Switching between listener and speaker clears and
  rebuilds the audio peers (a receive-only PC cannot start sending a mic).
  Audio never goes through the signaling process.
- **iOS audio**: Safari/WKWebView can reject remote `<audio>.play()` without a
  gesture. The client attempts play automatically, and if it is blocked it
  shows a speaker button in the dock; tapping anywhere (or the button) calls
  `play()` inside the gesture. `unlockAudio()` also resumes an AudioContext and
  plays a silent sample on the first pointerdown.
- **Recovery and diagnostics**: a listener without an audio connection sends
  `audio-request`; the speaker re-offers. A failed/disconnected peer connection
  or one stuck in `new`/`connecting` for 9 s is retried (up to 8 times per 30 s).
  If `<audio>.play()` is rejected, the client also tries Web Audio and shows a
  large "Enable sound" banner above the room; tapping it (or anywhere) calls play
  inside the gesture. Clients send `diag` events (`welcome`, `mic`, `play-ok`,
  `play-fail`, `pc`, `ice-err`, `audio-blocked`) over the signaling socket;
  `journalctl -u metaspace-voice | grep diag` shows what a phone saw. Add
  `?debug=1` to the page for an on-screen diagnostics overlay.
- **Spaces directory**: `GET /voice/spaces?fresh=1` returns the root room and
  every SpaceVault indexed from SpaceFactory v1/v2 creation transactions,
  with live `peers`, `speakers` and `recording` counts. `GET /voice/rooms`
  returns only spaces with live presence. The index lives in
  `voice/spaces.js` and is cached for 60 seconds; `fresh=1` forces a rescan.
  SpaceFactory exposes no enumeration getter and no events, so the relay reads
  `JettonTransferNotification` transactions and decodes the `CreateSpace`
  forward payload. New spaces can publish their own TON Storage scene and TON
  Site: the client ✦ sheet lists the wallet's `.ton` domains in **My spaces**,
  shows the TON Site/DNS state and offers **Publish TON site** for a created
  space (see "Per-space TON Storage and TON Site" below). It also lets a user
  preselect an owned domain for the 300 Æ creation flow.
- **Entry gate and free chat**:
  - **Gate.** The room is for wallets holding at least 1000 Æ. The client checks
    the jetton balance before entering; the signaling server repeats the check
    for every WebSocket connection (presence, voice and chat). Connections without
    an account, below 1000 Æ, or when tonapi cannot be reached are closed with
    `access_required`, `access_denied` or `access_unavailable`. Env:
    `VOICE_ACCESS_GATE` (default `1`), `VOICE_ACCESS_MIN_AE` (default `1000`),
    `AE_JETTON_MASTER` and `TONAPI`. The balance cache is in memory for 15 s.
    **This is a product gate, not cryptographic ownership proof**: the client
    supplies the account address, and the server checks that address's balance;
    a forged direct connection with someone else's address is not prevented. A
    TON Connect `ton_proof` session signature is the next hardening step.
  - **Chat.** With the gate open, chat is free and off-chain. The client sends
    WebSocket `chat {text, cid}`; the relay stores it in
    `/home/iurii/.local/share/metaspace-chat.db` (SQLite, mode 600), broadcasts
    `chat {message, cid}` to the room, and returns the last 200 messages on
    `chat-history`. It keeps the last 500 per room. Limits: 400 UTF-8 bytes,
    600 ms between messages, 30 messages/min per socket; errors use
    `chat-error {code, cid}`. The server never logs message text. The old
    on-chain `Chat` op is still in `MetaspaceLedger` but the app no longer sends
    it. Chat requires the signaling relay; `node:sqlite` is used (falls back to
    in-memory messages if unavailable). Message moderation is not implemented
    yet beyond the rate limit.
  - **Not covered:** the public `/voice/recordings` GET endpoints and the static
    app files remain public; the gate protects room presence/voice/chat, not
    TON Storage bags.
- **TURN**: coturn (`coturn.service`), UDP/TCP 3478, relay UDP 49160–49200,
  external IP `193.182.134.44`. It uses `use-auth-secret` with the shared secret
  in `/home/iurii/.config/metaspace/voice.env` (mode 600, not in git). The
  signaling server issues per-user time-limited credentials (TTL 24 h) in the
  `welcome` message. ICE servers include both the literal IPv4 TURN URLs and
  `turn:metaspace.bogatara.ru:3478` (UDP/TCP), so IPv6-only mobile networks can
  reach TURN via DNS64 as well. Both forms were smoke-tested with
  `turnutils_uclient`.
- **UFW**: `3478/tcp`, `3478/udp`, `49160:49200/udp` allowed.
- **Billing**: prepaid voice balance lives in `MetaspaceMeter` on TON. The
  voice relay is the contract's operator and meters `1 Æ/min` only while a
  speaking WebSocket is alive. Microphone on/off never signs a transaction;
  only **Charge in** and **Withdraw** do. With no available balance the
  microphone button is disabled. The relay settles used units (1 unit = 10⁻⁷
  Æ) when the session ends and retries every 30 s; the in-flight nonce is
  persisted before sending so a crash cannot double-debit.
  **Lifecycle**: a hidden browser tab keeps the speaking WebSocket and the
  meter alive (so the user can switch tabs). Closing the tab/page, losing the
  socket, 120 s without an application ping, or hitting zero balance closes the
  session and settles it. The client reconnects the microphone when it returns
  to a visible page after a dropped socket, unless the user explicitly turned
  the microphone off. In Telegram, closing the mini app/TON Site destroys the
  WebView and closes the socket; if Telegram merely backgrounds a still-alive
  WebView, the OS may suspend the WebView or microphone, in which case the
  liveness timeout stops billing. If the OS mutes or ends the audio track while
  the microphone button is still on, the client closes the speaking socket
  after 3 s of silence. A web app cannot guarantee background microphone
  capture on mobile OSes.
  **Meter service**: `voice/meter.js`; SQLite
  `/home/iurii/.local/share/metaspace-meter.db`; env `VOICE_METER`,
  `VOICE_METER_DB`, `VOICE_METER_REQUIRED` (default 1), `METASPACE_OPS_SEED`,
  `TONCENTER_ENDPOINT`/`TONCENTER_API_KEY`; getters and reconciliation use
  `tonapi.io`. Endpoint:
  `GET /voice/meter?room=…&account=0:…[&fresh=1]` returns `balance`,
  `pending`, `available`, `active` in 10⁻⁷ Æ units. The key is
  `sha256(room) · account`, so voice credit is per room; the app labels the
  sheet "Voice balance in this room" and shows the current room under the
  header. Switching rooms closes the old signaling socket and opens a new one
  for the new room; a stale meter response from the previous room is ignored.

Quick checks:

```bash
curl -s https://metaspace.bogatara.ru/voice/health
systemctl is-active metaspace-voice coturn
```

TURN auth smoke test (prints no secret):

```bash
SECRET=$(grep '^TURN_SECRET=' /home/iurii/.config/metaspace/voice.env | cut -d= -f2)
U=$(python3 -c "import time,hmac,hashlib,base64;u=str(int(time.time())+3600)+':test';print(u+' '+base64.b64encode(hmac.new(b'$SECRET',u.encode(),hashlib.sha1).digest()).decode())")
set -- $U; turnutils_uclient -v -u "$1" -w "$2" -y 193.182.134.44
```


## Broadcast recording (WAV -> TON Storage)

- **UI**: the red circle button in the dock starts/stops recording of the
  room. A timer badge shows the elapsed time; other participants see a small
  red dot on the same button while someone is recording. The recorder
  captures what that device hears (all remote speakers) plus its own
  microphone while it is speaking; sources are normalised to `1/n` so the
  mix does not clip.
- **Format**: WAV, PCM 16-bit mono, 16 kHz (~1.9 MB/min; server cap 300 MB).
  The browser captures with Web Audio (`ScriptProcessorNode`) and uploads the
  finished file after Stop. The recording is kept in the tab's memory, so a
  very long broadcast is limited by phone RAM; streaming capture/SFU
  recording is the next step.
- **Upload**: `POST /voice/recordings` with `Content-Type: audio/wav` and
  `X-Voice-Token`. The token arrives in the signaling `welcome` message and
  is valid while that WebSocket is open; CORS is open so the TON Site and
  other origins can upload through the relay. The server validates the WAV
  header, writes
  `/home/iurii/.local/share/metaspace-recordings/.rec-<id>/<room>-<id>.wav`
  (hidden directory, so the WAV is at the bag root), creates a TON Storage
  bag from that directory (`POST http://127.0.0.1:8796/api/v1/create`) and
  appends the entry to `index.json`.
- **Playback / verification**:
  - the results sheet has an inline player, `Listen`, `Download WAV`, the
    room/duration/format line and the BagID;
  - `GET /voice/recordings/<id>` serves the WAV (`Range` supported);
    `?download=1` forces an attachment;
  - `GET /voice/recordings?room=<room>` lists the latest 100 recordings;
  - `curl -s "http://127.0.0.1:8796/api/v1/details?bag_id=<BAG>"` shows the
    bag (`files`, `completed`, `seeding`); a second tonutils-storage node
    downloads it in seconds.
- **Signaling**: clients send `rec-start` / `rec-stop`; the relay broadcasts
  `rec-state {active, count}` and includes the current state in `welcome`.
- **Not in v1**: no encryption and no `.ton`-domain gate (the bag is public
  like the scene), no link to room billing, and the recording is uploaded
  only after Stop. A closed tab loses an active recording.
- **Disk**: recordings stay on disk to seed their bags; the directory grows
  by roughly 1.9 MB per recorded minute. Check with
  `du -sh /home/iurii/.local/share/metaspace-recordings`.

## Voice meter (credit, operator debit, withdraw)

- Contract source: `/home/iurii/metaspace/contracts/contracts/meter.tact`.
- Mainnet: `UQCIlfS7cmxfXJkT81KSk2J_wSp3v2Ira7s4Ii8-1d6gtL-U`
  (raw `0:8895f4bb726c5f5c9913f3529293627fc12a77bf622b6bbb38222f3ed5dea0b4`).
- Owner / operator / treasury: `UQDYwXMkBRg52a3-5pVdnaIVBfRtWA9nKkvP8B5X2IJ5PXWT`.
- Meter Æ wallet: `UQAkdUd9sUB_xYKUi38qqLZPhPpml0RvWcD44TN-JlcOrOfE`.
- Deployment log: `contracts/deployments/mainnet-meter.json`.
- Operations:
  - `Charge in`: TEP-74 transfer to the meter with an inline `Charge{room}`
    forward payload. Minimum 10 Æ. Balance keyed by
    `hash(sha256(room) · wallet)`.
  - `Debit`: owner/operator only, `{room, user, amount, nonce}`; the relay
    sends one when a speaking session ends. The contract stores the nonce;
    repeats are no-ops. `balanceOf(key)` and `nonceOf(key)` getters are used by
    the relay.
  - `GrantCredit`: owner-only migration hook. Used once on 20.12.2026 to move
    573 Æ from the old ledger to the owner's room balance.
  - `Withdraw`: user-only, requires ≥0.16 TON attached; sends 95% to the user
    and 5% to the owner, then removes the balance.
  - `Sweep`: owner-only; sends tracked revenue to the owner.
- Relay state: `/home/iurii/.local/share/metaspace-meter.db` table `meter`
  (`room`, `account`, `pending_units`, `nonce`, `inflight_nonce`,
  `inflight_amount`). Pending units are settled on session end, on boot, and
  every 30 s; the in-flight row is written before the transaction so restart
  reconciliation uses the contract nonce.
- **Wallet transaction guard (app)**: `txBusy` is tokenized. It is released as
  soon as the wallet call settles, while the on-chain confirmation poll
  continues in the background; a 120 s timeout covers a lost wallet return, so
  one stuck prompt cannot block later transactions. Charge, Create and
  Publish hold the guard only for the wallet call; validation errors release
  it in `finally`.
- Legacy `MetaspaceLedger` (mainnet
  `UQDST8kD3S_fPw9aJDA9VDlnhd581-U2Q8Lpz3BAPl14akSA`) is still deployed with
  0 revenue/credit after the migration; the app no longer calls it. Its old
  `Chat`, `Speak`, `StopSpeaking` ops remain for history.

## TON Storage scene

- **Node**: `tonutils-storage` v1.5.5 at `/home/iurii/.local/bin/tonutils-storage`,
  DB `/home/iurii/.local/share/metaspace-storage` (config there too), API
  `127.0.0.1:8796`, ADNL UDP `17555` (UFW open). Service:
  `metaspace-storage.service`.
- **Scene source**: `/home/iurii/.local/share/metaspace-storage/.scene` —
  `index.html`, `assets/`, `vendor/`, `tonconnect-manifest.json` and
  `tonconnect-manifest-fallback.json` (no `space.json`; the catalog lives
  outside the bag). The directory name starts with a dot so `tonutils-storage`
  stores `dir_name` empty and `index.html` sits at the bag root. This is required for `tonsite://<domain>` with
  "Host in TON Storage"; a normal `scene/` folder would put everything under
  `scene/` and `/` would not resolve.
- **Publish / update**:

  ```bash
  cd /home/iurii/metaspace
  ./scripts/publish-scene.sh
  ```

  The script rebuilds the scene dir, calls `POST /api/v1/create`, and writes
  the new BagID to `app/space.json` and `deployments/ton-storage.json`.
  The app displays the BagID in the "What is this" sheet.
- **Current BagID** (19.12.2026, older than the live app; it predates the 1000 Æ
  gate and free chat):
  `4ac508d77f265cce117de7d9f61e468b038fd516f7eac2f5dc37631070d6d095`.
  Confirm with `app/space.json` and `deployments/ton-storage.json` after the
  last `publish-scene.sh` run. The bag is rebuilt by content hash, so every
  publish produces a new BagID and the owner has to update the `.ton`
  `Site`/`Storage` records again. The catalog `app/space.json` stays outside
  the bag on purpose. The fallback manifest is fetched from
  `https://raw.githubusercontent.com/iorii9/metaspace/refs/heads/main/app/tonconnect-manifest-fallback.json`
  (the `refs/heads/main` form is what worked reliably; the bare `main` raw URL
  returned 404).
- **Replication check** (second node downloads from the public seed):

  ```bash
  curl -s -X POST -H 'Content-Type: application/json' \
    -d '{"bag_id":"<BAG_ID>","path":"/tmp/ts-client/downloads","download_all":true}' \
    http://127.0.0.1:8797/api/v1/add
  ```

- **Load it in the browser**: the regular app uses the Webdock cache at the
  same addresses. The domain's **Storage** field points to the current bag
  `4ac508d7…` (TON Storage downloads). **Site** as of 20.12.2026 12:56 UTC
  points to our ADNL `b7bb5b1d…`; the domain is again served by the local
  reverse proxy below.

  Diagnosed on 19.12.2026: the `site` record was set to the bag with "Host in
  TON Storage" (dns_storage_address 0x7473). That is the documented static-site
  setup and a fresh tonutils-storage node downloads the bag in ~5 s, but the
  public gateway `metaspace-dton.magic.org` (used by Telegram's TON Site
  browser) kept answering `Torrent added, please refresh the page to download
  the file` for every path and never served it. The old ADNL site
  (`4A845B…`, TONNET) still answered through the same gateway, so the site was
  switched back to an ADNL-hosted TON Site (reverse proxy on this server) while
  the bag stays in the Storage record.

  **20.12.2026 DNS history:** at 12:20 UTC the owner switched `site` from our
  ADNL `b7bb5b1d…` to the old TONNET ADNL `4a845ba9…`; at 12:47 UTC a
  `change_dns_record` call for `site` arrived without a value and deleted the
  record (404/502); at 12:56 UTC the owner restored `site` to our ADNL
  `b7bb5b1d…`. Our reverse proxy was running throughout. The TON DNS item is
  `0:2dd35470875e140c4aa00c15266aafda373e6fc87024db4c52745a2e280e38e9`; the key
  for `site` is `fbae041b02c41ed0fd8a4efb039bc780dd6af4a1f0c420f42561ae705dda43fe`.
  A DNS body without the `value` ref deletes the record; keep the value ref.

## TON Site (ADNL reverse proxy)

This proxy serves the TON Site shell to the TON network over ADNL/RLDP, so
Telegram's TON Site browser and wallet browsers open `metaspace.ton` without
the TON Storage gateway. The bag remains in the `Storage` record and in
`space.json`. Since 20.12.2026 12:56 UTC the domain's `site` record points back
to our ADNL `b7bb5b1d…`. The shell is the normal app with a `<base>` to the
HTTPS app; see the build note under Static sites.

- Binary: `/home/iurii/.local/bin/tonutils-reverse-proxy` (v0.6.0).
- Config dir: `/home/iurii/.local/share/metaspace-reverse-proxy` (`config.json`,
  mode 600, private key inside).
- Service: `metaspace-ton-site.service` (`--domain metaspace.ton --tx-url`),
  listens UDP `1435` (UFW allowed), proxies to `http://127.0.0.1:8090/`.
- Static backend: `metaspace-site-static.service` — `scripts/serve-static.py`
  8090 on `127.0.0.1`, root `/var/www/metaspace.app-ton` (built by
  `scripts/build-ton-site.py`), with `Cache-Control: no-store` so Telegram's
  TON Site WebView reloads `index.html` after every deploy (plain
  `http.server` let it keep a cached copy across deploys).
- ADNL address: `b7bb5b1dec0a055a1123ddde503ff47299fab336b43ce184fa48407ffbcf5e17`
  (friendly: `w33wwy55qfakwqrepo54ub76rzjt6vtg22dzyme7jeea773z5pboldf`).
- Link the domain: scan the QR of the `ton://transfer/EQAt01Rwh14U…` link in
  `/home/iurii/.local/share/metaspace-reverse-proxy/link-qr.png` from the
  `advisioner.ton` wallet (or paste the hex ADNL into **Site** at dns.ton.org
  with "Host in TON Storage" unchecked). The service waits for the record and
  starts answering automatically.

  ```bash
  sudo journalctl -u metaspace-ton-site -n 30 --no-pager   # ADNL + ton:// link
  curl -s -x http://127.0.0.1:8080 http://metaspace.ton/   # via Tonutils-Proxy
  ```
- **Public:** anyone with the BagID can download the scene. Put no secrets in
  the bag; closed zones need encryption with the key held by a SpaceVault
  gatekeeper.

## Per-space TON Storage and TON Site

- **Relay API**: `POST /voice/spaces/site?domain=<domain>` (indexed non-root
  spaces only) creates the per-space scene bag and returns `bag_id` and the
  shared TON Site ADNL. `GET /voice/spaces/site?domain=<domain>` returns the
  DNS state (`records.site`, `records.storage`, `bag_id`, `published`);
  `fresh=1` bypasses the 60 s status cache. Code: `voice/spacesite.js`.
- **Per-space bag**: just `index.html` — the current app with
  `<base href="https://metaspace.bogatara.ru/">`, a
  `<meta name="metaspace-room" content="<domain>">` and the optional catalog
  fetch removed. Source dir:
  `/home/iurii/.local/share/metaspace-storage/spaces/<domain>/<app-hash>/.scene`
  (hidden basename => `dir_name` empty, `index.html` at the bag root). A new
  app build makes a new directory/bag and never mutates an older bag. Mapping:
  `/home/iurii/.local/share/metaspace-spaces.json` (mode 600).
- **Client flow** (✦ Spaces → My spaces → **Publish TON site**): the app checks
  that the connected wallet owns the domain, asks the relay for the bag, then
  sends two TON DNS `change_dns_record` messages to the domain's DNS item in
  one TonConnect confirmation. `site` (key
  `fbae041b02c41ed0fd8a4efb039bc780dd6af4a1f0c420f42561ae705dda43fe`, value
  `0xad01` + 32-byte ADNL + flags `0`) points to the shared shell ADNL
  `b7bb5b1d…`; `storage` (key
  `49a25f9feefaffecad0fcd30c50dc9331cff8b55ece53def6285c09e17e6f5d7`, value
  `0x7473` + 32-byte bag id) points to the per-space bag. Message body is
  `op 0x4eb1f0f9 · query_id 0 · key 256 · value ref`; this layout was compared
  bit-for-bit with the on-chain `metaspace.ton` `site` transaction. Each
  message carries 0.03 TON. Status is shown per domain (**TON site live**),
  and **Open** enters the room. Publishing requires the `.ton` owner's
  signature: `arctida.ton` and `thegateway.ton` belong to
  `0:a335feb2…`; `metaspace.ton`, `sunclock.ton` and `iakovleviurii.ton`
  belong to `advisioner.ton` (`0:6bfe14c3…`).
- **Shared shell**: the ADNL reverse proxy serves the same HTML for every
  `.ton` host; the app takes the room from `location.hostname` when it ends
  with `.ton`. With the two records set, `https://<domain>` in Telegram opens
  that space's room and the `storage` record gives the TON Storage fallback.
  The magic gateway still requires `site` to be an ADNL: with only a
  `storage` record it shows "Torrent added, please refresh the page…"
  (see 19.12.2026 above).
- **Status check**: relay resolves the DNS item through tonapi `/dns/<domain>`
  and reads the record dictionary via toncenter `runGetMethod` `dnsresolve`
  (category 0); results are cached 60 s.

## Wallet / contracts

- Ops wallet seed: `/home/iurii/.config/metaspace/ops.seed` (mode 600, not in
  git). Ops wallet: `UQDYwXMkBRg52a3-5pVdnaIVBfRtWA9nKkvP8B5X2IJ5PXWT`.
- SpaceFactory (mainnet): `UQAG04zwe56d1tkc3anXQC1zRHvskU3hxF_J9JYAuhZoigU2`.
- Legacy SpaceFactory v1 (holds old SpaceVaults): `UQDGu5URJLEciEL3XypnKj4pYijEwxLNSyqlwwXtjs4pNwBR`.
- MetaspaceMeter (mainnet): `UQCIlfS7cmxfXJkT81KSk2J_wSp3v2Ira7s4Ii8-1d6gtL-U`.
- Legacy MetaspaceLedger (mainnet): `UQDST8kD3S_fPw9aJDA9VDlnhd581-U2Q8Lpz3BAPl14akSA`.
- Deploy/QA commands are in `contracts/README`-style notes in the main README
  and `contracts/scripts/`.

## Known gaps

1. (resolved 20.12.2026 12:56 UTC) The `.ton` `Site` record again points to our
   ADNL `b7bb5b1d…`. The TON Site shell loads its assets from the HTTPS app
   because Telegram's magic gateway serialises asset requests (~30 s each) and
   is itself still intermittent (some root requests time out). The DNS record
   was briefly pointing to old TONNET and then deleted on 20.12; see the DNS
   history above. `Storage` keeps bag `4ac508d7…`, whose scene is older than the
   live app and predates the gate/free chat. Re-run `publish-scene.sh` only
   when the owner is ready to update the `Storage` record to the new BagID.
2. The TON Storage seed and voice signaling relay both run on bogatara. If the
   whole server is down, the scene needs a second seed and voice/free chat need
   another relay; credit and donations still live on TON. If only the HTTP site
   is down, the TON Site scene still opens (but the stored scene is older).
3. Voice is a P2P mesh, not an SFU. The meter contract stores the prepaid
   balance and lets the voice relay debit while a speaking socket is alive; it
   cannot verify that audio was actually transmitted. Media-level verification
   belongs with an SFU next. The relay is the trusted operator.
4. Chat history is now stored in the relay's SQLite database; the on-chain
   `Chat` history is no longer shown. Chat messages are visible to the room and
   are kept on this server; they are not a public TON record. There is no
   moderation beyond the rate limit, and no cryptographic proof that the
   WebSocket's account belongs to the caller.
5. Keeper attestation of domain ownership + automatic refund when the domain
   is lost.
6. Voice UI has no push-to-talk / per-participant volume / spatial audio yet.
7. Broadcast recording is a client-side WAV capture: it is uploaded after Stop
   and held in the tab's memory, so a long broadcast is limited by the device
   RAM and the 300 MB cap. Encryption / `.ton` gate for closed rooms and a
   streaming or SFU recorder are later steps.
