# Metaspace ops (19.12.2026, updated with the room ledger)

This host is bogatara (Webdock, `193.182.134.44`). All services are managed by
systemd; Caddy terminates HTTPS and serves the static app.

## Static sites

| URL | Root |
| --- | --- |
| <https://metaspace.bogatara.ru/> | `/var/www/metaspace.app` |
| <https://metaspace.su/> (landing) | `/var/www/metaspace.su` |
| <https://metaspace.su/app/> (mirror) | `/var/www/metaspace.su/app` |

Deploy from `/home/iurii/metaspace`:

```bash
sudo cp -a app/. /var/www/metaspace.app/
sudo rm -rf /var/www/metaspace.su/app && sudo mkdir -p /var/www/metaspace.su/app
sudo cp -a app/. /var/www/metaspace.su/app/
sudo find /var/www/metaspace.app /var/www/metaspace.su/app -type d -exec chmod 755 {} +
sudo find /var/www/metaspace.app /var/www/metaspace.su/app -type f -exec chmod 644 {} +
```

Repo files are mode `600`; without the `chmod` step Caddy returns `403`.

The landing page was updated in place with the new emblem (`assets/emblem/full.webp`),
`assets/avatar-*.png`, `assets/og.webp`, and aligned `.emblem-hit` hotspots.

## Voice: signaling + TURN

- **Signaling**: `/home/iurii/metaspace/voice/server.js` (Node, `ws`), listens on
  `127.0.0.1:8795`. Service: `metaspace-voice.service`. Caddy routes `/voice*`
  on both app domains to it. Health: `https://metaspace.bogatara.ru/voice/health`.
- **Presence**: the client connects as soon as the room opens. It announces
  `speaking=0` for listeners and `speaking=1` for speakers; old clients that did
  not send the flag are treated as speakers. Up to 32 listeners and 8 speakers
  per room. The server relays `peer-joined` / `peer-state` / `peer-left`, so
  the UI can draw white listener stars and gold speaker stars.
  Liveness: the client sends `{type:"ping"}` every 12 s and receives
  `{type:"pong", peers:[...]}`; the pong carries the authoritative roster, so a
  missed `peer-joined` is repaired on the next heartbeat. The server pings the
  socket every 30 s and terminates connections that stopped answering. On
  `visibilitychange`/`pageshow`/`online` the client reopens the presence socket
  (`refreshPresence(true)`) so a phone returning from the background or the
  wallet immediately sees every star. Wallet connect/disconnect only announces
  the new name/account over the live socket instead of reconnecting it.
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
- **TURN**: coturn (`coturn.service`), UDP/TCP 3478, relay UDP 49160–49200,
  external IP `193.182.134.44`. It uses `use-auth-secret` with the shared secret
  in `/home/iurii/.config/metaspace/voice.env` (mode 600, not in git). The
  signaling server issues per-user time-limited credentials (TTL 24 h) in the
  `welcome` message. ICE servers include both the literal IPv4 TURN URLs and
  `turn:metaspace.bogatara.ru:3478` (UDP/TCP), so IPv6-only mobile networks can
  reach TURN via DNS64 as well. Both forms were smoke-tested with
  `turnutils_uclient`.
- **UFW**: `3478/tcp`, `3478/udp`, `49160:49200/udp` allowed.
- **Billing**: prepaid room credit lives in `MetaspaceLedger` on TON. Starting
  speaking converts the whole room credit into whole minutes at 1 Æ/min and
  records `speakingUntil`; stopping early sends `StopSpeaking` and refunds
  unused whole minutes. The client stops the microphone when the lease expires.
  The contract records the paid lease; it cannot verify that audio was actually
  sent. An SFU/server-side verification remains a later step.
  **Microphone flow**: the microphone click is remembered across the wallet
  connection (`requireWallet(callback)` → `pendingWalletCall`). After the wallet
  connects the flow resumes: with credit it sends the `Speak` lease transaction
  immediately; with less than 1 Æ it asks the wallet for the minimum 10 Æ
  charge first, then sends `Speak` once the credit is visible. The second tap
  starts the microphone once the lease is ready.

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


## Room ledger (credit, chat, speaking lease)

- Contract source: `/home/iurii/metaspace/contracts/contracts/ledger.tact`.
- Mainnet: `UQDST8kD3S_fPw9aJDA9VDlnhd581-U2Q8Lpz3BAPl14akSA`
  (raw `0:d24fc903dd2fdf3f0f5a24303d54396785de7cd7e53643c2e9cf70403e5d786a`).
