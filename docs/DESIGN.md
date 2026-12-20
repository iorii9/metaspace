# Metaspace — design notes

Status: prototype (December 2026). This document captures the reasoning behind
the current HTML prototype and the on-chain direction. The client is static;
voice signaling and TON Storage seeding are small services on bogatara.

20.12.2026 update: the live room is gated to wallets holding at least 1000 Æ;
chat moved to a free off-chain room relay. The ledger still supports the legacy
1 Æ `Chat` op, but the app no longer sends it.

## 1. Vision

A **bubble (Space)** is a room inside Telegram addressed by a `.ton` domain.
Creating a bubble is minted; contents live in TON Storage; entry can be free or
paid (an hour for GRAM or `Æ`); nested bubbles host standalone quests with
hidden prizes; the world rotates with the phone's gyroscope, the camera can
point at real objects, and Telegram gifts can be hidden in the real world as
quests.

## 2. Honest framing: what "on-chain" means

1. **On-chain = rights, minting, access, trace.** The bubble owner, entry
   rules, payment, quest completion and prize are recorded in TON contracts.
   Images, HTML scenes, voxels and video are not stored in the chain — they
   live in **TON Storage** as a bag addressed by hash (`BagID`).
2. **TON Storage is public.** Anyone who knows the `BagID` can download the
   bag. A "closed territory" is not byte secrecy but an **entry condition**:
   content is encrypted and the key is handed out by a key-holder service after
   the `SpaceVault` check (or by the bubble owner). Never store secrets in TON
   Storage unencrypted.
3. **No timer in TVM.** A contract runs only on an incoming message. "Paid for
   an hour" is an `expiresAt` recorded in `SpaceVault`, checked on entry and
   on return to the app. Per-second burning would be an optional mode driven by
   signed ticks and batch `settle`.
4. **No real AR in Telegram WebView.** WebXR is not supported in Android
   System WebView or iOS WKWebView. Available: camera (`getUserMedia`) and
   sensors via the Mini Apps API (`DeviceOrientation`, `Accelerometer`,
   `Gyroscope`). So: gyroscope-rotated world, compass, camera background,
   QR/marker anchors — yes; true world anchoring — later, in a native app.
5. **GPS can be spoofed.** A geo-quest "come and find it" relies on a radius +
   an on-site marker (QR/NFC/sticker) + photos/witnesses + a cheap prize;
   otherwise it is a game of trust.

## 3. Entities

- **.ton domain (TEP-81)** — ownership title and address of a bubble in v1.
  A separate SpaceNFT is not minted: a `.ton` domain is already an NFT, and the
  room follows the domain. (SpaceNFT TEP-62 with `manifest_bag`, `vault`,
  `parent`, cover remains an option for rooms without a domain.)
- **SpaceVault** — on-chain identity of the room: `creator`, `domainHash`,
  `domain`, `factory`, `active`. Created by the factory with 300 Æ;
  `CloseVault` (creator or factory) deactivates it and triggers the refund.
  Entry rules / voice cashier are future fields on the same contract.
- **Scene** — `manifest.json` + HTML/voxels in TON Storage (`BagID`).
- **SpaceFactory** — single mint point: holds the 290 Æ, burns 10 Æ, deploys
  `SpaceVault` records keyed by `(creator, sha256(domain))`.

### `.ton` domain as the entry point

- `.ton` is a TEP-81 NFT; its records include `storage` → `BagID`.
- Convention: the `.ton` owner publishes the scene bag and sets the `storage`
  record to its `BagID`. The bag holds `manifest.json`; the manifest contains
  the `SpaceVault` and `SpaceNFT` addresses.
- Entry: `t.me/<bot>/app?startapp=<domain>.ton` → the app resolves the domain →
  reads the `storage` bag → reads the manifest → checks access in `SpaceVault` →
  renders the scene. Standard `storage` + `text` records are enough.
