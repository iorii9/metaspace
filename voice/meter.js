"use strict";
/*
 * Voice meter.
 *
 * The prepaid Æ balance lives in the MetaspaceMeter contract. The voice
 * relay is the operator: while a speaking WebSocket is alive it accrues
 * 1 Æ/min, persists the unsettled amount, and settles it on-chain with a
 * Debit message once the microphone session ends.
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { Address, beginCell, internal, toNano } = require("@ton/core");
const { mnemonicToPrivateKey } = require("@ton/crypto");
const { TonClient, WalletContractV4 } = require("@ton/ton");

const AE = 10n ** 7n;
const MS_PER_MIN = 60000n;
const BALANCE_TTL_MS = 5000;
const TICK_MS = 2000;
const IDLE_STOP_MS = 120000;
const SETTLE_LOOP_MS = 30000;
const DEBIT_OP = 0x53504542; // Debit { room, user, amount, nonce }

function unitsForMs(ms) {
  if (!(ms > 0)) return 0n;
  return (BigInt(Math.floor(ms)) * AE) / MS_PER_MIN;
}
function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

function loadSeed(pathToSeed) {
  const mnemonic = fs.readFileSync(pathToSeed, "utf8").trim().split(/\s+/);
  if (mnemonic.length !== 24) throw new Error("ops seed must contain 24 words");
  return mnemonic;
}

function isRateLimit(err) {
  const msg = String((err && err.message) || err) + " " + String((err && err.response && err.response.status) || "");
  return /429|rate.?limit/i.test(msg);
}

class VoiceMeter {
  constructor(opts) {
    const o = opts || {};
    this.meterAddress = Address.parse(o.meter || "");
    this.meterRaw = this.meterAddress.toRawString();
    this.dbPath = o.dbPath || "/home/iurii/.local/share/metaspace-meter.db";
    this.seedPath = o.seedPath || "/home/iurii/.config/metaspace/ops.seed";
    this.endpoint = o.endpoint || "https://toncenter.com/api/v2/jsonRPC";
    this.apiKey = o.apiKey || "";
    this.tonapi = String(o.tonapi || "https://tonapi.io/v2").replace(/\/+$/, "");
    this.client = new TonClient({ endpoint: this.endpoint, apiKey: this.apiKey || undefined });
    this.log = o.log || (() => {});
    this.db = null;
    this.wallet = null;
    this.secretKey = null;
    this.sessions = new Map(); // id -> session
    this.balanceCache = new Map(); // room|account -> { at, units }
    this.balanceInflight = new Map();
    this.settling = new Map();
    this.sendQueue = Promise.resolve();
    this.timer = null;
    this.tickBusy = false;
    this.closed = false;
  }

  async init() {
    fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    const { DatabaseSync } = require("node:sqlite");
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec(`CREATE TABLE IF NOT EXISTS meter (
      room TEXT NOT NULL,
      account TEXT NOT NULL,
      pending_units TEXT NOT NULL DEFAULT '0',
      nonce TEXT NOT NULL DEFAULT '0',
      inflight_nonce TEXT NOT NULL DEFAULT '0',
      inflight_amount TEXT NOT NULL DEFAULT '0',
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (room, account)
    )`);
    const columns = this.db.prepare("PRAGMA table_info(meter)").all().map((c) => c.name);
    if (!columns.includes("inflight_nonce")) this.db.exec("ALTER TABLE meter ADD COLUMN inflight_nonce TEXT NOT NULL DEFAULT '0'");
    if (!columns.includes("inflight_amount")) this.db.exec("ALTER TABLE meter ADD COLUMN inflight_amount TEXT NOT NULL DEFAULT '0'");
    try { fs.chmodSync(this.dbPath, 0o600); } catch (_) {}
    const mnemonic = loadSeed(this.seedPath);
    const key = await mnemonicToPrivateKey(mnemonic);
    this.wallet = WalletContractV4.create({ workchain: 0, publicKey: key.publicKey });
    this.secretKey = key.secretKey;
    this.log("meter-init", "meter=" + this.meterAddress.toString({ bounceable: false }), "ops=" + this.wallet.address.toString({ bounceable: false }), "db=" + this.dbPath);
    this.timer = setInterval(() => { this.tick().catch((e) => this.log("meter-tick-error", String((e && e.message) || e))); }, TICK_MS);
    if (this.timer.unref) this.timer.unref();
    const settleTimer = setInterval(() => { this.settleAll().catch((e) => this.log("meter-settleall-error", String((e && e.message) || e))); }, SETTLE_LOOP_MS);
    if (settleTimer.unref) settleTimer.unref();
    // Settle anything left behind by a crash / restart.
    this.settleAll().catch((e) => this.log("meter-settle-boot-error", String((e && e.message) || e)));
  }

  close() {
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    try { if (this.db) this.db.close(); } catch (_) {}
  }

  key(room, account) {
    const hash = crypto.createHash("sha256").update(room).digest();
    const hashInt = BigInt("0x" + hash.toString("hex"));
    const address = Address.parse(account);
    return BigInt("0x" + beginCell().storeUint(hashInt, 256).storeAddress(address).endCell().hash().toString("hex"));
  }

  row(room, account) {
    const r = this.db.prepare("SELECT pending_units, nonce, inflight_nonce, inflight_amount FROM meter WHERE room = ? AND account = ?").get(room, account);
    return r ? {
      units: BigInt(r.pending_units),
      nonce: BigInt(r.nonce),
      inflightNonce: BigInt(r.inflight_nonce || "0"),
      inflightAmount: BigInt(r.inflight_amount || "0")
    } : { units: 0n, nonce: 0n, inflightNonce: 0n, inflightAmount: 0n };
  }

  writeRow(room, account, units, nonce, inflightNonce = 0n, inflightAmount = 0n) {
    this.db.prepare(`INSERT INTO meter (room, account, pending_units, nonce, inflight_nonce, inflight_amount, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(room, account) DO UPDATE SET
        pending_units = excluded.pending_units,
        nonce = excluded.nonce,
        inflight_nonce = excluded.inflight_nonce,
        inflight_amount = excluded.inflight_amount,
        updated_at = excluded.updated_at`).run(room, account, units.toString(), nonce.toString(), inflightNonce.toString(), inflightAmount.toString(), Date.now());
  }

  addPending(room, account, units) {
    if (units <= 0n) return;
    const r = this.row(room, account);
    this.writeRow(room, account, r.units + units, r.nonce, r.inflightNonce, r.inflightAmount);
  }

  liveUnits(room, account, now = Date.now()) {
    let total = 0n;
    for (const session of this.sessions.values()) {
      if (session.room === room && session.account === account) {
        total += unitsForMs(now - session.lastAccountedAt);
      }
    }
    return total;
  }

  async retry(fn, tries = 6) {
    let lastErr = null;
    for (let i = 0; i < tries; i++) {
      try { return await fn(); } catch (err) {
        lastErr = err;
        if (!isRateLimit(err) && i >= 1) throw err;
        if (i < tries - 1) await sleep(800 * (i + 1));
      }
    }
    throw lastErr || new Error("meter operation failed");
  }

  async tonapiGetter(accountRaw, method, key) {
    const q = key != null ? "?args=" + encodeURIComponent("0x" + key.toString(16)) : "";
    const url = this.tonapi + "/blockchain/accounts/" + accountRaw + "/methods/" + method + q;
    return await this.retry(async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);
      try {
        const res = await fetch(url, { headers: { accept: "application/json" }, signal: controller.signal });
        if (res.status === 429 || res.status >= 500) throw new Error("tonapi HTTP " + res.status);
        if (!res.ok) throw new Error("tonapi HTTP " + res.status);
        const j = await res.json();
        if (!j || !j.success || !j.stack || !j.stack[0]) throw new Error("tonapi getter failed: " + method);
        return BigInt(j.stack[0].num || "0x0");
      } finally { clearTimeout(timer); }
    });
  }

  async chainBalance(room, account, fresh = false) {
    const cacheKey = room + "|" + account;
    const cached = this.balanceCache.get(cacheKey);
    if (!fresh && cached && Date.now() - cached.at < BALANCE_TTL_MS) return cached.units;
    if (this.balanceInflight.has(cacheKey)) return this.balanceInflight.get(cacheKey);
    const pending = (async () => {
      const key = this.key(room, account);
      const result = await this.tonapiGetter(this.meterRaw, "balanceOf", key);
      this.balanceCache.set(cacheKey, { at: Date.now(), units: result });
      return result;
    })().finally(() => this.balanceInflight.delete(cacheKey));
    this.balanceInflight.set(cacheKey, pending);
    return pending;
  }

  async contractNonce(room, account) {
    const key = this.key(room, account);
    return await this.tonapiGetter(this.meterRaw, "nonceOf", key);
  }

  async walletSeqno() {
    return await this.tonapiGetter(this.wallet.address.toRawString(), "seqno", null);
  }

  async state(room, account, fresh = false) {
    const [balance] = await Promise.all([this.chainBalance(room, account, fresh)]);
    const r = this.row(room, account);
    const live = this.liveUnits(room, account);
    const pending = r.units + live;
    return { balance, pending, live, available: balance - pending, active: this.activeCount(room, account) };
  }

  activeCount(room, account) {
    let n = 0;
    for (const s of this.sessions.values()) if (s.room === room && s.account === account) n++;
    return n;
  }

  async canSpeak(room, account) {
    const st = await this.state(room, account, true);
    return st.available > 0n;
  }

  async attach(id, room, account, onStop) {
    if (this.sessions.has(id)) return true;
    const st = await this.state(room, account, true);
    if (st.available <= 0n) return false;
    this.sessions.set(id, {
      id, room, account, onStop,
      lastAccountedAt: Date.now(),
      lastSeenAt: Date.now(),
      stopping: false
    });
    this.log("meter-start", room, account, "available=" + st.available.toString());
    return true;
  }

  touch(id) {
    const s = this.sessions.get(id);
    if (s) s.lastSeenAt = Date.now();
  }

  accrue(session, now = Date.now()) {
    if (!session) return;
    const elapsed = now - session.lastAccountedAt;
    if (elapsed <= 0) return;
    const units = unitsForMs(elapsed);
    session.lastAccountedAt = now;
    this.addPending(session.room, session.account, units);
  }

  stopSession(session, reason) {
    if (!session || session.stopping) return;
    session.stopping = true;
    const now = Date.now();
    this.accrue(session, now);
    this.sessions.delete(session.id);
    this.log("meter-stop", session.room, session.account, "reason=" + reason, "pending=" + this.row(session.room, session.account).units.toString());
    if (reason !== "disconnect") {
      try { session.onStop(reason); } catch (err) { this.log("meter-stop-callback-error", String((err && err.message) || err)); }
    }
    this.settle(session.room, session.account).catch((e) => this.log("meter-settle-error", String((e && e.message) || e)));
  }

  async end(id, reason = "disconnect") {
    const session = this.sessions.get(id);
    if (!session) return;
    this.stopSession(session, reason);
  }

  async tick() {
    if (this.tickBusy) return;
    this.tickBusy = true;
    try {
      const now = Date.now();
      const ids = Array.from(this.sessions.keys());
      for (const id of ids) {
        const session = this.sessions.get(id);
        if (!session || session.stopping) continue;
        this.accrue(session, now);
        if (now - session.lastSeenAt > IDLE_STOP_MS) {
          this.stopSession(session, "idle");
          continue;
        }
        let st;
        try { st = await this.state(session.room, session.account, false); }
        catch (err) {
          this.log("meter-balance-error", session.room, session.account, String((err && err.message) || err));
          continue;
        }
        if (st.available <= 0n) this.stopSession(session, "no_balance");
      }
    } finally {
      this.tickBusy = false;
    }
  }

  async settleAll() {
    if (!this.db || this.closed) return;
    const rows = this.db.prepare("SELECT room, account, pending_units FROM meter WHERE pending_units != '0'").all();
    for (const r of rows) {
      if (BigInt(r.pending_units) <= 0n) continue;
      await this.settle(r.room, r.account).catch((e) => this.log("meter-settleall-item-error", r.room, String((e && e.message) || e)));
    }
  }

  settle(room, account) {
    const k = room + "|" + account;
    if (this.settling.has(k)) return this.settling.get(k);
    const p = this.settleNow(room, account).finally(() => this.settling.delete(k));
    this.settling.set(k, p);
    return p;
  }

  async reconcileInflight(room, account) {
    const row = this.row(room, account);
    if (row.inflightNonce <= 0n) return row;
    let contractNonce;
    try { contractNonce = await this.contractNonce(room, account); }
    catch (err) {
      this.log("meter-reconcile-nonce-error", room, account, String((err && err.message) || err));
      return row;
    }
    if (contractNonce >= row.inflightNonce) {
      const left = row.units > row.inflightAmount ? row.units - row.inflightAmount : 0n;
      const nonce = contractNonce > row.nonce ? contractNonce : row.nonce;
      this.writeRow(room, account, left, nonce, 0n, 0n);
      this.balanceCache.delete(room + "|" + account);
      this.log("meter-reconciled", room, account, "amount=" + row.inflightAmount.toString(), "left=" + left.toString(), "nonce=" + row.inflightNonce.toString());
      return this.row(room, account);
    }
    return row;
  }

  async settleNow(room, account) {
    for (let pass = 0; pass < 3; pass++) {
      let row = await this.reconcileInflight(room, account);
      // Retry an unconfirmed in-flight debit with the same nonce first; a
      // retry after a crash cannot double debit because the contract ignores
      // a nonce it has already processed.
      if (row.inflightNonce > 0n && row.inflightAmount > 0n) {
        const body = this.debitBody(room, account, row.inflightAmount, row.inflightNonce);
        try {
          await this.sendBody(body);
          const ok = await this.waitNonce(room, account, row.inflightNonce, 30000);
          if (ok) {
            row = await this.reconcileInflight(room, account);
            if (row.units <= 0n) return;
            continue;
          }
        } catch (err) {
          this.log("meter-inflight-send-error", room, account, String((err && err.message) || err));
          return;
        }
        return;
      }
      if (row.units <= 0n) return;
      let amount = row.units;
      let balance;
      try { balance = await this.chainBalance(room, account, true); }
      catch (err) {
        this.log("meter-settle-balance-error", room, account, String((err && err.message) || err));
        return;
      }
      if (balance <= 0n) {
        this.log("meter-debt-unbacked", room, account, "pending=" + amount.toString());
        this.writeRow(room, account, 0n, row.nonce, 0n, 0n);
        return;
      }
      if (amount > balance) amount = balance;
      let contractNonce = 0n;
      try { contractNonce = await this.contractNonce(room, account); }
      catch (err) {
        this.log("meter-settle-nonce-error", room, account, String((err && err.message) || err));
        return;
      }
      const nonce = (contractNonce > row.nonce ? contractNonce : row.nonce) + 1n;
      // Persist the in-flight debit BEFORE sending. If the process dies after
      // the transaction reaches the chain, the next boot reconciles it via
      // contractNonceOf instead of debiting the user twice.
      this.writeRow(room, account, row.units, row.nonce, nonce, amount);
      const body = this.debitBody(room, account, amount, nonce);
      try {
        await this.sendBody(body);
      } catch (err) {
        this.log("meter-settle-send-error", room, account, "amount=" + amount.toString(), String((err && err.message) || err));
        return;
      }
      const ok = await this.waitNonce(room, account, nonce, 30000);
      if (!ok) {
        this.log("meter-settle-nonce-timeout", room, account, "nonce=" + nonce.toString(), "amount=" + amount.toString());
        return;
      }
      row = await this.reconcileInflight(room, account);
      this.log("meter-debit", room, account, "amount=" + amount.toString(), "left=" + row.units.toString(), "nonce=" + nonce.toString());
      if (row.units <= 0n) return;
    }
  }

  debitBody(room, account, amount, nonce) {
    return beginCell()
      .storeUint(DEBIT_OP, 32)
      .storeStringRefTail(room)
      .storeAddress(Address.parse(account))
      .storeCoins(amount)
      .storeUint(nonce, 64)
      .endCell();
  }

  sendBody(body) {
    const run = async () => {
      const opened = this.client.open(this.wallet);
      const seqno = Number(await this.walletSeqno());
      await this.retry(() => opened.sendTransfer({
        seqno,
        secretKey: this.secretKey,
        messages: [internal({ to: this.meterAddress, value: toNano("0.05"), bounce: true, body })]
      }));
      const deadline = Date.now() + 60000;
      while (Date.now() < deadline) {
        const now = Number(await this.walletSeqno());
        if (now > seqno) return;
        await sleep(1500);
      }
      throw new Error("wallet seqno timeout");
    };
    const next = this.sendQueue.then(run, run);
    this.sendQueue = next.catch(() => {});
    return next;
  }

  async waitNonce(room, account, nonce, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const now = await this.contractNonce(room, account);
        if (now >= nonce) return true;
      } catch (_) {}
      await sleep(1500);
    }
    return false;
  }
}

module.exports = { VoiceMeter, unitsForMs, AE };
