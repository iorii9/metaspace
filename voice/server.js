"use strict";
/*
 * Metaspace voice signaling.
 * Relays SDP/ICE between browsers in a room and issues short-lived TURN
 * credentials (coturn REST API, HMAC-SHA1 over the shared secret).
 * Audio never passes through this process: media goes over WebRTC (P2P mesh
 * with a TURN relay fallback). Keep the mesh small; an SFU comes later.
 */
const fs = require("fs");
const http = require("http");
const path = require("path");
const crypto = require("crypto");
const { WebSocketServer } = require("ws");
const { VoiceMeter } = require("./meter.js");
const { SpacesIndex } = require("./spaces.js");
const { SpaceSites } = require("./spacesite.js");

function loadEnv(path) {
  const out = {};
  try {
    for (const line of fs.readFileSync(path, "utf8").split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)\s*$/);
      if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  } catch (_) {}
  return out;
}
const fileEnv = loadEnv(process.env.VOICE_ENV || "/home/iurii/.config/metaspace/voice.env");
const env = Object.assign({}, fileEnv, process.env);

const PORT = Number(env.VOICE_PORT || 8795);
const PUBLIC_IP = env.PUBLIC_IP || "193.182.134.44";
const TURN_HOST = env.TURN_HOST || "metaspace.bogatara.ru";
const TURN_SECRET = env.TURN_SECRET || "";
const TURN_TTL = 86400;
const MAX_PEERS = 32;
const MAX_SPEAKERS = 8;
const RECORDING_DIR = env.VOICE_RECORDINGS_DIR || "/home/iurii/.local/share/metaspace-recordings";
const RECORDING_INDEX = path.join(RECORDING_DIR, "index.json");
const STORAGE_API = String(env.STORAGE_API || "http://127.0.0.1:8796").replace(/\/+$/, "");
const PUBLIC_BASE = String(env.PUBLIC_BASE || "https://metaspace.bogatara.ru").replace(/\/+$/, "");
const MAX_RECORDING_BYTES = Math.max(1024 * 1024, Number(env.MAX_RECORDING_BYTES || 300 * 1024 * 1024));
const ACCESS_GATE = String(env.VOICE_ACCESS_GATE || "1") !== "0";
const ACCESS_MIN_AE = BigInt(env.VOICE_ACCESS_MIN_AE || "1000") * 10000000n;
const AE_JETTON_MASTER = env.AE_JETTON_MASTER || "EQDptzse--Atn4hDt2dGl3TxAN0Ak6taYXEiNKOg7EAibChH";
const TONAPI = String(env.TONAPI || "https://tonapi.io/v2").replace(/\/+$/, "");
const CHAT_DB_PATH = env.VOICE_CHAT_DB || "/home/iurii/.local/share/metaspace-chat.db";
const VOICE_METER = String(env.VOICE_METER || "").trim();
const VOICE_METER_REQUIRED = String(env.VOICE_METER_REQUIRED || "1") !== "0";
const VOICE_METER_DB = env.VOICE_METER_DB || "/home/iurii/.local/share/metaspace-meter.db";
const VOICE_OPS_SEED = env.METASPACE_OPS_SEED || "/home/iurii/.config/metaspace/ops.seed";
const TONCENTER_ENDPOINT = env.TONCENTER_ENDPOINT || "https://toncenter.com/api/v2/jsonRPC";
const TONCENTER_API_KEY = env.TONCENTER_API_KEY || "";
const ICE_SERVERS = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" }
];

function turnCredential(id) {
  if (!TURN_SECRET) return null;
  const username = Math.floor(Date.now() / 1000 + TURN_TTL) + ":" + id;
  const credential = crypto.createHmac("sha1", TURN_SECRET).update(username).digest("base64");
  return {
    username,
    credential,
    urls: [
      "turn:" + PUBLIC_IP + ":3478?transport=udp",
      "turn:" + PUBLIC_IP + ":3478?transport=tcp",
      "turn:" + TURN_HOST + ":3478?transport=udp",
      "turn:" + TURN_HOST + ":3478?transport=tcp"
    ]
  };
}

/** @type {Map<string, Map<string, any>>} */
const rooms = new Map();
const startedAt = Date.now();

function log(...args) {
  console.log(new Date().toISOString(), ...args);
}

const spacesIndex = new SpacesIndex({ tonapi: TONAPI, log });

const TONCENTER_REST = env.TONCENTER_REST ||
  String(TONCENTER_ENDPOINT).replace(/\/jsonRPC\/?$/, "/runGetMethod");
const SPACE_SCENE_APP = env.SPACE_SCENE_APP || "/home/iurii/metaspace/app";
const SPACE_SCENE_DIR = env.SPACE_SCENE_DIR || "/home/iurii/.local/share/metaspace-storage/spaces";
const SPACE_SCENE_INDEX = env.SPACE_SCENE_INDEX || "/home/iurii/.local/share/metaspace-spaces.json";
const SPACE_SITE_ADNL = String(env.SPACE_SITE_ADNL ||
  "b7bb5b1dec0a055a1123ddde503ff47299fab336b43ce184fa48407ffbcf5e17").toLowerCase();