- Every `.ton` gets an **auto-bubble** (a deterministic pixel island generated
  from the domain's data) if it has no custom scene.
- Nested bubbles are separate SpaceNFT + SpaceVault + bag, with a parent link.

## 4. Economy (working numbers)

- **Voice:** `1 Æ / min per participant`, prepaid from the voice balance. Cost
  of streaming is ~0.0013–0.002 Æ/s per participant (snapshot 17.12.2026:
  `Æ ≈ 0.00142 GRAM`).
- **Voice meter (20.12.2026):** prepaid balance per wallet in
  `MetaspaceMeter`; minimum charge 10 Æ, withdrawal commission 5%. The voice
  relay debits `1 Æ/min` only while a speaking WebSocket is alive; the
  microphone toggle is free. The legacy `MetaspaceLedger` lease is retained only
  for history. Chat is free and lives on the room relay, not on-chain; entry
  requires 1000 Æ on the connected wallet.
- **Create a space:** `300 Æ` = **10 Æ burned** + **290 Æ held** for the
  creator's wallet while they own the domain. On losing the domain or closing
  the room the 290 Æ return to the creator (via a keeper). Voice is a separate
  `Æ` balance. A `.ton` domain in the wallet and `300 Æ` are mandatory.
  **Implemented:** the client sends a TEP-74 transfer of 300 Æ to
  `SpaceFactory` with an inline `CreateSpace{domain}` payload. The factory
  burns 10 Æ from its own Æ wallet, keeps 290 Æ, and deploys `SpaceVault`
  (creator, domainHash, domain, factory). Closing the vault (`CloseVault`
  to the vault, or top-down `ForceRefund(creator, domainHash)` by the factory
  owner) marks the record inactive and sends 290 Æ back to `creator`.
- Infrastructure: Webdock ≈ €21–31/month; break-even around 100–150
  participant-hours/month.

## 5. Client constraints

- Lightweight HTML/CSS/SVG/Canvas modules, gyroscope, sprites, light GLB.
- Avoid a heavy web SDK: the Metaspace Web SDK runtime is ~30 MB
  (7.9 MB gzip) while the scene itself is ~25 KB HTML — the runtime is the
  main weight in Telegram WebView.
- Interface: **English by default**, EN/RU switch (localStorage
  `metaspace.lang`); strings in one dictionary.

## 6. Prototype scope (what this repo is)

Implemented in `app/index.html` (19.12.2026 redesign):

- **the room is the screen**: a full-screen canvas starfield; after the 1000 Æ
  wallet gate opens, the app shows `metaspace.ton` (or `?room=` / a `.ton`
  host). No hero copy, lobby cards, gallery or fuel panel. A compact top bar
  and an icon dock are the only chrome.
- **people are stars**: listeners are white glowing stars, speakers are golden
  stars; self is at the centre with a ring. Presence comes from the signaling
  roster (listeners and speakers, up to 32 / 8).
- **entry gate**: a connected wallet must hold at least 1000 Æ; the client
  checks it before the room opens and the relay repeats the balance check for
  every WebSocket connection. The gate is a product check on the supplied
  account, not cryptographic ownership proof yet.
- **voice meter**: `MetaspaceMeter` in mainnet
  `UQCIlfS7cmxfXJkT81KSk2J_wSp3v2Ira7s4Ii8-1d6gtL-U`; Charge in / Charge out
  (5% fee), owner-only operator `Debit` and Donate any amount. The client reads
  `balanceOf` through `tonapi.io` and the relay's `/voice/meter` pending state.
  Legacy `MetaspaceLedger`:
  `UQDST8kD3S_fPw9aJDA9VDlnhd581-U2Q8Lpz3BAPl14akSA`.
- **voice**: after the wallet gate, a visitor connects to `/voice` as a listener
  and can hear the room without a microphone. A listener initiates receive-only
  WebRTC connections to every speaker; a speaker offers audio to all present
  (including listeners), and a speaker answers listener offers with its own
  tracks. A microphone tap starts the microphone without opening the wallet; the
  relay meters `1 Æ/min` while the speaking socket is alive. Another tap stops
  the microphone; the relay settles the used seconds. Closing the tab/page or
  losing the socket stops billing; hiding a tab does not (the relay still has a
  live speaking socket), so the user can switch tabs. The client auto-resumes
  the microphone when the page returns after a dropped socket, as long as the
  user never turned it off. Mesh max 8 speakers / 32 listeners with coturn
  TURN. iOS/WebView autoplay can block remote audio; the dock shows a speaker
  icon and any tap starts playback, after unlocking the AudioContext on the
  first gesture.
- **chat (free)**: messages go over the room WebSocket to the relay and are
  stored in its SQLite database (last 500 per room, 200 returned); they are
  visible to everyone in the room. The legacy `Chat{room,text}` ledger op is
  still compiled but the app no longer uses it.
- **TON Connect**: vendored UI and `@ton/core`; primary manifest on the site,
  raw-GitHub fallback for TON Site or mirror origins.
- **TON Storage fallback**: scene includes vendor + manifests and works without
  `space.json`; `tonsite://metaspace.ton` can open it when the HTTP site is
  down. Chat/credit/donate still work; voice needs the relay.
- **create space** is unchanged: owned `.ton` domains via DNS, 300 Æ transfer to
  `SpaceFactory`, 10 Æ burned, 290 Æ held, vault deployed.
- EN/RU toggle; all strings in one `STR` dictionary.

Not implemented: SFU, media-level verification that the microphone tracks
actually carry audio, real NFT metadata, the `.ton` `Site`/`Storage` records
(owner wallet), close/refund UI for SpaceVault (contract path tested), and an
on-chain domain-ownership check (client checks TON DNS via `tonapi.io`).

## 7. Roadmap

1. ~~TON Connect + real `Æ` balance.~~ Done.
2. ~~`SpaceVault` contract + sandbox tests + mainnet deploy.~~ Done.
3. Scene in TON Storage — **done**; `.ton` `Site`/`Storage` records — owner
   step.
4. WebRTC voice transport — **done** (mesh + TURN); SFU — next.
5. ~~Room ledger: charge in/out, speaking lease, donate.~~ Done (19.12.2026);
   chat moved to a free room relay on 20.12.2026.
6. Second TON Storage seed/relay, invites, nested quest bubbles, AR anchors.

## 8. Contracts (implemented, 19.12.2026)

Source: [contracts/contracts/space.tact](../contracts/contracts/space.tact).
Toolchain: Tact 1.6.13, `@ton/sandbox` tests.

**SpaceFactory** (mainnet `UQAG04zwe56d1tkc3anXQC1zRHvskU3hxF_J9JYAuhZoigU2`,
owner = ops wallet; legacy v1 `UQDGu5URJLEciEL3XypnKj4pYijEwxLNSyqlwwXtjs4pNwBR`):

- `SetJettonWallet` (owner only) binds the factory's own Æ wallet.
- `Excess` accepts the unused gas the Æ master returns after the 10 Æ burn.
  v1 had no fallback and that internal message failed with exit 130, which made
  wallets show the whole creation as failed even though the vault was deployed.
- On `JettonTransferNotification` from its Æ wallet with exactly
  `3 000 000 000` units (300 Æ, 7 decimals) and inline `CreateSpace{domain}`:
  burns `100 000 000` units (10 Æ) via its Æ wallet, deploys `SpaceVault`, stores a
  `VaultRecord` keyed by `sha256(storeAddress(creator) · domainHash)`.
- Any wrong amount or unknown payload is refunded to the sender (if the
  incoming TON covers the refund gas). Duplicate `(creator, domain)` is
  refunded.
- `VaultRefund` (from the vault) and `ForceRefund` (owner only, keeper path)
  mark the record inactive and transfer 290 Æ to the creator.
- Getters: `vault(creator, domainHash)` → `VaultRecord`, `ownerAddress`,
  `jettonWalletAddress`.

**SpaceVault** (`init(creator, domainHash, domain, factory)`):

- `active` flag, `CloseVault` allowed for `creator` or `factory`; marks
  inactive and sends `VaultRefund` to the factory.
- `info()` getter.
- Vault address = address of `initOf SpaceVault(...)`, so the client computes
  it and the factory computes the same address.

**What the contract does *not* verify:** domain ownership. TVM getters of
another contract are not callable from code (TON has no synchronous
cross-contract calls), and TON DNS resolves off-chain via `dnsresolve`. For
now the client checks `tonapi.io/v2/dns/{domain}` → current owner equals the
connected wallet before sending; the factory keys records by
`(creator, domainHash)`, so a squatter's vault for someone else's domain is
never the canonical one (resolution will ask for the domain's current owner).
An on-chain attestation by a keeper is the next hardening step.

**Verified:** sandbox tests cover wrong amount refund, duplicate refund,
create (300 Æ → 290 held + 10 burned), stranger cannot close, creator close
with 290 Æ refund, owner `ForceRefund`, non-owner rejected. On mainnet, the
ops wallet's QA cycle for `qa-ops.ton` created a vault, burned 10 Æ, and
refunded 290 Æ (net −10 Æ).

**Deploy / test:**

```bash
cd contracts
npm install
npm run build          # tact compile → build/
npm test               # sandbox tests
npx tsx scripts/deploy.ts   # deploys SpaceFactory (uses ~/.config/metaspace/ops.seed)
```

Deploy artifacts: `contracts/deployments/mainnet.json`.


## 9. Voice meter (added 20.12.2026)

Source: [contracts/contracts/meter.tact](../contracts/contracts/meter.tact).
Mainnet: `UQCIlfS7cmxfXJkT81KSk2J_wSp3v2Ira7s4Ii8-1d6gtL-U`; Æ wallet
`UQAkdUd9sUB_xYKUi38qqLZPhPpml0RvWcD44TN-JlcOrOfE`.

- Credits are keyed by `hash(sha256(room) · wallet)`; `balanceOf(key)` and
  `nonceOf(key)` are hash-parameter getters.
- `Charge` is a TEP-74 transfer notification with an inline payload; minimum
  10 Æ. `Withdraw` sends 95% to the user and 5% to the owner and removes the
  balance.
- `Debit{room,user,amount,nonce}` is accepted only from the owner/operator (the
  ops wallet used by the voice relay). It subtracts `amount`, increments
  revenue and stores the nonce; a repeated nonce is a no-op. `GrantCredit` is
  the owner-only migration hook. The contract has no timers and does not inspect
  media; the relay is trusted to meter.
- The relay accrues usage per speaking WebSocket in its SQLite meter table
  (`pending_units`, `nonce`, `inflight_nonce`, `inflight_amount`). It settles
  pending usage with a `Debit` when a microphone session ends and retries every
  30 seconds; the in-flight tuple is persisted before sending so a crash/retry
  can be reconciled through `nonceOf` without double-debiting.
- Billing lifetime is the live voice WebSocket: a hidden tab continues the
  session and the meter, while closing the tab/window, losing the socket, the
  120-second client-ping timeout or a zero balance closes it and settles.
  Pressing the microphone does not sign a wallet transaction; only top-ups and
  withdrawals do.
- Legacy `MetaspaceLedger`
  (`contracts/contracts/ledger.tact`,
  `UQDST8kD3S_fPw9aJDA9VDlnhd581-U2Q8Lpz3BAPl14akSA`) is no longer called by
  the app: its `Chat` op, `Speak` lease and `StopSpeaking` refund remain for
  historical data. Its remaining revenue was swept and 573 Æ were migrated to
  the meter on 20.12.2026.
