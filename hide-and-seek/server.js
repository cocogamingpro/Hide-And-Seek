const express = require('express');
const http = require('http');
const { WebSocketServer } = require('ws');

const app = express();
app.use(express.static(__dirname + '/public'));
const server = http.createServer(app);
const wss = new WebSocketServer({ server, maxPayload: 4096 });

const rooms = new Map();
const COLORS = ['#e5384f', '#f76707', '#2f9e44', '#1c7ed6', '#9c36b5', '#d6336c', '#0c8599', '#c99a00'];
const GRACE_MS = 60000; // a disconnected player keeps their spot this long (phones lock, signal drops)
const MAX_PLAYERS = 20;

const num = (v, lo, hi) => typeof v === 'number' && v >= lo && v <= hi;
const send = (ws, msg) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); };

function newCode() {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  let c;
  do {
    c = Array.from({ length: 4 }, () => abc[Math.floor(Math.random() * abc.length)]).join('');
  } while (rooms.has(c));
  return c;
}

// STEP 4 HOOK: may `viewer` see where `target` is? For now everyone sees everyone.
// Later: seekers only see hiders during radar pings / glow. Decide it here, on the server,
// so hidden positions never reach a seeker's phone.
const canSee = (room, viewer, target) => true;

function flush(room) {
  room.dirty = false;
  const host = room.players.get(room.hostKey);
  const roster = [...room.players.values()].filter(p => p.ws);
  for (const me of roster) {
    send(me.ws, {
      t: 'state', you: me.id, code: room.code, host: host && host.id, area: room.area,
      players: roster.map(p => ({
        id: p.id, name: p.name, color: p.color, pos: canSee(room, me, p) ? p.pos : null
      }))
    });
  }
}

function drop(room, p) {
  room.players.delete(p.key);
  if (!room.players.size) { rooms.delete(room.code); return; }
  if (room.hostKey === p.key) {
    const all = [...room.players.values()];
    room.hostKey = (all.find(q => q.ws) || all[0]).key;
  }
  flush(room);
}

function leave(ws) {
  if (ws.room && ws.player) drop(ws.room, ws.player);
  ws.room = ws.player = null;
}

function join(ws, m) {
  const key = String(m.key || '').slice(0, 64);
  const name = String(m.name || '').trim().slice(0, 16) || 'Player';
  if (!key) return;
  leave(ws);
  let room;
  if (m.create) {
    room = { code: newCode(), players: new Map(), area: null, hostKey: key, n: 0, dirty: false };
    rooms.set(room.code, room);
  } else {
    room = rooms.get(String(m.code || '').trim().toUpperCase());
    if (!room) return send(ws, { t: 'err', msg: 'Room not found. Check the code and try again.' });
  }
  let p = room.players.get(key);
  if (p) { // same phone coming back: reattach
    if (p.ws && p.ws !== ws) p.ws.close();
    p.ws = ws; p.gone = null; p.name = name;
  } else {
    if (room.players.size >= MAX_PLAYERS) return send(ws, { t: 'err', msg: 'This room is full.' });
    p = { id: 'p' + (++room.n), key, name, color: COLORS[room.n % COLORS.length], pos: null, ws, gone: null };
    room.players.set(key, p);
  }
  ws.room = room; ws.player = p;
  flush(room);
}

wss.on('connection', ws => {
  ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });

  ws.on('message', raw => {
    let m;
    try { m = JSON.parse(raw.toString()); } catch { return; }
    if (!m || typeof m !== 'object') return;
    if (m.t === 'join') return join(ws, m);

    const room = ws.room, p = ws.player;
    if (!room || !p || p.ws !== ws) return;

    if (m.t === 'pos' && num(m.lat, -90, 90) && num(m.lng, -180, 180)) {
      p.pos = { lat: m.lat, lng: m.lng, acc: num(m.acc, 0, 1e5) ? m.acc : null };
      room.dirty = true;
    } else if (m.t === 'area' && room.hostKey === p.key &&
               num(m.lat, -90, 90) && num(m.lng, -180, 180) && num(m.r, 30, 5000)) {
      room.area = { lat: m.lat, lng: m.lng, r: m.r };
      flush(room);
    } else if (m.t === 'leave') {
      leave(ws);
    }
  });

  ws.on('close', () => {
    const p = ws.player;
    if (p && p.ws === ws) { p.ws = null; p.gone = Date.now(); flush(ws.room); }
  });
});

// Once a second: send position updates, and remove players who stayed away too long.
setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) {
    for (const p of [...room.players.values()]) {
      if (p.gone && now - p.gone > GRACE_MS) drop(room, p);
    }
    if (room.dirty && rooms.has(room.code)) flush(room);
  }
}, 1000);

// Keeps connections alive through Render's proxy and cleans up dead ones.
setInterval(() => wss.clients.forEach(ws => {
  if (!ws.alive) return ws.terminate();
  ws.alive = false;
  ws.ping();
}), 25000);

server.listen(process.env.PORT || 3000, () => console.log('Hide & Seek is running'));