const spaceSites = new SpaceSites({
  appDir: SPACE_SCENE_APP,
  storageDir: SPACE_SCENE_DIR,
  mappingPath: SPACE_SCENE_INDEX,
  publicBase: PUBLIC_BASE,
  createBag: storageCreate,
  log,
  siteAdnl: SPACE_SITE_ADNL,
  tonapi: TONAPI,
  toncenter: TONCENTER_REST,
  toncenterKey: TONCENTER_API_KEY
});

function liveForRoom(roomName) {
  const room = rooms.get(roomName);
  if (!room) return { peers: 0, speakers: 0, recording: false };
  return {
    peers: room.size,
    speakers: speakerCount(room),
    recording: recordingCount(room) > 0
  };
}

let meter = null;
let meterReady = Promise.resolve();
if (VOICE_METER) {
  meter = new VoiceMeter({
    meter: VOICE_METER,
    dbPath: VOICE_METER_DB,
    seedPath: VOICE_OPS_SEED,
    endpoint: TONCENTER_ENDPOINT,
    apiKey: TONCENTER_API_KEY,
    tonapi: TONAPI,
    log
  });
  meterReady = meter.init().then(() => {
    log("meter-ready", "meter=" + VOICE_METER);
  }).catch((err) => {
    log("meter-init-error", String((err && err.message) || err));
    throw err;
  });
  meterReady.catch(() => {});
} else {
  log("meter-disabled", "VOICE_METER is not set");
}
function stopMeteredClient(room, id, reason) {
  const client = room && room.get(id);
  if (!client) return;
  log("meter-stop-client", client.roomName, id.slice(0, 8), "reason=" + reason);
  send(client.ws, { type: "meter-stop", reason });
  try { client.ws.close(1008, reason); } catch (_) {}
}
function send(ws, obj) {
  if (ws && ws.readyState === ws.OPEN) {
    try { ws.send(JSON.stringify(obj)); } catch (_) {}
  }
}
function broadcast(room, obj, exceptId) {
  for (const client of room.values()) {
    if (client.id !== exceptId) send(client.ws, obj);
  }
}
function normalizeRoom(raw) {
  const value = String(raw || "metaspace.ton").trim().toLowerCase();
  return /^[a-z0-9][a-z0-9.-]{0,79}$/.test(value) ? value : "metaspace.ton";
}
function cleanName(raw, id) {
  const value = String(raw || "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, 32);
  return value || "Guest-" + id.slice(0, 4);
}
function cleanAccount(raw) {
  const value = String(raw || "").trim();
  return /^0:[0-9a-fA-F]{64}$/.test(value) ? value : "";
}
function publicPeer(p) {
  return { id: p.id, name: p.name, muted: p.muted, speaking: p.speaking, account: p.account };
}
function speakerCount(room) {
  let n = 0;
  for (const client of room.values()) if (client.speaking) n++;
  return n;
}

/* ---- broadcast recordings: WAV uploads -> TON Storage bags ---- */
const recordingTokens = new Map(); // one-shot upload token -> connected signaling client
let activeRecordingUploads = 0;
try {
  fs.mkdirSync(RECORDING_DIR, { recursive: true });
} catch (err) {
  log("recordings-dir-error", String((err && err.message) || err));
}

function utcStamp(date) {
  const p = (n) => String(n).padStart(2, "0");
  return date.getUTCFullYear() + p(date.getUTCMonth() + 1) + p(date.getUTCDate()) + "-" +
    p(date.getUTCHours()) + p(date.getUTCMinutes()) + p(date.getUTCSeconds());
}
function recordingCount(room) {
  let n = 0;
  for (const client of room.values()) if (client.recording) n++;
  return n;
}
function broadcastRecordingState(room, roomName) {
  const count = recordingCount(room);
  broadcast(room, { type: "rec-state", active: count > 0, count });
  log("rec-state", roomName, "active=" + (count > 0) + " count=" + count);
}

/* ---- wallet gate (1000 Æ on the wallet) + free room chat ---- */
const aeBalanceCache = new Map();
const aeBalanceInFlight = new Map();
let chatDb = null;
const chatMemory = new Map();
let chatMemorySeq = 1;
try {
  fs.mkdirSync(path.dirname(CHAT_DB_PATH), { recursive: true });
  const { DatabaseSync } = require("node:sqlite");
  chatDb = new DatabaseSync(CHAT_DB_PATH);
  chatDb.exec("CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY AUTOINCREMENT, room TEXT NOT NULL, account TEXT NOT NULL, name TEXT NOT NULL, text TEXT NOT NULL, ts INTEGER NOT NULL)");
  chatDb.exec("CREATE INDEX IF NOT EXISTS idx_messages_room_id ON messages(room, id)");
  try { fs.chmodSync(CHAT_DB_PATH, 0o600); } catch (_) {}
  log("chat-db", CHAT_DB_PATH);
} catch (err) {
  log("chat-db-error", String((err && err.message) || err));
}
function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }
async function aeBalance(account) {
  const cached = aeBalanceCache.get(account);
  if (cached && Date.now() - cached.at < 15000) return cached.units;
  if (aeBalanceInFlight.has(account)) return aeBalanceInFlight.get(account);
  const pending = (async () => {
    let lastErr = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2000);
      try {
        const response = await fetch(TONAPI + "/accounts/" + encodeURIComponent(account) + "/jettons/" + encodeURIComponent(AE_JETTON_MASTER), {
          headers: { accept: "application/json" },
          signal: controller.signal
        });
        if (response.status === 429 || response.status >= 500) {
          lastErr = new Error("tonapi HTTP " + response.status);
          if (attempt === 0) await sleep(400);
          continue;
        }
        if (!response.ok) throw new Error("tonapi HTTP " + response.status);
        const data = await response.json();
        const units = BigInt(data && data.balance ? data.balance : "0");
        aeBalanceCache.set(account, { at: Date.now(), units });
        if (aeBalanceCache.size > 500) {
          for (const [key, value] of aeBalanceCache) {
            if (Date.now() - value.at > 15000) aeBalanceCache.delete(key);
          }
        }
        return units;
      } catch (err) {
        lastErr = err;
        if (attempt === 0) await sleep(400);
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastErr || new Error("tonapi request failed");
  })().finally(() => aeBalanceInFlight.delete(account));
  aeBalanceInFlight.set(account, pending);
  return pending;
}
function chatAdd(room, account, name, text) {
  const ts = Math.floor(Date.now() / 1000);
  if (chatDb) {
    const info = chatDb.prepare("INSERT INTO messages (room, account, name, text, ts) VALUES (?, ?, ?, ?, ?)").run(room, account, name, text, ts);
    const id = Number(info.lastInsertRowid);
    chatDb.prepare("DELETE FROM messages WHERE room = ? AND id NOT IN (SELECT id FROM messages WHERE room = ? ORDER BY id DESC LIMIT 500)").run(room, room);
    return { id, source: account, text, utime: ts, name };
  }
  const list = chatMemory.get(room) || [];
  const message = { id: chatMemorySeq++, source: account, text, utime: ts, name };
  list.push(message);
  if (list.length > 500) list.shift();
  chatMemory.set(room, list);
  return message;
}
function chatRecent(room, limit) {
  if (chatDb) {
    const rows = chatDb.prepare("SELECT id, account, name, text, ts FROM messages WHERE room = ? ORDER BY id DESC LIMIT ?").all(room, limit);
    return rows.reverse().map((row) => ({ id: Number(row.id), source: row.account, text: row.text, utime: row.ts, name: row.name }));
  }
  const list = chatMemory.get(room) || [];
  return list.slice(-limit).map((m) => Object.assign({}, m));
}
function readRecordingIndex() {
  try {
    const parsed = JSON.parse(fs.readFileSync(RECORDING_INDEX, "utf8"));
    return Array.isArray(parsed && parsed.recordings) ? parsed.recordings : [];
  } catch (_) { return []; }
}
function writeRecordingIndex(list) {
  const tmp = RECORDING_INDEX + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify({ recordings: list }, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, RECORDING_INDEX);
}
function publicRecording(entry) {
  const base = PUBLIC_BASE + "/voice/recordings/" + entry.id;
  return {
    id: entry.id, room: entry.room, by: entry.by, file: entry.file, bag_id: entry.bag_id,
    bytes: entry.bytes, duration_sec: entry.duration_sec, sample_rate: entry.sample_rate,
    channels: entry.channels, bits: entry.bits, created_at: entry.created_at,
    url: base, download_url: base + "?download=1"
  };
}
function wavInfo(filePath) {
  let stat;
  try { stat = fs.statSync(filePath); } catch (_) { return null; }
  if (stat.size < 44) return null;
  const fd = fs.openSync(filePath, "r");
  try {
    const head = Buffer.alloc(Math.min(stat.size, 8192));
    fs.readSync(fd, head, 0, head.length, 0);
    if (head.toString("ascii", 0, 4) !== "RIFF" || head.toString("ascii", 8, 12) !== "WAVE") return null;
    let fmt = null;
    let data = null;
    let off = 12;
    while (off + 8 <= head.length) {
      const id = head.toString("ascii", off, off + 4);
      const len = head.readUInt32LE(off + 4);
      const body = off + 8;
      if (id === "fmt ") {
        if (len < 16 || body + 16 > head.length) return null;
        fmt = {
          format: head.readUInt16LE(body),
          channels: head.readUInt16LE(body + 2),
          sampleRate: head.readUInt32LE(body + 4),
          byteRate: head.readUInt32LE(body + 8),
          bits: head.readUInt16LE(body + 14)
        };
      } else if (id === "data") {
        data = { offset: body, length: len };
        break;
      }
      if (len > 1024 * 1024) return null;
      off = body + len + (len & 1);
    }
    if (!fmt || !data) return null;
    if (fmt.format !== 1 || !fmt.channels || fmt.channels > 2) return null;
    if (!fmt.sampleRate || fmt.sampleRate < 8000 || fmt.sampleRate > 96000) return null;
    if (!fmt.byteRate || fmt.byteRate > 2000000) return null;
    if (!fmt.bits || fmt.bits % 8 !== 0 || fmt.bits > 32) return null;
    if (!data.length || data.length > MAX_RECORDING_BYTES) return null;
    if (data.offset + data.length > stat.size) return null;
    return {
      sampleRate: fmt.sampleRate,
      channels: fmt.channels,
      bits: fmt.bits,
      byteRate: fmt.byteRate,
      dataBytes: data.length,
      durationSec: data.length / fmt.byteRate
    };
  } finally {
    fs.closeSync(fd);
  }
}
function corsHeaders() {
  return {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET, HEAD, POST, OPTIONS",
    "access-control-allow-headers": "content-type, x-voice-token",
    "access-control-max-age": "600"
  };
}
function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, Object.assign({
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(body)
  }, corsHeaders()));
  res.end(body);
}
async function storageCreate(description, dir) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 30000);
  try {
    const response = await fetch(STORAGE_API + "/api/v1/create", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ description, path: dir }),
      signal: ac.signal
    });
    if (!response.ok) throw new Error("storage HTTP " + response.status);
    const data = await response.json();
    if (!data || !data.bag_id) throw new Error("storage: no bag_id");
    return data.bag_id;
  } finally {
    clearTimeout(timer);
  }
}
function serveRecording(req, res, url, id) {
  const entry = readRecordingIndex().find((r) => r.id === id);
  if (!entry) { sendJson(res, 404, { ok: false, error: "not_found" }); return; }
  const filePath = path.join(RECORDING_DIR, ".rec-" + id, path.basename(entry.file));
  let stat;
  try { stat = fs.statSync(filePath); } catch (_) { sendJson(res, 404, { ok: false, error: "not_found" }); return; }
  const headers = Object.assign({
    "content-type": "audio/wav",
    "accept-ranges": "bytes",
    "cache-control": "public, max-age=3600",
    "content-disposition": (url.searchParams.get("download") ? "attachment" : "inline") +
      '; filename="' + String(entry.file).replace(/[^A-Za-z0-9._-]/g, "_") + '"'
  }, corsHeaders());
  let start = 0;
  let end = stat.size - 1;
  const range = req.headers.range;
  let status = 200;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
    if (!m || (m[1] === "" && m[2] === "")) {
      res.writeHead(416, Object.assign({ "content-range": "bytes */" + stat.size }, corsHeaders()));
      res.end();
      return;
    }
    if (m[1] === "") {
      start = Math.max(0, stat.size - Number(m[2]));
    } else {
      start = Number(m[1]);
      if (m[2] !== "") end = Math.min(Number(m[2]), stat.size - 1);
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= stat.size) {
      res.writeHead(416, Object.assign({ "content-range": "bytes */" + stat.size }, corsHeaders()));
      res.end();
      return;
    }
    status = 206;
    headers["content-range"] = "bytes " + start + "-" + end + "/" + stat.size;
  }
  headers["content-length"] = end - start + 1;
  res.writeHead(status, headers);
  if (req.method === "HEAD") { res.end(); return; }
  const stream = fs.createReadStream(filePath, { start, end });
  stream.on("error", () => { try { res.destroy(); } catch (_) {} });
  stream.pipe(res);
}
async function handleRecordingUpload(req, res) {
  const token = String(req.headers["x-voice-token"] || "").trim();
  const owner = token ? recordingTokens.get(token) : null;
  if (!owner || !owner.ws || owner.ws.readyState !== owner.ws.OPEN || !owner.recordingAllowed) {
    sendJson(res, 403, { ok: false, error: "invalid_token" });
    return;
  }
  const ctype = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
  if (ctype !== "audio/wav" && ctype !== "audio/x-wav" && ctype !== "application/octet-stream") {
    sendJson(res, 415, { ok: false, error: "content_type" });
    return;
  }
  const declared = Number(req.headers["content-length"] || "0");
  if (declared > MAX_RECORDING_BYTES) {
    sendJson(res, 413, { ok: false, error: "too_large" });
    return;
  }
  if (activeRecordingUploads >= 4) {
    sendJson(res, 429, { ok: false, error: "busy" });
    return;
  }
  activeRecordingUploads++;
  const id = utcStamp(new Date()) + "-" + crypto.randomBytes(3).toString("hex");
  const dir = path.join(RECORDING_DIR, ".rec-" + id);
  const tmp = path.join(dir, "upload.part");
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    let bytes = 0;
    const out = fs.createWriteStream(tmp, { flags: "wx", mode: 0o600 });
    try {
      for await (const chunk of req) {
        bytes += chunk.length;
        if (bytes > MAX_RECORDING_BYTES) {
          const err = new Error("too_large"); err.status = 413; throw err;
        }
        if (!out.write(chunk)) await new Promise((resolve, reject) => {
          out.once("drain", resolve);
          out.once("error", reject);
        });
      }
      await new Promise((resolve, reject) => {
        out.once("error", reject);
        out.end(resolve);
      });
    } catch (err) {
      out.destroy();
      throw err;
    }
    const info = wavInfo(tmp);
    if (!info) { const err = new Error("invalid_wav"); err.status = 400; throw err; }
    const fileName = owner.roomName + "-" + id + ".wav";
    fs.renameSync(tmp, path.join(dir, fileName));
    const created = new Date();
    const description = "Metaspace broadcast — " + owner.roomName + " — " +
      created.toISOString().replace(/\.\d+Z$/, "Z") + (owner.name ? " — " + owner.name : "");
    const bag = await storageCreate(description, dir);
    const entry = {
      id,
      room: owner.roomName,
      by: owner.name,
      file: fileName,
      bag_id: bag,
      bytes,
      duration_sec: Math.round(info.durationSec * 100) / 100,
      sample_rate: info.sampleRate,
      channels: info.channels,
      bits: info.bits,
      created_at: created.toISOString()
    };
    const list = readRecordingIndex();
    list.push(entry);
    writeRecordingIndex(list.slice(-500));
    log("recording", owner.roomName, id, "by=" + owner.name, "bytes=" + bytes, "sec=" + entry.duration_sec, "bag=" + bag);
    sendJson(res, 200, Object.assign({ ok: true }, publicRecording(entry)));
  } catch (err) {
    try {
      if (fs.existsSync(dir)) {
        const files = fs.readdirSync(dir);
        if (files.every((f) => f === "upload.part")) fs.rmSync(dir, { recursive: true, force: true });
      }
    } catch (_) {}
    const status = Number(err && err.status) || 502;
    log("recording-error", owner.roomName, id, "status=" + status, String((err && err.message) || err));
    if (!res.headersSent) sendJson(res, status, { ok: false, error: status === 502 ? "storage_unavailable" : String((err && err.message) || "error") });
    else { try { res.end(); } catch (_) {} }
  } finally {
    activeRecordingUploads--;
  }
}
async function handleRecordingRequest(req, res, url) {
  if (req.method === "OPTIONS") {
    res.writeHead(204, Object.assign({ "content-length": "0" }, corsHeaders()));
    res.end();
    return;
  }
  if (url.pathname === "/voice/recordings") {
    if (req.method === "GET") {
      const room = String(url.searchParams.get("room") || "").toLowerCase();
      const items = readRecordingIndex()
        .filter((r) => !room || r.room === room)
        .slice(-100).reverse().map(publicRecording);
      sendJson(res, 200, { recordings: items });
      return;
    }
    if (req.method === "POST") { await handleRecordingUpload(req, res); return; }
    sendJson(res, 405, { ok: false, error: "method" });
    return;
  }
  const match = url.pathname.match(/^\/voice\/recordings\/([0-9a-z-]{8,80})$/);
  if (match && (req.method === "GET" || req.method === "HEAD")) {
    serveRecording(req, res, url, match[1]);
    return;
  }
  sendJson(res, 404, { ok: false, error: "not_found" });
}