- Owner / treasury: `UQDYwXMkBRg52a3-5pVdnaIVBfRtWA9nKkvP8B5X2IJ5PXWT`.
- Ledger Æ wallet: `UQAD3kvlBSpT5wOUmbMiWP1rTN4sEiSW_OKmT1gqdU4I0plR`.
- Deployment log: `contracts/deployments/mainnet-ledger.json`.
- Operations:
  - `Charge in`: TEP-74 transfer to the ledger with an inline `Charge{room}`
    forward payload. Minimum 10 Æ. Credit is keyed by
    `hash(sha256(room) · wallet)`.
  - `Chat`: user sends a TON message with `Chat{room, text}` to the ledger; the
    contract requires the prepaid credit and leaves the message in the public
    transaction. The client reads `Chat` transactions via
    `GET /v2/blockchain/accounts/<ledgerRaw>/transactions`.
  - `Speak`: converts all current room credit into whole minutes at 1 Æ/min.
  - `StopSpeaking`: refunds unused whole minutes to credit. Chat and spent
    speaking minutes are tracked as `revenue`; `Sweep` pays it to the owner.
  - `Withdraw`: requires ≥0.16 TON attached; sends 95% to the user and 5% to
    the owner, then removes the credit.
  - `Sweep`: owner only, sends all tracked chat/voice revenue from the ledger's
    Æ wallet to the owner. User credit stays untouched. The client does not
    call it; run `cd contracts && npm run sweep:ledger` from the server when
    there is revenue.
  - `balanceOf(key)`, `speakingUntil(key)` and `revenue()` getters are called
    by tonapi / ops scripts.
- It is a single global contract, so room credit/chat already work for any
  `.ton` room if the scene and indexers are reachable.
- Client fallback: if the website is down, open the same scene from TON Storage
  (`tonsite://metaspace.ton`). Chat, credit and donations still work; the
  client uses `tonapi.io` and a raw-GitHub fallback TON Connect manifest. Voice
  still needs the WebSocket relay. See "Known gaps".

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
- **Current BagID** (19.12.2026, microphone payment prompt + presence heartbeat):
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
  same addresses. For `tonsite://metaspace.ton` the domain's **Site** field
  must point to the bag with "Host in TON Storage" checked; the **Storage**
  field points to the same bag for TON Storage downloads. Both are set by the
  owner of `metaspace.ton` (`advisioner.ton`) at `dns.ton.org` → domain → Edit.
  We do not have that wallet on the server, so the DNS fields are the owner
  step. **Both fields must use the current BagID**; the old 27f05465… bag is
  from the old lobby UI and does not contain the star room / ledger code. The
  current bag is `4ac508d7…` (see above).

  Diagnosed on 19.12.2026: `storage` record already held the new bag, but
  `site` record still held the old `dns_adnl_address` (ADNL address, old
  article). Setting **Site** to the bag with "Host in TON Storage" changes the
  `site` record to `dns_storage_address` and serves the new app. Telegram's
  TON Site browser may cache the old page; reopen the link after saving.
- **Public:** anyone with the BagID can download the scene. Put no secrets in
  the bag; closed zones need encryption with the key held by a SpaceVault
  gatekeeper.

## Wallet / contracts

- Ops wallet seed: `/home/iurii/.config/metaspace/ops.seed` (mode 600, not in
  git). Ops wallet: `UQDYwXMkBRg52a3-5pVdnaIVBfRtWA9nKkvP8B5X2IJ5PXWT`.
- SpaceFactory (mainnet): `UQDGu5URJLEciEL3XypnKj4pYijEwxLNSyqlwwXtjs4pNwBR`.
- MetaspaceLedger (mainnet): `UQDST8kD3S_fPw9aJDA9VDlnhd581-U2Q8Lpz3BAPl14akSA`.
- Deploy/QA commands are in `contracts/README`-style notes in the main README
  and `contracts/scripts/`.

## Known gaps

1. `.ton` `Site`/`Storage` records for `metaspace.ton` need the owner wallet
   (`advisioner.ton`) and the current BagID.
2. The TON Storage seed and voice signaling relay both run on bogatara. If the
   whole server is down, the scene needs a second seed and voice needs another
   relay; chat/credit/donations still live on TON. If only the HTTP site is
   down, the TON Site scene still opens.
3. Voice is a P2P mesh, not an SFU. The ledger records a paid speaking lease,
   but it cannot verify that audio was actually transmitted; the server-side
   lease check belongs with the SFU/SFU billing next.
4. Chat history is read from the public transaction index (`tonapi.io`) and is
   not stored in ledger state. Messages are public and remain in TON history.
5. Keeper attestation of domain ownership + automatic refund when the domain
   is lost.
6. Voice UI has no push-to-talk / per-participant volume / spatial audio yet.
