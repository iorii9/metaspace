# Metaspace ops (19.12.2026)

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
- **Media**: WebRTC P2P mesh (max 8 participants per room) with a TURN fallback.
  Audio never goes through the signaling process.
- **TURN**: coturn (`coturn.service`), UDP/TCP 3478, relay UDP 49160–49200,
  external IP `193.182.134.44`. It uses `use-auth-secret` with the shared secret
  in `/home/iurii/.config/metaspace/voice.env` (mode 600, not in git). The
  signaling server issues per-user time-limited credentials (TTL 24 h) in the
  `welcome` message.
- **UFW**: `3478/tcp`, `3478/udp`, `49160:49200/udp` allowed.
- **Billing** is still client-side: the app counts 1 Æ/min against a local fuel
  balance. On-chain VoiceDeposit/settlement and an SFU are the next steps.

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

## TON Storage scene

- **Node**: `tonutils-storage` v1.5.5 at `/home/iurii/.local/bin/tonutils-storage`,
  DB `/home/iurii/.local/share/metaspace-storage` (config there too), API
  `127.0.0.1:8796`, ADNL UDP `17555` (UFW open). Service:
  `metaspace-storage.service`.
- **Scene source**: `/home/iurii/.local/share/metaspace-storage/.scene` —
  `index.html`, `assets/`, `vendor/`, `tonconnect-manifest.json` (no
  `space.json`; the catalog lives outside the bag). The directory name starts
  with a dot so `tonutils-storage` stores `dir_name` empty and `index.html`
  sits at the bag root. This is required for `tonsite://<domain>` with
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
- **Current BagID** (19.12.2026):
  `27f05465eb0c74b4b2d3e656de16b8a834f5d9bb9f88e4affa581d83ebf86695`
  (always confirm with the value in `app/space.json` after a republish).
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
  step.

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
- Deploy/QA commands are in `contracts/README`-style notes in the main README
  and `contracts/scripts/`.

## Known gaps

1. `.ton` storage record for `metaspace.ton` — needs the owner wallet
   (`advisioner.ton`) to sign; BagID is ready.
2. Voice is a P2P mesh, not an SFU; max 8, no server-side billing.
3. Fuel billing and TON Storage bag cannot yet be paid/settled on-chain.
4. Keeper attestation of domain ownership + automatic refund when the domain
   is lost.
5. Voice UI has no push-to-talk / per-participant volume / spatial audio yet.
