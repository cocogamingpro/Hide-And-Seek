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
const TAG_RANGE = 20;        // metres: how close a seeker must be to tag a hider
const MOVE_LIMIT = 25;       // metres a seeker may drift during the head start (GPS jitter allowance)
const PENALTY_MS = 30000;    // head start added each time a seeker moves early
const MAX_EXTRA_MS = 120000; // cap on total added time
const RADAR_MS = 5000;       // how long a radar ping shows the hiders
const DEFAULTS = { seekers: 1, head: 120, len: 1800, radar: 300 }; // seconds, except seekers
const LIMITS = { seekers: [1, 3], head: [30, 300], len: [300, 3600], radar: [30, 600] };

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

const lobbyish = room => room.phase === 'lobby' || room.phase === 'over';
const tell = (room, msg) => room.players.forEach(q => send(q.ws, { t: 'info', msg }));

function dist(a, b) { // metres between two lat/lng points
  const r = Math.PI / 180, dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(h));
}

// Who may see whose position. Decided here, on the server, so hidden positions never reach a phone.
// Between rounds everyone sees everyone. During a game you see yourself and your own team;
// seekers see the hiders only while a radar ping is on. (Cards like Glow will plug in here.)
function canSee(room, viewer, target) {
  if (lobbyish(room) || viewer === target) return true;
  if (viewer.role === target.role) return viewer.role === 'seeker';
  return viewer.role === 'seeker' && Date.now() < room.radarUntil;
}

