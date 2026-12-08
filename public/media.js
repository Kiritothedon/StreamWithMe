export function parseMedia(value) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null;
    const host = url.hostname.toLowerCase();
    let id;
    if (host === 'youtu.be') id = url.pathname.slice(1);
    else if (['youtube.com', 'www.youtube.com', 'm.youtube.com', 'www.youtube-nocookie.com'].includes(host)) {
      id = url.pathname === '/watch' ? url.searchParams.get('v') : /^\/(?:embed|shorts|live)\/([^/]+)$/.exec(url.pathname)?.[1];
    }
    if (id && /^[\w-]{11}$/.test(id)) return { kind: 'youtube', id, url: `https://www.youtube.com/watch?v=${id}` };
    if (url.protocol === 'https:' && /\.(mp4|webm|ogg)$/i.test(url.pathname)) return { kind: 'video', url: url.href };
  } catch { /* Invalid URLs are user input. */ }
  return null;
}