const server = http.createServer((req, res) => {
  let url;
  try { url = new URL(req.url, "http://localhost"); } catch (_) {
    res.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
    res.end("bad request\n");
    return;
  }
  if (url.pathname === "/health" || url.pathname === "/voice/health") {
    let peers = 0;
    for (const room of rooms.values()) peers += room.size;
    res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    let speakers = 0;
    for (const room of rooms.values()) speakers += speakerCount(room);
    res.end(JSON.stringify({ ok: true, rooms: rooms.size, peers, speakers, uptime_sec: Math.round((Date.now() - startedAt) / 1000) }));
    return;
  }
  if (url.pathname === "/voice/spaces" || url.pathname === "/voice/rooms") {
    if (req.method !== "GET") { sendJson(res, 405, { ok: false, error: "method" }); return; }
    const fresh = url.searchParams.get("fresh") === "1";
    spacesIndex.list({ fresh }).then((result) => {
      const spaces = result.spaces.map((space) => Object.assign({}, space, {
        live: liveForRoom(space.domain)
      }));
      if (url.pathname === "/voice/rooms") {
        const active = spaces
          .filter((space) => space.live.peers > 0)
          .map((space) => ({
            room: space.domain,
            domain: space.domain,
            peers: space.live.peers,
            speakers: space.live.speakers,
            recording: space.live.recording
          }));
        sendJson(res, 200, { ok: true, rooms: active, indexed: result.indexed });
      } else {
        sendJson(res, 200, {
          ok: true,
          spaces,
          indexed: result.indexed,
          updated_at: new Date().toISOString()
        });
      }
    }).catch((err) => {
      log("spaces-http-error", String((err && err.message) || err));
      if (!res.headersSent) sendJson(res, 502, { ok: false, error: "spaces_unavailable" });
    });
    return;
  }
  if (url.pathname === "/voice/spaces/site") {
    if (req.method === "OPTIONS") {
      res.writeHead(204, Object.assign({ "content-length": "0" }, corsHeaders()));
      res.end();
      return;
    }
    const domain = SpaceSites.normalizeDomain(url.searchParams.get("domain"));
    if (!domain) { sendJson(res, 400, { ok: false, error: "domain" }); return; }
    if (req.method === "GET") {
      const fresh = url.searchParams.get("fresh") === "1";
      spaceSites.status(domain, { fresh }).then((state) => {
        if (!state.ok) { sendJson(res, 400, state); return; }
        sendJson(res, 200, state);
      }).catch((err) => {
        log("space-site-status-error", domain, String((err && err.message) || err));
        if (!res.headersSent) sendJson(res, 502, { ok: false, error: "space_site_status" });
      });
      return;
    }
    if (req.method !== "POST") { sendJson(res, 405, { ok: false, error: "method" }); return; }
    if (domain === SpaceSites.ROOT_DOMAIN) { sendJson(res, 400, { ok: false, error: "root" }); return; }
    (async () => {
      let result = await spacesIndex.list({});
      let found = result.spaces.some((space) => space.domain === domain);
      if (!found) {
        result = await spacesIndex.list({ fresh: true });
        found = result.spaces.some((space) => space.domain === domain);
      }
      if (!found) { sendJson(res, 404, { ok: false, error: "not_space" }); return; }
      const entry = await spaceSites.ensure(domain);
      sendJson(res, 200, {
        ok: true,
        domain,
        bag_id: entry.bag_id,
        site_adnl: spaceSites.siteAdnl
      });
    })().catch((err) => {
      log("space-site-error", domain, String((err && err.message) || err));
      if (!res.headersSent) sendJson(res, 502, { ok: false, error: "space_site_failed" });
    });
    return;
  }
  if (url.pathname === "/voice/tonconnect-manifest") {
    if (req.method === "OPTIONS") {
      res.writeHead(204, Object.assign({ "content-length": "0" }, corsHeaders()));
      res.end();
      return;
    }
    if (req.method !== "GET") { sendJson(res, 405, { ok: false, error: "method" }); return; }
    const domain = SpaceSites.normalizeDomain(url.searchParams.get("domain"));
    if (!domain) { sendJson(res, 400, { ok: false, error: "domain" }); return; }
    sendJson(res, 200, {
      url: "https://" + domain,
      name: "Metaspace",
      iconUrl: PUBLIC_BASE + "/assets/icon.png"
    });
    return;
  }
  if (url.pathname === "/voice/meter") {
    if (req.method === "OPTIONS") {
      res.writeHead(204, Object.assign({ "content-length": "0" }, corsHeaders()));
      res.end();
      return;
    }
    if (req.method !== "GET") { sendJson(res, 405, { ok: false, error: "method" }); return; }
    const roomName = normalizeRoom(url.searchParams.get("room"));
    const account = cleanAccount(url.searchParams.get("account"));
    if (!account) { sendJson(res, 400, { ok: false, error: "account" }); return; }
    if (!meter) { sendJson(res, 503, { ok: false, error: "meter_unavailable" }); return; }
    meterReady.then(async () => {
      const fresh = url.searchParams.get("fresh") === "1";
      const st = await meter.state(roomName, account, fresh);
      sendJson(res, 200, {
        ok: true,
        room: roomName,
        account,
        balance: st.balance.toString(),
        pending: st.pending.toString(),
        available: st.available.toString(),
        active: st.active,
        rate_per_min: "10000000"
      });
    }).catch((err) => {
      log("meter-http-error", String((err && err.message) || err));
      if (!res.headersSent) sendJson(res, 502, { ok: false, error: "meter_unavailable" });
    });
    return;
  }
  if (url.pathname === "/voice/recordings" || url.pathname.startsWith("/voice/recordings/")) {
    handleRecordingRequest(req, res, url).catch((err) => {
      log("recording-http-error", String((err && err.message) || err));
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: "internal" });
      else { try { res.end(); } catch (_) {} }
    });
    return;
  }
  res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
  res.end("metaspace voice signaling\n");
});
// Recordings are uploaded as one WAV after the broadcast: allow slow phone
// links to finish the request instead of the 5 minute Node default.
server.requestTimeout = 60 * 60 * 1000;

