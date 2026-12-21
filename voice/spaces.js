"use strict";
/*
 * Space directory.
 *
 * SpaceFactory v1/v2 do not expose an enumeration getter and do not emit
 * events.  The only reliable way to list user-created spaces is to read the
 * factory's JettonTransferNotification transactions, decode the CreateSpace
 * forward payload and deduplicate by domain.  The result is cached in memory
 * and merged with live room counts by the HTTP layer.
 */

const { Cell } = require("@ton/core");

const ROOT_DOMAIN = "metaspace.ton";
const FACTORY_V2 = "UQAG04zwe56d1tkc3anXQC1zRHvskU3hxF_J9JYAuhZoigU2";
const FACTORY_V1 = "UQDGu5URJLEciEL3XypnKj4pYijEwxLNSyqlwwXtjs4pNwBR";
const CREATE_OP = 0x53504352;
const CREATE_AMOUNT = 3000000000n;
const JETTON_NOTIFICATION_OP = "0x7362d09c";
const PAGE_LIMIT = 100;
const MAX_PAGES = 10;
const CACHE_TTL_MS = 60000;

function normalizeDomain(value) {
  const domain = String(value || "").trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9.-]{0,79}\.ton$/.test(domain)) return "";
  return domain;
}

function parseBoc(value) {
  const text = String(value || "");
  if (!text) return null;
  const bytes = /^[0-9a-f]+$/i.test(text) ? Buffer.from(text, "hex") : Buffer.from(text, "base64");
  const cells = Cell.fromBoc(bytes);
  return cells && cells[0] ? cells[0] : null;
}

async function fetchJson(url, timeoutMs) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs || 20000);
  try {
    const response = await fetch(url, {
      headers: { accept: "application/json" },
      signal: ac.signal
    });
    if (!response.ok) throw new Error("HTTP " + response.status);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

function extractCreateSpace(tx, factory, version) {
  const msg = tx && tx.in_msg;
  if (!msg || String(msg.op_code || "").toLowerCase() !== JETTON_NOTIFICATION_OP) return null;
  const body = msg.decoded_body;
  if (!body) return null;
  if (String(body.amount || "") !== CREATE_AMOUNT.toString()) return null;
  const fp = body.forward_payload;
  if (!fp || fp.is_right) return null;
  const boc = fp.value && fp.value.value;
  if (!boc) return null;
  let cell;
  try { cell = parseBoc(boc); } catch (_) { return null; }
  if (!cell) return null;
  let domain = "";
  try {
    const slice = cell.beginParse();
    if (slice.remainingBits < 32) return null;
    if (slice.loadUint(32) !== CREATE_OP) return null;
    domain = normalizeDomain(slice.loadStringTail());
  } catch (_) {
    return null;
  }
  if (!domain || domain === ROOT_DOMAIN) return null;
  const creator = String(body.sender || (msg.source && msg.source.address) || "");
  return {
    domain,
    creator,
    factory,
    version,
    createdAt: tx.utime ? new Date(tx.utime * 1000).toISOString() : null
  };
}

function rootSpace() {
  return {
    domain: ROOT_DOMAIN,
    root: true,
    creator: "",
    factory: "",
    version: "root",
    createdAt: null
  };
}

class SpacesIndex {
  constructor(opts) {
    const o = opts || {};
    this.tonapi = String(o.tonapi || "https://tonapi.io/v2").replace(/\/+$/, "");
    this.log = o.log || (() => {});
    this.ttl = Number(o.ttl || CACHE_TTL_MS);
    this.factories = Array.isArray(o.factories) && o.factories.length ? o.factories : [
      { address: FACTORY_V2, version: "v2" },
      { address: FACTORY_V1, version: "v1" }
    ];
    this.cache = { at: 0, spaces: [], indexed: false };
    this.inflight = null;
  }

  async list(options) {
    const fresh = !!(options && options.fresh);
    if (!fresh && this.cache.at && Date.now() - this.cache.at < this.ttl) {
      return { spaces: this.cache.spaces.slice(), indexed: this.cache.indexed };
    }
    if (this.inflight) return this.inflight;
    this.inflight = this.refresh().then((spaces) => {
      this.cache = { at: Date.now(), spaces, indexed: true };
      return { spaces: spaces.slice(), indexed: true };
    }).catch((err) => {
      this.log("spaces-index-error", String((err && err.message) || err));
      if (this.cache.spaces.length) {
        return { spaces: this.cache.spaces.slice(), indexed: this.cache.indexed };
      }
      return { spaces: [rootSpace()], indexed: false };
    }).finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  async refresh() {
    const results = await Promise.allSettled(
      this.factories.map((factory) => this.fetchFactory(factory.address, factory.version))
    );
    const byDomain = new Map();
    let any = false;
    for (const result of results) {
      if (result.status !== "fulfilled") {
        this.log("spaces-factory-error", String((result.reason && result.reason.message) || result.reason));
        continue;
      }
      any = true;
      for (const space of result.value) {
        const previous = byDomain.get(space.domain);
        if (!previous || String(space.createdAt || "") > String(previous.createdAt || "")) {
          byDomain.set(space.domain, space);
        }
      }
    }
    if (!any) throw new Error("all factory requests failed");
    const spaces = Array.from(byDomain.values()).sort((a, b) => {
      const at = String(a.createdAt || "");
      const bt = String(b.createdAt || "");
      if (at !== bt) return bt.localeCompare(at);
      return a.domain.localeCompare(b.domain);
    });
    return [rootSpace()].concat(spaces);
  }

  async fetchFactory(factory, version) {
    const out = [];
    let beforeLt = null;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const url = new URL(this.tonapi + "/blockchain/accounts/" + encodeURIComponent(factory) + "/transactions");
      url.searchParams.set("limit", String(PAGE_LIMIT));
      if (beforeLt) url.searchParams.set("before_lt", String(beforeLt));
      const data = await fetchJson(url.toString());
      const txs = Array.isArray(data.transactions) ? data.transactions : [];
      for (const tx of txs) {
        const space = extractCreateSpace(tx, factory, version);
        if (space) out.push(space);
      }
      if (txs.length < PAGE_LIMIT) break;
      const lastLt = txs[txs.length - 1] && txs[txs.length - 1].lt;
      if (!lastLt || String(lastLt) === String(beforeLt)) break;
      beforeLt = lastLt;
    }
    return out;
  }
}

module.exports = { SpacesIndex, ROOT_DOMAIN, FACTORY_V1, FACTORY_V2 };
