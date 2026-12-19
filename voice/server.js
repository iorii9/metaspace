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

wss.on("connection", (ws, _req, url) => {
  const roomName = normalizeRoom(url.searchParams.get("room"));
  let id = String(url.searchParams.get("id") || "").trim();
  if (!/^[a-zA-Z0-9-]{8,64}$/.test(id)) id = crypto.randomUUID();
  const name = cleanName(url.searchParams.get("name"), id);
  const account = cleanAccount(url.searchParams.get("account"));
  // Old clients did not send "speaking"; they only connected when speaking.
  const speakingParam = url.searchParams.get("speaking");
  const speaking = speakingParam === null ? true : speakingParam !== "0";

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
    if (msg.type === "state") {
      client.muted = Boolean(msg.muted);
      if (typeof msg.speaking === "boolean" && msg.speaking !== client.speaking) {
        if (msg.speaking && speakerCount(room) >= MAX_SPEAKERS) {
          send(ws, { type: "error", code: "too_many_speakers", message: "Speaking room is full" });
        } else {
          client.speaking = msg.speaking;
        }
      }
      if (typeof msg.account === "string") {
        client.account = cleanAccount(msg.account);
      }
      if (typeof msg.name === "string" && msg.name.trim()) {
        client.name = cleanName(msg.name, id);
      }
      const out = { type: "peer-state", id, name: client.name, muted: client.muted, speaking: client.speaking, account: client.account };
      broadcast(room, out, id);
    }
  });

  ws.on("pong", () => { client.alive = true; });

  ws.on("close", () => {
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
