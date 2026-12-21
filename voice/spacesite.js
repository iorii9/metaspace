"use strict";
/*
 * Per-space TON Storage scene and TON Site DNS state.
 *
 * Every Space is bound to a user-owned .ton domain. To give it its own TON
 * Storage presence we mint a small bag whose only file is index.html: the same
 * Metaspace app, but with a <base> pointing at the HTTPS app (the magic TON
 * gateway serialises subresource requests, so assets stay on HTTPS) and a
 * metaspace-room meta tag so a room opens correctly even when the page is
 * served from TON Storage under a non-.ton host.
 *
 * The bag id is content addressed, so a new app build produces a new hidden
 * scene directory and never invalidates an older bag that a DNS record may
 * still point at.
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { beginCell, Cell, Dictionary } = require("@ton/core");

const ROOT_DOMAIN = "metaspace.ton";
const DOMAIN_RE = /^[a-z0-9][a-z0-9.-]{0,79}\.ton$/;
const DNS_KEY_SITE = "fbae041b02c41ed0fd8a4efb039bc780dd6af4a1f0c420f42561ae705dda43fe";
const DNS_KEY_STORAGE = "49a25f9feefaffecad0fcd30c50dc9331cff8b55ece53def6285c09e17e6f5d7";
const ZERO_BYTE_CELL = beginCell().storeUint(0, 8).endCell();
const SITE_RECORD_TAG = 0xad01;
const STORAGE_RECORD_TAG = 0x7473;
const ITEM_CACHE_MS = 10 * 60 * 1000;
const STATUS_TTL_MS = 60 * 1000;
const TONCENTER_SPACING_MS = 1100;

function normalizeDomain(raw) {
  const value = String(raw || "").trim().toLowerCase();
  if (!DOMAIN_RE.test(value) || value.includes("..")) return "";
  return value;
}

function decodeSiteRecord(cell) {
  try {
    const slice = cell.beginParse();
    if (slice.remainingBits < 16 + 256 + 8) return "";
    if (slice.loadUint(16) !== SITE_RECORD_TAG) return "";
    const adnl = slice.loadUintBig(256).toString(16).padStart(64, "0");
    const flags = slice.loadUint(8);
    if (flags > 1) return "";
    return adnl;
  } catch (_) { return ""; }
}

function decodeStorageRecord(cell) {
  try {
    const slice = cell.beginParse();
    if (slice.remainingBits < 16 + 256) return "";
    if (slice.loadUint(16) !== STORAGE_RECORD_TAG) return "";
    return slice.loadUintBig(256).toString(16).padStart(64, "0");
  } catch (_) { return ""; }
}

class SpaceSites {
  constructor(opts) {
    const o = opts || {};
    this.appDir = o.appDir;
    this.storageDir = o.storageDir;
    this.mappingPath = o.mappingPath;
    this.publicBase = String(o.publicBase || "").replace(/\/+$/, "");
    this.createBag = o.createBag;
    this.log = o.log || (() => {});
    this.siteAdnl = String(o.siteAdnl || "").trim().toLowerCase();
    this.tonapi = String(o.tonapi || "https://tonapi.io/v2").replace(/\/+$/, "");
    this.toncenter = String(o.toncenter || "https://toncenter.com/api/v2/runGetMethod");
    this.toncenterKey = String(o.toncenterKey || "");
    this.ttl = Number(o.ttl || STATUS_TTL_MS);
    this.statusCache = new Map();
    this.itemCache = new Map();
    this.inflight = new Map();
    this.toncenterQueue = Promise.resolve();
    this.lastToncenterAt = 0;
  }

  readMapping() {
    try {
      const data = JSON.parse(fs.readFileSync(this.mappingPath, "utf8"));
      if (data && data.spaces && typeof data.spaces === "object") return data.spaces;
    } catch (_) {}
    return {};
  }

  writeMapping(spaces) {
    fs.mkdirSync(path.dirname(this.mappingPath), { recursive: true });
    const tmp = this.mappingPath + ".tmp-" + process.pid;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, spaces }, null, 2) + "\n", { mode: 0o600 });
    fs.renameSync(tmp, this.mappingPath);
  }

  mappingFor(domain) {
    return this.readMapping()[domain] || null;
  }

  renderScene(domain) {
    const source = fs.readFileSync(path.join(this.appDir, "index.html"), "utf8");
    const anchor = '<meta charset="utf-8">';
    if (!source.includes(anchor)) throw new Error("index.html: meta charset not found");
    let html = source;
    const base = this.publicBase;
    if (!html.includes('<base href="' + base + '/">')) {
      html = html.replace(anchor, anchor + "\n" + '<base href="' + base + '/">', 1);
    }
    html = html.replace(anchor, anchor + "\n" + '<meta name="metaspace-room" content="' + domain + '">', 1);
    // The catalog and space.json live on the HTTPS origin; skip the optional
    // cross-origin fetch in the TON Storage copy, exactly like the TON Site shell.
    html = html.replace(
      "  loadSpaceCatalog();\n",
      "  // TON Storage scene: the catalog lives on the HTTPS origin.\n",
      1
    );
    return html;
  }

  async ensure(domain) {
    domain = normalizeDomain(domain);
    if (!domain || domain === ROOT_DOMAIN) throw new Error("invalid domain");
    if (this.inflight.has(domain)) return this.inflight.get(domain);
    const job = this.ensureNow(domain).finally(() => this.inflight.delete(domain));
    this.inflight.set(domain, job);
    return job;
  }

  async ensureNow(domain) {
    const html = this.renderScene(domain);
    const hash = crypto.createHash("sha256").update(html).digest("hex");
    const spaces = this.readMapping();
    const existing = spaces[domain];
    if (existing && existing.bag_id && existing.app_hash === hash &&
        existing.path && fs.existsSync(path.join(existing.path, "index.html"))) {
      return existing;
    }

    // Hidden directory name => tonutils-storage sets dir_name to "" and
    // index.html lands at the bag root ("Host in TON Storage" resolution).
    const dir = path.join(this.storageDir, domain, hash.slice(0, 16), ".scene");
    const index = path.join(dir, "index.html");
    if (!fs.existsSync(index)) {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(dir, { recursive: true, mode: 0o755 });
      fs.writeFileSync(index, html, { mode: 0o644 });
    }

    const bag = await this.createBag("Metaspace space — " + domain, dir);
    const entry = {
      bag_id: bag,
      path: dir,
      app_hash: hash,
      updated_at: new Date().toISOString()
    };
    spaces[domain] = entry;
    this.writeMapping(spaces);
    this.log("space-scene", domain, "bag=" + bag, "bytes=" + Buffer.byteLength(html));
    return entry;
  }

  scheduleToncenter(fn) {
    const run = this.toncenterQueue.then(async () => {
      const wait = this.lastToncenterAt + TONCENTER_SPACING_MS - Date.now();
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      this.lastToncenterAt = Date.now();
      return fn();
    });
    this.toncenterQueue = run.then(() => {}, () => {});
    return run;
  }

  async dnsItem(domain) {
    const cached = this.itemCache.get(domain);
    if (cached && Date.now() - cached.at < ITEM_CACHE_MS) return cached.address;
    const res = await fetch(this.tonapi + "/dns/" + encodeURIComponent(domain), {
      headers: { accept: "application/json" }
    });
    if (res.status === 404) return "";
    if (!res.ok) throw new Error("tonapi " + res.status);
    const data = await res.json();
    const address = data && data.item && data.item.address;
    if (address) this.itemCache.set(domain, { at: Date.now(), address });
    return address || "";
  }

  async runDnsresolve(itemAddress, category) {
    const body = {
      address: String(itemAddress),
      method: "dnsresolve",
      stack: [
        ["slice", { bytes: ZERO_BYTE_CELL.toBoc().toString("base64") }],
        ["num", "0x" + BigInt(category).toString(16)]
      ]
    };
    for (let attempt = 0; attempt < 3; attempt++) {
      const response = await this.scheduleToncenter(() => fetch(this.toncenter, {
        method: "POST",
        headers: Object.assign(
          { "content-type": "application/json" },
          this.toncenterKey ? { "X-API-Key": this.toncenterKey } : {}
        ),
        body: JSON.stringify(body)
      }));
      if (response.status === 429) {
        await new Promise((resolve) => setTimeout(resolve, 1500 * (attempt + 1)));
        continue;
      }
      if (!response.ok) throw new Error("toncenter " + response.status);
      const data = await response.json();
      if (!data || !data.ok || !data.result || data.result.exit_code !== 0) return null;
      const stack = data.result.stack || [];
      const consumed = stack[0];
      const value = stack[1];
      if (!consumed || String(consumed[0]) !== "num" || String(consumed[1]) !== "0x8") return null;
      if (!value || String(value[0]) !== "cell") return null;
      const bytes = value[1] && value[1].bytes;
      if (!bytes) return null;
      return Cell.fromBase64(bytes);
    }
    throw new Error("toncenter rate limited");
  }

  async dnsRecords(domain) {
    try {
      const item = await this.dnsItem(domain);
      if (!item) return { site: "", storage: "" };
      // category 0 returns the whole record dictionary, so one call covers both.
      const dictCell = await this.runDnsresolve(item, 0);
      if (!dictCell) return { site: "", storage: "" };
      const dict = Dictionary.loadDirect(
        Dictionary.Keys.BigUint(256),
        Dictionary.Values.Cell(),
        dictCell
      );
      const siteCell = dict.get(BigInt("0x" + DNS_KEY_SITE));
      const storageCell = dict.get(BigInt("0x" + DNS_KEY_STORAGE));
      return {
        site: siteCell ? decodeSiteRecord(siteCell) : "",
        storage: storageCell ? decodeStorageRecord(storageCell) : ""
      };
    } catch (err) {
      this.log("space-site-dns-error", domain, String((err && err.message) || err));
      return { site: "", storage: "" };
    }
  }

  async status(domain, options) {
    domain = normalizeDomain(domain);
    if (!domain) return { ok: false, error: "domain" };
    const fresh = !!(options && options.fresh);
    const cached = this.statusCache.get(domain);
    if (!fresh && cached && Date.now() - cached.at < this.ttl) return cached.value;
    const entry = this.mappingFor(domain);
    const records = await this.dnsRecords(domain);
    const value = {
      ok: true,
      domain,
      site_adnl: this.siteAdnl,
      bag_id: entry ? entry.bag_id : "",
      records,
      published: !!(this.siteAdnl && records.site === this.siteAdnl && records.storage &&
        (!entry || records.storage === entry.bag_id))
    };
    this.statusCache.set(domain, { at: Date.now(), value });
    return value;
  }
}

SpaceSites.normalizeDomain = normalizeDomain;
SpaceSites.ROOT_DOMAIN = ROOT_DOMAIN;
SpaceSites.decodeSiteRecord = decodeSiteRecord;
SpaceSites.decodeStorageRecord = decodeStorageRecord;
SpaceSites.DNS_KEY_SITE = DNS_KEY_SITE;
SpaceSites.DNS_KEY_STORAGE = DNS_KEY_STORAGE;

module.exports = { SpaceSites, normalizeDomain };