const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

server.on("upgrade", (req, socket, head) => {
  let url;
  try { url = new URL(req.url, "http://localhost"); } catch (_) { socket.destroy(); return; }
  if (url.pathname !== "/voice") { socket.destroy(); return; }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req, url));
});

async function handleConnection(ws, _req, url) {
  const roomName = normalizeRoom(url.searchParams.get("room"));
  let id = String(url.searchParams.get("id") || "").trim();
  if (!/^[a-zA-Z0-9-]{8,64}$/.test(id)) id = crypto.randomUUID();
  const name = cleanName(url.searchParams.get("name"), id);
  const account = cleanAccount(url.searchParams.get("account"));
  // Old clients did not send "speaking"; they only connected when speaking.
  const speakingParam = url.searchParams.get("speaking");
  const speaking = speakingParam === null ? true : speakingParam !== "0";

  if (ACCESS_GATE) {
    if (!account) {
      send(ws, { type: "error", code: "access_required", message: "Connect a wallet with 1000 Æ" });
      try { ws.close(1008, "wallet required"); } catch (_) {}
      log("access-required", roomName, id.slice(0, 8));
      return;
    }
    let units;
    try {
      units = await aeBalance(account);
    } catch (err) {
      send(ws, { type: "error", code: "access_unavailable", message: "Could not verify the wallet balance" });
      try { ws.close(1011, "balance check failed"); } catch (_) {}
      log("access-error", roomName, id.slice(0, 8), String((err && err.message) || err));
      return;
    }
    if (units < ACCESS_MIN_AE) {
      send(ws, { type: "error", code: "access_denied", message: "1000 Æ required on the wallet" });
      try { ws.close(1008, "access denied"); } catch (_) {}
      log("access-denied", roomName, id.slice(0, 8), "units=" + units);
      return;
    }
    log("access-ok", roomName, id.slice(0, 8), "units=" + units);
  }

  if (speaking && VOICE_METER_REQUIRED) {
    if (!meter) {
      send(ws, { type: "error", code: "meter_unavailable", message: "Voice balance is unavailable" });
      try { ws.close(1008, "meter required"); } catch (_) {}
      return;
    }
    try {
      await meterReady;
      const ok = await meter.canSpeak(roomName, account);
      if (!ok) {
        send(ws, { type: "error", code: "no_balance", message: "No Æ on the voice balance" });
        try { ws.close(1008, "no balance"); } catch (_) {}
        log("speak-denied", roomName, id.slice(0, 8), "no balance");
        return;
      }
    } catch (err) {
      send(ws, { type: "error", code: "meter_unavailable", message: "Could not check the voice balance" });
      try { ws.close(1011, "meter error"); } catch (_) {}
      log("speak-meter-error", roomName, id.slice(0, 8), String((err && err.message) || err));
      return;
    }
  }

  let room = rooms.get(roomName);
  if (!room) { room = new Map(); rooms.set(roomName, room); }
  if (room.size >= MAX_PEERS) {
    send(ws, { type: "error", code: "room_full", message: "Room is full" });
    try { ws.close(1013, "room full"); } catch (_) {}
    return;
  }
  if (speaking && speakerCount(room) >= MAX_SPEAKERS) {
    send(ws, { type: "error", code: "too_many_speakers", message: "Speaking room is full" });
    try { ws.close(1013, "speaking room full"); } catch (_) {}
    return;
  }
  if (room.has(id)) {
    // Same browser reconnected: replace the old socket.
    const old = room.get(id);
    try { old.ws.close(1012, "replaced"); } catch (_) {}
    room.delete(id);
  }

  const recToken = crypto.randomBytes(24).toString("hex");
  const client = {
    id, name, ws, joinedAt: Date.now(), muted: false, speaking, account, alive: true,
    recording: false, recordingAllowed: true, roomName, recToken
  };
  recordingTokens.set(recToken, client);
  room.set(id, client);
  if (speaking && meter) {
    let attached = false;
    try {
      attached = await meter.attach(id, roomName, account, (reason) => stopMeteredClient(room, id, reason));
    } catch (err) {
      log("meter-attach-error", roomName, id.slice(0, 8), String((err && err.message) || err));
    }
    if (!attached) {
      recordingTokens.delete(recToken);
      room.delete(id);
      send(ws, { type: "error", code: "no_balance", message: "No Æ on the voice balance" });
      try { ws.close(1008, "no balance"); } catch (_) {}
      return;
    }
  }
  const peers = Array.from(room.values()).filter((p) => p.id !== id).map(publicPeer);

  const turn = turnCredential(id);
  const iceServers = turn ? ICE_SERVERS.concat([turn]) : ICE_SERVERS;
  send(ws, {
    type: "welcome", id, name, room: roomName, peers, iceServers,
    recToken, recording: recordingCount(room) > 0
  });
  broadcast(room, { type: "peer-joined", id, name, muted: client.muted, speaking: client.speaking, account: client.account }, id);
  log("join", roomName, id.slice(0, 8), "peers=" + room.size + " speaking=" + speakerCount(room));

  ws.on("message", (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch (_) { return; }
    if (!msg || typeof msg !== "object") return;
    if (meter) meter.touch(id);
    if (msg.type === "ping" || msg.type === "sync") {
      // Presence liveness and roster resync. The client sends this on a
      // timer and every time it returns to the foreground, so both devices
      // see the current set of stars even after a mobile browser froze one
      // of the sockets.
      send(ws, {
        type: "pong",
        ts: Date.now(),
        peers: Array.from(room.values()).filter((p) => p.id !== id).map(publicPeer)
      });
      return;
    }
    if (msg.type === "offer" || msg.type === "answer" || msg.type === "ice") {
      const target = room.get(String(msg.to || ""));
      if (!target || target.id === id) {
        if (msg.type === "offer" || msg.type === "answer") {
          log("signal-miss", msg.type, id.slice(0, 8), "->", String(msg.to || "").slice(0, 8));
        }
        return;
      }
      const out = Object.assign({}, msg, { from: id, name: client.name });
      send(target.ws, out);
      if (msg.type === "offer") {
        log("signal", "offer", id.slice(0, 8), "->", target.id.slice(0, 8), "speaking=" + Number(client.speaking));
      } else if (msg.type === "answer") {
        log("signal", "answer", id.slice(0, 8), "->", target.id.slice(0, 8));
      } else if (!client.iceLogged) {
        client.iceLogged = true;
        const cand = String((msg.candidate && msg.candidate.candidate) || "");
        const kind = (cand.match(/ typ (\w+)/) || [])[1] || "?";
        log("signal", "ice", id.slice(0, 8), "->", target.id.slice(0, 8), "first=" + kind);
      }
      return;
    }
    if (msg.type === "audio-request") {
      // A listener that is not receiving audio asks the speaker to re-offer.
      // Phones sometimes lose the first offer/answer pair while the page is
      // waking up; a fresh offer recovers the audio without a reload.
      const target = room.get(String(msg.to || ""));
      if (!target || target.id === id) return;
      send(target.ws, { type: "audio-request", from: id, name: client.name });
      log("audio-request", id.slice(0, 8), "->", target.id.slice(0, 8), "speaking=" + Number(target.speaking));
      return;
    }
    if (msg.type === "diag") {
      // Client-side diagnostics (media state, play() result, ICE state).
      // They land in journalctl so a phone problem can be read from the host.
      let data;
      try { data = JSON.stringify(msg.data || {}); } catch (_) { data = ""; }
      log("diag", roomName, id.slice(0, 8), data.slice(0, 1200));
      return;
    }
    if (msg.type === "rec-start" || msg.type === "rec-stop") {
      // Announce that this participant is recording the room. The actual
      // WAV comes later over HTTP /voice/recordings with this socket's token.
      const next = msg.type === "rec-start";
      if (client.recording !== next) {
        client.recording = next;
        broadcastRecordingState(room, roomName);
      }
      send(ws, { type: "rec-ack", active: next });
      return;
    }
    if (msg.type === "chat-history") {
      send(ws, { type: "chat-history", messages: chatRecent(roomName, 200) });
      return;
    }
    if (msg.type === "chat") {
      const cid = typeof msg.cid === "string" ? msg.cid.slice(0, 64) : "";
      if (!client.account) {
        send(ws, { type: "chat-error", code: "access", message: "Connect a wallet", cid });
        return;
      }
      const text = String(msg.text || "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim();
      if (!text) return;
      if (Buffer.byteLength(text, "utf8") > 400) {
        send(ws, { type: "chat-error", code: "too_long", message: "Message is too long", cid });
        return;
      }
      const now = Date.now();
      client.chatTimes = (client.chatTimes || []).filter((t) => now - t < 60000);
      if (client.chatTimes.length >= 30 || (client.lastChatAt && now - client.lastChatAt < 600)) {
        send(ws, { type: "chat-error", code: "rate_limit", message: "Too fast", cid });
        return;
      }
      client.lastChatAt = now;
      client.chatTimes.push(now);
      const message = chatAdd(roomName, client.account, client.name, text);
      broadcast(room, { type: "chat", message, cid: cid || undefined });
      log("chat", roomName, id.slice(0, 8), "len=" + Buffer.byteLength(text, "utf8"));
      return;
    }
    if (msg.type === "state") {
      client.muted = Boolean(msg.muted);
      if (typeof msg.speaking === "boolean" && msg.speaking !== client.speaking) {
        if (msg.speaking && speakerCount(room) >= MAX_SPEAKERS) {
          send(ws, { type: "error", code: "too_many_speakers", message: "Speaking room is full" });
        } else {
          client.speaking = msg.speaking;
        }
      }
      // The account is fixed at connection time and validated by the access
      // gate. Do not let a later message swap it for another wallet.
      if (typeof msg.name === "string" && msg.name.trim()) {
        client.name = cleanName(msg.name, id);
      }
      const out = { type: "peer-state", id, name: client.name, muted: client.muted, speaking: client.speaking, account: client.account };
      broadcast(room, out, id);
    }
  });

  ws.on("pong", () => { client.alive = true; });

  ws.on("close", () => {
    if (meter) meter.end(id, "disconnect").catch((err) => log("meter-end-error", String((err && err.message) || err)));
    if (client.recToken) recordingTokens.delete(client.recToken);
    if (client.recording) {
      client.recording = false;
      if (rooms.get(roomName) === room) broadcastRecordingState(room, roomName);
    }
    if (room.get(id) !== client) return;
    room.delete(id);
    broadcast(room, { type: "peer-left", id }, id);
    if (room.size === 0) rooms.delete(roomName);
    log("leave", roomName, id.slice(0, 8), "peers=" + room.size);
  });
  ws.on("error", () => {});
}

wss.on("connection", (ws, _req, url) => {
  handleConnection(ws, _req, url).catch((err) => {
    log("connection-error", String((err && err.message) || err));
    try { ws.close(1011, "server error"); } catch (_) {}
  });
});

// Drop sockets that stopped answering pings (a phone browser frozen in the
// background never sends a close frame, so the room would keep a ghost peer).
const livenessTimer = setInterval(() => {
  for (const room of rooms.values()) {
    for (const client of room.values()) {
      if (!client.alive) {
        try { client.ws.terminate(); } catch (_) {}
        continue;
      }
      client.alive = false;
      try { client.ws.ping(); } catch (_) {}
    }
  }
}, 30000);
if (livenessTimer.unref) livenessTimer.unref();

server.listen(PORT, "127.0.0.1", () => {
  log("voice signaling listening on 127.0.0.1:" + PORT, "turn=" + (TURN_SECRET ? PUBLIC_IP + ":3478" : "off"));
});
