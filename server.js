import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';
import { parseMedia } from './public/media.js';

const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/media.js', ['media.js', 'text/javascript']],
  ['/main.css', ['main.css', 'text/css']],
]);
const MAX_POSITION = 7 * 24 * 3600;
const roomPattern = /^[a-f0-9]{24}$/;

export function createApp({ maxRooms = 500, maxClients = 1000 } = {}) {
  const rooms = new Map();
  const server = createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' https://www.youtube.com https://s.ytimg.com; frame-src https://www.youtube.com https://www.youtube-nocookie.com; connect-src 'self'; media-src 'self' https:; img-src 'self' data: https://i.ytimg.com; style-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
    res.setHeader('Cache-Control', 'no-store');
    if (!['GET', 'HEAD'].includes(req.method)) { res.writeHead(405); return res.end(); }
    const path = req.url.split('?')[0];
    if (path === '/healthz') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(req.method === 'HEAD' ? '' : '{"ok":true}'); }
    const asset = assets.get(path);
    if (!asset) { res.writeHead(404); return res.end('Not found'); }
    try {
      const body = await readFile(new URL(`./public/${asset[0]}`, import.meta.url));
      res.writeHead(200, { 'Content-Type': `${asset[1]}; charset=utf-8` });
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch { res.writeHead(500); res.end('Unable to load app'); }
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: 8192, perMessageDeflate: false });
  server.on('upgrade', (req, socket, head) => {
    // Browser sockets must come from this site. Non-browser clients remain subject to protocol validation.
    let allowed = req.url === '/socket' && wss.clients.size < maxClients;
    if (req.headers.origin) {
      try { const origin = new URL(req.headers.origin); allowed &&= ['http:', 'https:'].includes(origin.protocol) && origin.host === req.headers.host; }
      catch { allowed = false; }
    }
    if (!allowed) return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws));
  });
  function send(ws, data) {
    if (ws.readyState !== WebSocket.OPEN) return;
    if (ws.bufferedAmount > 256 * 1024) return ws.terminate();
    ws.send(JSON.stringify(data));
  }
  function broadcast(room, data) { for (const member of room.members.values()) send(member.ws, data); }
  function snapshot(room) {
    const now = Date.now();
    return { type: 'state', media: room.media, playing: room.playing,
      position: room.position + (room.playing ? (now - room.updatedAt) / 1000 : 0),
      host: room.host, revision: room.revision,
      members: [...room.members.values()].map(({ id, name }) => ({ id, name })) };
  }
  wss.on('connection', ws => {
    ws.id = randomUUID(); ws.alive = true; ws.tokens = 40; ws.refill = Date.now();
    const joinTimeout = setTimeout(() => { if (!ws.room) ws.close(1008, 'Join a room first'); }, 10000);
    ws.on('pong', () => { ws.alive = true; });
    ws.on('error', () => {});
    ws.on('message', (raw, binary) => {
      const now = Date.now();
      ws.tokens = Math.min(40, ws.tokens + (now - ws.refill) / 100); ws.refill = now;
      if (--ws.tokens < 0) return ws.close(1008, 'Too many messages');
      const fail = message => send(ws, { type: 'error', message });
      let msg;
      try { if (binary) throw Error(); msg = JSON.parse(raw.toString()); if (!msg || typeof msg !== 'object' || Array.isArray(msg)) throw Error(); }
      catch { return fail('Send a valid JSON message.'); }
      if (msg.type === 'join') {
        if (ws.room) return fail('Already joined a room.');
        const name = typeof msg.name === 'string' ? msg.name.trim().slice(0, 32) : '';
        if (!name) return fail('Choose a display name.');
        let room;
        if (msg.room) {
          if (typeof msg.room !== 'string' || !roomPattern.test(msg.room) || !rooms.has(msg.room)) return fail('This room has ended or does not exist. Create a new room.');
          room = rooms.get(msg.room);
        } else {
          if (rooms.size >= maxRooms) return fail('The server is full. Please try again later.');
          const id = randomBytes(12).toString('hex');
          room = { id, host: ws.id, members: new Map(), media: null, playing: false, position: 0, updatedAt: now, revision: 0, chat: [] };
          rooms.set(id, room);
        }
        if (room.members.size >= 20) return fail('This room is full (20 people).');
        ws.room = room; clearTimeout(joinTimeout);
        room.members.set(ws.id, { id: ws.id, name, ws });
        send(ws, { type: 'joined', id: ws.id, room: room.id, chat: room.chat });
        return broadcast(room, snapshot(room));
      }
      const room = ws.room;
      if (!room) return fail('Join a room first.');
      if (msg.type === 'sync') return send(ws, snapshot(room));
      if (msg.type === 'chat') {
        const text = typeof msg.text === 'string' ? msg.text.trim() : '';
        if (!text || text.length > 500) return fail('Messages must be between 1 and 500 characters.');
        const entry = { type: 'chat', id: randomUUID(), name: room.members.get(ws.id).name, text, at: now };
        room.chat.push(entry); if (room.chat.length > 100) room.chat.shift();
        return broadcast(room, entry);
      }
      if (!['media', 'playback'].includes(msg.type)) return fail('Unknown message type.');
      if (room.host !== ws.id) return fail('Only the host can control playback.');
      if (msg.type === 'media') {
        const media = parseMedia(msg.url);
        if (!media) return fail('Use a YouTube link or an HTTPS MP4, WebM, or Ogg video link.');
        room.media = media; room.position = 0; room.playing = false;
      } else {
        if (!room.media || msg.revision !== room.revision) return fail('The video changed. Please try again.');
        if (typeof msg.playing !== 'boolean' || !Number.isFinite(msg.position) || msg.position < 0 || msg.position > MAX_POSITION) return fail('Invalid playback state.');
        room.position = msg.position; room.playing = msg.playing;
      }
      room.updatedAt = now;
      if (msg.type === 'media') room.revision++;
      broadcast(room, snapshot(room));
    });
    ws.on('close', () => {
      clearTimeout(joinTimeout);
      const room = ws.room; if (!room) return;
      room.members.delete(ws.id);
      if (!room.members.size) return rooms.delete(room.id);
      if (room.host === ws.id) room.host = room.members.keys().next().value;
      broadcast(room, snapshot(room));
    });
  });
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.alive) { ws.terminate(); continue; }
      ws.alive = false; ws.ping();
    }
  }, 30000);
  heartbeat.unref();
  return { server, rooms, async close() {
    clearInterval(heartbeat);
    for (const ws of wss.clients) ws.terminate();
    await new Promise(resolve => wss.close(resolve));
    await new Promise(resolve => server.close(resolve));
  } };
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const app = createApp();
  app.server.listen(Number(process.env.PORT || 3000), '0.0.0.0', () => console.log(`StreamWithMe listening on ${app.server.address().port}`));
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => { await app.close(); process.exit(0); });
}
