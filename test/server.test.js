import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import { createApp } from '../server.js';
import { parseMedia } from '../public/media.js';

async function fixture(t) {
  const app = createApp(); app.server.listen(0, '127.0.0.1');
  await new Promise(resolve => app.server.once('listening', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  t.after(() => app.close());
  async function client() {
    const ws = new WebSocket(base.replace('http:', 'ws:') + '/socket');
    const queue = [], waiters = [];
    ws.on('message', raw => {
      const message = JSON.parse(raw);
      const index = waiters.findIndex(waiter => waiter.type === message.type);
      if (index >= 0) waiters.splice(index, 1)[0].resolve(message); else queue.push(message);
    });
    await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
    return { ws, queue, send: message => ws.send(JSON.stringify(message)), next(type) {
      const index = queue.findIndex(message => message.type === type);
      if (index >= 0) return Promise.resolve(queue.splice(index, 1)[0]);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error(`Timed out waiting for ${type}`)), 2000);
        waiters.push({ type, resolve: message => { clearTimeout(timer); resolve(message); } });
      });
    }, async join(room, name = 'Viewer') { this.send({ type: 'join', room, name }); return this.next('joined'); } };
  }
  return { ...app, base, client };
}

test('media URLs use exact trusted YouTube hosts and supported public video schemes', () => {
  for (const url of ['https://youtu.be/dQw4w9WgXcQ', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'https://youtube.com/shorts/dQw4w9WgXcQ']) assert.equal(parseMedia(url).id, 'dQw4w9WgXcQ');
  assert.equal(parseMedia('https://example.com/movie.mp4?token=123').kind, 'video');
  for (const url of ['javascript:alert(1)', 'https://youtube.com.evil.test/watch?v=dQw4w9WgXcQ', 'https://example.com', 'http://example.com/v.mp4', 'https://user:secret@example.com/v.mp4', null, {}]) assert.equal(parseMedia(url), null);
});

test('serves app and health with security headers without exposing source or dependencies', async t => {
  const { base } = await fixture(t);
  const response = await fetch(base); assert.equal(response.status, 200);
  assert.match(await response.text(), /StreamWithMe/);
  assert.match(response.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  for (const path of ['/server.js', '/package.json', '/node_modules/ws/package.json', '/.git/config']) assert.equal((await fetch(base + path)).status, 404);
  assert.deepEqual(await (await fetch(base + '/healthz')).json(), { ok: true });
  assert.equal((await fetch(base, { method: 'POST' })).status, 405);
});

test('late joiners receive authoritative playback, chat history, and host transfer', async t => {
  const { client, rooms } = await fixture(t);
  const host = await client(); const h = await host.join('', 'Host'); await host.next('state');
  host.send({ type: 'media', url: 'https://example.com/movie.mp4' });
  const loaded = await host.next('state'); assert.equal(loaded.revision, 1);
  host.send({ type: 'playback', position: 42, playing: true, revision: 1 });
  assert.equal((await host.next('state')).playing, true);
  host.send({ type: 'chat', text: '<img src=x onerror=alert(1)>' }); await host.next('chat');
  const guest = await client(); const g = await guest.join(h.room, 'Guest');
  assert.equal(g.chat[0].text, '<img src=x onerror=alert(1)>');
  const joinedState = await guest.next('state'); await host.next('state');
  assert.equal(joinedState.host, h.id); assert.ok(joinedState.position >= 42); assert.equal(joinedState.members.length, 2);
  guest.send({ type: 'playback', position: 0, playing: false, revision: 1 });
  assert.match((await guest.next('error')).message, /Only the host/);
  host.ws.close(); const promoted = await guest.next('state'); assert.equal(promoted.host, g.id);
  guest.send({ type: 'playback', position: 50, playing: false, revision: 1 });
  assert.equal((await guest.next('state')).position, 50);
  guest.ws.close(); await new Promise(resolve => guest.ws.once('close', resolve));
  // A close frame is acknowledged before the server finishes its close handler.
  await new Promise(resolve => setTimeout(resolve, 20)); assert.equal(rooms.size, 0);
});

test('rooms isolate messages and reject invalid, stale, and oversized content', async t => {
  const { client } = await fixture(t);
  const a = await client(), b = await client();
  const first = await a.join(); await a.next('state');
  const second = await b.join(); await b.next('state'); assert.notEqual(first.room, second.room);
  a.send({ type: 'chat', text: 'Room A only' }); await a.next('chat');
  b.send({ type: 'sync' }); await b.next('state'); assert.equal(b.queue.some(msg => msg.type === 'chat'), false);
  a.ws.send('broken JSON'); assert.match((await a.next('error')).message, /JSON/);
  a.send({ type: 'chat', text: 'x'.repeat(501) }); assert.match((await a.next('error')).message, /500/);
  a.send({ type: 'media', url: 'https://example.com/video.mp4' }); await a.next('state');
  a.send({ type: 'playback', revision: 0, playing: true, position: 1 }); assert.match((await a.next('error')).message, /video changed/);
  a.send({ type: 'playback', revision: 1, playing: true, position: -1 }); assert.match((await a.next('error')).message, /Invalid/);
  a.send({ type: 'join', room: second.room }); assert.match((await a.next('error')).message, /Already joined/);
  const c = await client(); c.send({ type: 'join', room: 'bad', name: 'Name' }); assert.match((await c.next('error')).message, /ended/);
});

test('rejects foreign browser origins and non-protocol upgrade paths', async t => {
  const { base } = await fixture(t);
  for (const [path, origin] of [['/socket', 'https://evil.example'], ['/other', base]]) {
    const ws = new WebSocket(base.replace('http:', 'ws:') + path, { origin });
    const error = await new Promise(resolve => ws.once('error', resolve));
    assert.match(error.message, /403/);
  }
});

test('limits abusive message rates', async t => {
  const { client } = await fixture(t); const c = await client(); await c.join();
  const closed = new Promise(resolve => c.ws.once('close', resolve));
  for (let i = 0; i < 60; i++) c.send({ type: 'sync' });
  assert.equal(await closed, 1008);
});
