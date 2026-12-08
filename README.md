# StreamWithMe

A watch-together app for YouTube and direct HTTPS video links. Create a private room, share the invite, and watch with friends while chatting.

## Run locally

Use **Node.js 24 LTS** (see `.nvmrc`).

```sh
npm ci
npm start
```

Open http://localhost:3000. Set `PORT` to change the listening port. `npm run dev` restarts the server when files change.

1. Enter a display name and create a room.
2. Copy the invite link and send it to friends (up to 20 people per room).
3. The host loads a YouTube URL or an HTTPS `.mp4`, `.webm`, or `.ogg` link, then uses the shared play/pause and seek controls.
4. Guests follow the host’s timeline, including when joining after playback starts. Volume stays local. Use **Sync me** to rejoin the timeline; if the browser blocks autoplay, click **Enable playback on this device**.

YouTube embedding restrictions, sign-in requirements, regional availability, and ads can affect individual playback. Direct videos must be publicly playable by each viewer’s browser. No videos are uploaded or proxied by this server. Netflix, Disney+, and other subscription services are **not supported**: syncing their authenticated players requires a separate browser extension and each viewer’s own subscription. Live streams are not a supported synchronization target.

## Rooms and reliability

The server owns the room timeline. Only the host can change videos or playback. Clients refresh state every three seconds and correct drift over 1.2 seconds. This is casual watch-party synchronization, not frame-accurate playback; network latency, buffering, and service ads can cause temporary differences.

If the host leaves or disconnects, hosting passes to the next connected viewer. Connections retry automatically; a reconnecting viewer rejoins as a new participant and may no longer be host. **Rooms and their last 100 chat messages live only in memory.** Empty rooms are deleted immediately; restarting the server ends every room. When a room has ended, use the StreamWithMe home link to create another.

Invites contain a random 96-bit room identifier in the URL fragment. Anyone with the link can join: this is a bearer invitation, not account authentication. Display names are unverified. Chat is rendered as text, with 500-character limits and no persistent logging by the app. Direct video URLs, including any signed query parameters, are shared with everyone in that room; avoid using links you do not intend to share.

## Deployment

Run `npm ci --omit=dev` and `npm start` on a Node 24 host. Put it behind HTTPS with WebSocket upgrade forwarding for `/socket`, preserve the public `Host` header, and allow long-lived connections. HTTP and WebSocket share one port; clients choose `wss:` automatically over HTTPS. `/healthz` is the health endpoint.

Use **one server instance**. Multiple replicas need shared room storage and pub/sub first. Default in-process limits are 500 rooms, 1,000 connections, and 20 viewers per room. Messages are limited to 8 KiB with per-connection rate limits, heartbeat cleanup, and slow-client termination. For a public launch, add ingress-level connection/IP rate limits and monitoring. The current app provides no accounts, moderation dashboard, persistent rooms, or recovery across server restarts.

Static serving uses an explicit asset allowlist; source files and `node_modules` are never served. The app sets a Content Security Policy, rejects cross-origin browser WebSocket upgrades, validates messages on the server, and disables WebSocket compression. YouTube’s iframe API is the only externally loaded script.

## Verification and maintenance

```sh
npm run check
npm test
npm audit --audit-level=moderate
npx playwright install chromium
npm run test:browser
```

The browser check launches its own server and two viewers with a generated local WebM fixture (no external video service required). Set `CHROMIUM_PATH` to use an existing Chromium executable. It checks playback drift, play/pause/seek, chat escaping, joining mid-video, host handoff, and mobile overflow. Live YouTube playback still needs a manual check on an unrestricted network.

Tests cover URL validation, static-file boundaries, security headers, room isolation, late joins, chat history, host-only controls, host transfer, stale commands, invalid payloads, foreign origins, and rate limits. GitHub Actions runs these checks on pushes and pull requests. Dependabot checks npm dependencies and GitHub Actions weekly.

The 2.0 modernization replaces the original localhost-only chat broadcaster and static YouTube embed. It removes checked-in dependencies, jQuery, Brython, Video.js, Express, and the bundled npm CLI dependency. Install from the lockfile rather than committing `node_modules`.

The browser fixture is a generated 60-second solid-color video (no third-party content). To regenerate it with FFmpeg:

```sh
ffmpeg -f lavfi -i color=c=0x29213f:s=640x360:r=24 -t 60 -c:v libvpx-vp9 -an scripts/fixtures/video.webm
```