function flush(room) {
  room.dirty = false;
  const now = Date.now(), ms = t => Math.max(0, t - now);
  const host = room.players.get(room.hostKey);
  const roster = [...room.players.values()].filter(p => p.ws);
  for (const me of roster) {
    send(me.ws, {
      t: 'state', you: me.id, code: room.code, host: host && host.id, area: room.area,
      phase: room.phase, set: room.set, winner: room.winner, radarOn: now < room.radarUntil,
      head: room.phase === 'countdown' ? ms(room.headEnd) : null,
      end: room.phase === 'playing' ? ms(room.endAt) : null,
      radarIn: room.phase === 'playing' ? ms(room.nextRadar) : null,
      players: roster.map(p => ({
        id: p.id, name: p.name, color: p.color, role: p.role || null, chosen: !!p.chosen,
        pos: canSee(room, me, p) ? p.pos : null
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
    room = {
      code: newCode(), players: new Map(), area: null, hostKey: key, n: 0, dirty: false,
      phase: 'lobby', set: { ...DEFAULTS }, winner: null,
      headEnd: 0, endAt: 0, nextRadar: 0, radarUntil: 0, extra: 0
    };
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
    if (!lobbyish(room)) return send(ws, { t: 'err', msg: 'This game has already started.' });
    if (room.players.size >= MAX_PLAYERS) return send(ws, { t: 'err', msg: 'This room is full.' });
    p = { id: 'p' + (++room.n), key, name, color: COLORS[room.n % COLORS.length], pos: null, ws, gone: null };
    room.players.set(key, p);
  }
  ws.room = room; ws.player = p;
  flush(room);
}

function startGame(room, hostWs) {
  const all = [...room.players.values()].filter(p => p.ws);
  const info = msg => send(hostWs, { t: 'info', msg });
  if (all.length < 2) return info('You need at least 2 players.');
  if (!room.area) return info('Set the play area first.');
  const noGps = all.filter(p => !p.pos);
  if (noGps.length) return info('Waiting for GPS from ' + noGps.map(p => p.name).join(', ') + '.');
  let seekers = all.filter(p => p.chosen);
  if (seekers.length >= all.length) return info('Keep at least one hider.');
  if (!seekers.length) { // nobody picked: choose at random
    seekers = [...all].sort(() => Math.random() - 0.5).slice(0, Math.min(room.set.seekers, all.length - 1));
  }
  for (const p of room.players.values()) {
    p.role = seekers.includes(p) ? 'seeker' : 'hider';
    p.home = p.pos;
    p.chosen = false;
  }
  Object.assign(room, { phase: 'countdown', winner: null, extra: 0, radarUntil: 0, headEnd: Date.now() + room.set.head * 1000 });
  flush(room);
}

// A seeker who drifts during the head start adds time for everyone.
function checkEarlyMove(room, p) {
  if (room.phase !== 'countdown' || p.role !== 'seeker' || !p.home) return;
  if (!p.pos.acc || p.pos.acc > 30 || room.extra >= MAX_EXTRA_MS) return; // ignore poor GPS fixes
  if (dist(p.home, p.pos) <= MOVE_LIMIT) return;
  room.extra += PENALTY_MS; room.headEnd += PENALTY_MS; p.home = p.pos;
  tell(room, `${p.name} moved early. Head start +${PENALTY_MS / 1000} s.`);
  flush(room);
}

function tag(room, seeker) {
  if (!seeker.pos) return;
  let best = null, bd = TAG_RANGE;
  for (const h of room.players.values()) {
    if (h.role !== 'hider' || !h.pos) continue;
    const d = dist(seeker.pos, h.pos);
    if (d <= bd) { best = h; bd = d; }
  }
  if (!best) return send(seeker.ws, { t: 'info', msg: `No hider within ${TAG_RANGE} m.` });
  best.role = 'seeker'; // caught hiders join the hunt
  tell(room, `${seeker.name} caught ${best.name}!`);
  flush(room);
}

const end = (room, winner) => { Object.assign(room, { phase: 'over', winner, radarUntil: 0 }); room.dirty = true; };

// Runs once a second: head start -> playing, radar pings, win conditions.
function advance(room, now) {
  if (room.phase === 'countdown' && now >= room.headEnd) {
    Object.assign(room, { phase: 'playing', endAt: now + room.set.len * 1000, nextRadar: now + room.set.radar * 1000 });
    room.dirty = true;
  } else if (room.phase === 'playing') {
    const roles = [...room.players.values()].map(p => p.role);
    if (!roles.includes('hider')) end(room, 'seekers');
    else if (!roles.includes('seeker') || now >= room.endAt) end(room, 'hiders');
    else if (now >= room.nextRadar) {
      room.radarUntil = now + RADAR_MS; room.nextRadar = now + room.set.radar * 1000; room.dirty = true;
    } else if (room.radarUntil && now >= room.radarUntil) {
      room.radarUntil = 0; room.dirty = true;
    }
  }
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
      checkEarlyMove(room, p);
    } else if (m.t === 'area' && room.hostKey === p.key && lobbyish(room) &&
               num(m.lat, -90, 90) && num(m.lng, -180, 180) && num(m.r, 30, 5000)) {
      room.area = { lat: m.lat, lng: m.lng, r: m.r };
      flush(room);
    } else if (m.t === 'settings' && room.hostKey === p.key && lobbyish(room)) {
      for (const k in LIMITS) if (num(m[k], ...LIMITS[k])) room.set[k] = Math.round(m[k]);
      flush(room);
    } else if (m.t === 'pick' && room.hostKey === p.key && lobbyish(room)) {
      const q = [...room.players.values()].find(x => x.id === m.id);
      if (q) { q.chosen = !q.chosen; flush(room); }
    } else if (m.t === 'start' && room.hostKey === p.key && lobbyish(room)) {
      startGame(room, ws);
    } else if (m.t === 'tag' && p.role === 'seeker' && room.phase === 'playing') {
      tag(room, p);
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
    if (!rooms.has(room.code)) continue;
    advance(room, now);
    if (room.dirty) flush(room);
  }
}, 1000);

// Keeps connections alive through Render's proxy and cleans up dead ones.
setInterval(() => wss.clients.forEach(ws => {
  if (!ws.alive) return ws.terminate();
  ws.alive = false;
  ws.ping();
}), 25000);

server.listen(process.env.PORT || 3000, () => console.log('Hide & Seek is running'));
