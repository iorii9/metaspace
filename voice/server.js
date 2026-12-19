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

const server = http.createServer((req, res) => {
  if (req.url === "/health" || req.url === "/voice/health") {
    let peers = 0;
    for (const room of rooms.values()) peers += room.size;
    res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    let speakers = 0;
    for (const room of rooms.values()) speakers += speakerCount(room);
    res.end(JSON.stringify({ ok: true, rooms: rooms.size, peers, speakers, uptime_sec: Math.round((Date.now() - startedAt) / 1000) }));
    return;
  }
  res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
  res.end("metaspace voice signaling\n");
});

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

  const client = { id, name, ws, joinedAt: Date.now(), muted: false, speaking, account, alive: true };
  room.set(id, client);
  const peers = Array.from(room.values()).filter((p) => p.id !== id).map(publicPeer);

  const turn = turnCredential(id);
  const iceServers = turn ? ICE_SERVERS.concat([turn]) : ICE_SERVERS;
  send(ws, { type: "welcome", id, name, room: roomName, peers, iceServers });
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
