import { parseMedia } from './media.js';
const $ = id => document.getElementById(id);
let socket, joined = false, intentionalLeave = false, reconnectDelay = 1000, me, state, stateAt = 0;
let roomId = new URLSearchParams(location.hash.slice(1)).get('room') || '';
let player, mediaKey = '', playerReady = false, youtubePromise, noticeTimer;
let displayName = '';
try { displayName = sessionStorage.getItem('swm-name') || ''; } catch { /* Storage is optional. */ }
$('name').value = displayName;
if (roomId) { $('join-title').textContent = 'Your people saved you a seat'; $('join-button').textContent = 'Join room ↗'; $('join-hint').textContent = 'Choose a name to join this private watch room.'; }
function notice(text) { $('notice').textContent = text; $('notice').hidden = false; clearTimeout(noticeTimer); noticeTimer = setTimeout(() => $('notice').hidden = true, 7000); }
function send(message) { if (socket?.readyState === WebSocket.OPEN) { socket.send(JSON.stringify(message)); return true; } notice('Reconnecting. Please wait a moment.'); return false; }
function isHost() { return state?.host === me; }
function connected() { return joined && socket?.readyState === WebSocket.OPEN; }
function controls() {
  for (const id of ['media-url', 'load']) $(id).disabled = !connected() || !isHost();
  for (const id of ['play', 'seek']) $(id).disabled = !connected() || !isHost() || !playerReady;
  $('message').disabled = !connected();
  $('host-hint').textContent = isHost() ? 'You’re the host. Pick something good.' : 'Only the host can change the video.';
}
function connect() {
  socket = new WebSocket(`${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/socket`);
  socket.onopen = () => {
    reconnectDelay = 1000; $('connection').textContent = 'Connected'; $('join-button').disabled = false;
    if (joined) send({ type: 'join', room: roomId, name: displayName });
  };
  socket.onmessage = ({ data }) => {
    let msg; try { msg = JSON.parse(data); } catch { return; }
    if (msg.type === 'error') { notice(msg.message); return; }
    if (msg.type === 'joined') {
      joined = true; me = msg.id; roomId = msg.room;
      history.replaceState(null, '', `/#room=${roomId}`);
      $('lobby').hidden = true; $('room').hidden = false;
      $('messages').replaceChildren(); msg.chat.forEach(addChat);
    }
    if (msg.type === 'state') {
      state = msg; stateAt = performance.now();
      $('count').textContent = msg.members.length;
      $('members').replaceChildren(...msg.members.map(member => { const li = document.createElement('li'); li.textContent = `${member.name}${member.id === me ? ' (you)' : ''}${member.id === msg.host ? ' · host' : ''}`; return li; }));
      $('room-status').textContent = msg.media ? `${msg.playing ? 'Playing together' : 'Paused'} · ${isHost() ? 'You’re hosting' : 'Following the host'}` : 'Waiting for a video';
      $('play').textContent = msg.playing ? 'Pause' : 'Play';
      loadMedia(msg.media); applyState(); controls();
    }
    if (msg.type === 'chat') addChat(msg);
  };
  socket.onerror = () => { $('connection').textContent = 'Connection interrupted'; };
  socket.onclose = () => {
    $('connection').textContent = 'Reconnecting…'; $('join-button').disabled = true;
    // Stop local playback until we have a fresh authoritative room snapshot.
    if (playerReady) { if (state?.media.kind === 'youtube') player.pauseVideo(); else player.pause(); }
    controls();
    if (!intentionalLeave) setTimeout(connect, reconnectDelay);
    reconnectDelay = Math.min(reconnectDelay * 2, 15000);
  };
}
$('join-form').onsubmit = event => {
  event.preventDefault(); displayName = $('name').value.trim();
  if (!displayName) return;
  try { sessionStorage.setItem('swm-name', displayName); } catch { /* Storage is optional. */ }
  send({ type: 'join', name: displayName, room: roomId });
};
$('media-form').onsubmit = event => {
  event.preventDefault(); const url = $('media-url').value.trim();
  if (!parseMedia(url)) return notice('Use a YouTube link or an HTTPS MP4, WebM, or Ogg video link.');
  send({ type: 'media', url });
};
function addChat(msg) {
  const li = document.createElement('li'), name = document.createElement('strong');
  name.textContent = msg.name; li.append(name, document.createTextNode(msg.text));
  $('messages').append(li); while ($('messages').children.length > 100) $('messages').firstChild.remove();
  $('messages').scrollTop = $('messages').scrollHeight;
}
$('chat-form').onsubmit = event => { event.preventDefault(); const text = $('message').value.trim(); if (text && send({ type: 'chat', text })) $('message').value = ''; };
$('invite').onclick = async () => { try { await navigator.clipboard.writeText(location.href); notice('Invite link copied. Send it to your people.'); } catch { notice(`Copy the invite from your address bar: ${location.href}`); } };
$('leave').onclick = () => { intentionalLeave = true; socket.close(); location.replace('/'); };
function youtubeAPI() {
  if (!youtubePromise) youtubePromise = new Promise((resolve, reject) => {
    if (window.YT?.Player) return resolve();
    const timer = setTimeout(() => reject(Error('YouTube is taking too long to load. Check your connection or content blocker, then reload.')), 15000);
    window.onYouTubeIframeAPIReady = () => { clearTimeout(timer); resolve(); };
    const script = document.createElement('script'); script.src = 'https://www.youtube.com/iframe_api';
    script.onerror = () => { clearTimeout(timer); reject(Error('YouTube could not load. Check your connection or content blocker, then reload.')); };
    document.head.append(script);
  });
  return youtubePromise;
}
async function loadMedia(media) {
  const key = media ? JSON.stringify(media) + state.revision : '';
  if (key === mediaKey) return;
  mediaKey = key; playerReady = false;
  if (player?.destroy) player.destroy(); else if (player) { player.pause(); player.removeAttribute('src'); player.load(); }
  player = null; $('player').replaceChildren(); $('empty-player').hidden = !!media; $('enable-playback').hidden = true;
  if (!media) return;
  $('media-url').value = media.url;
  if (media.kind === 'youtube') {
    try {
      await youtubeAPI(); if (key !== mediaKey) return;
      const mount = document.createElement('div'); $('player').append(mount);
      player = new window.YT.Player(mount, {
        host: 'https://www.youtube-nocookie.com', videoId: media.id,
        playerVars: { controls: 0, disablekb: 1, playsinline: 1, origin: location.origin },
        events: {
          onReady: () => { if (key !== mediaKey) return; playerReady = true; player.setVolume(Number($('volume').value)); applyState(true); controls(); },
          onAutoplayBlocked: () => { $('enable-playback').hidden = false; },
          onError: () => notice('YouTube cannot play this video here. It may be private, restricted, or have embedding disabled. Try another link.'),
          onStateChange: event => { if (event.data === 0 && isHost()) command(false, currentPosition()); },
        },
      });
    } catch (error) { notice(error.message); }
  } else {
    player = document.createElement('video'); player.playsInline = true; player.preload = 'metadata';
    player.volume = Number($('volume').value) / 100;
    player.onloadedmetadata = () => { playerReady = true; applyState(true); controls(); };
    player.onerror = () => notice('This video could not load. Check that the HTTPS link is public and uses a browser-supported format.');
    player.onended = () => { if (isHost()) command(false, currentPosition()); };
    player.src = media.url; $('player').append(player);
  }
}
function currentPosition() { return playerReady ? (state.media.kind === 'youtube' ? player.getCurrentTime() : player.currentTime) || 0 : 0; }
function duration() { return playerReady ? (state.media.kind === 'youtube' ? player.getDuration() : player.duration) || 0 : 0; }
function targetPosition() { return state.position + (state.playing ? (performance.now() - stateAt) / 1000 : 0); }
function applyState(force = false) {
  if (!playerReady || !connected()) return;
  const target = targetPosition(), youtube = state.media.kind === 'youtube';
  if (force || Math.abs(currentPosition() - target) > 1.2) {
    if (youtube) player.seekTo(target, true); else player.currentTime = target;
  }
  if (state.playing) {
    if (youtube) player.playVideo();
    else player.play().then(() => $('enable-playback').hidden = true).catch(() => $('enable-playback').hidden = false);
  } else if (youtube) player.pauseVideo(); else player.pause();
}
function command(playing, position) { send({ type: 'playback', playing, position, revision: state.revision }); }
$('play').onclick = () => command(!state.playing, currentPosition());
$('seek').onchange = () => command(state.playing, Number($('seek').value));
$('volume').oninput = () => { if (!playerReady) return; if (state.media.kind === 'youtube') player.setVolume(Number($('volume').value)); else player.volume = Number($('volume').value) / 100; };
$('fullscreen').onclick = async () => { try { await document.querySelector('.screen').requestFullscreen(); } catch { notice('Full screen is unavailable in this browser.'); } };
$('resync').onclick = () => { send({ type: 'sync' }); applyState(true); };
$('enable-playback').onclick = () => { applyState(true); $('enable-playback').hidden = true; };
function formatTime(seconds) { if (!Number.isFinite(seconds)) return 'LIVE'; return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`; }
setInterval(() => {
  if (!playerReady) return;
  const length = duration(); $('seek').max = Number.isFinite(length) ? length : 0;
  if (document.activeElement !== $('seek')) $('seek').value = currentPosition();
  $('time').textContent = `${formatTime(currentPosition())} / ${formatTime(length)}`;
}, 500);
setInterval(() => { if (connected()) send({ type: 'sync' }); }, 3000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && connected()) send({ type: 'sync' }); });
connect();
