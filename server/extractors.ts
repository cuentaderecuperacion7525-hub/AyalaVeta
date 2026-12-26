import dns from 'node:dns/promises';
import net from 'node:net';

export interface ExtractOptions {
  downloadMode: 'auto' | 'audio' | 'mute';
  videoQuality: string;
  filenameStyle: string;
}

export interface ExtractedMediaItem {
  type: 'video' | 'audio' | 'photo';
  url: string;
  thumb?: string;
  filename: string;
  referer?: string;
}

export interface ExtractionResult {
  ok: true;
  engine: string;
  status: 'tunnel' | 'picker';
  title?: string;
  author?: string;
  thumbnail?: string | null;
  primary?: ExtractedMediaItem;
  audio?: ExtractedMediaItem;
  picker?: ExtractedMediaItem[];
}

export interface ExtractionFailure {
  ok: false;
  code: string;
  error: string;
}

const MOBILE_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';

// ── Security helpers: SSRF & filename sanitization ────────────────────────────

export function isPrivateIp(address: string): boolean {
  const ip = address.replace(/^\[|\]$/g, '').toLowerCase();

  if (ip.startsWith('::ffff:')) {
    const v4 = ip.slice(7);
    if (net.isIPv4(v4)) return isPrivateIp(v4);
  }

  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }

  if (net.isIPv6(ip)) {
    if (ip === '::' || ip === '::1') return true;
    if (ip.startsWith('fc') || ip.startsWith('fd')) return true;
    if (ip.startsWith('fe8') || ip.startsWith('fe9') || ip.startsWith('fea') || ip.startsWith('feb')) {
      return true;
    }
    return false;
  }

  return true;
}

export async function assertSafePublicUrl(rawUrl: string): Promise<URL> {
  if (typeof rawUrl !== 'string' || rawUrl.length > 2048) {
    throw new Error('La URL no es válida o supera la longitud permitida.');
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('El formato del enlace no es válido.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Solo se permiten enlaces http o https.');
  }

  if (parsed.username || parsed.password) {
    throw new Error('No se permiten enlaces con credenciales embebidas.');
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    throw new Error('No se permiten direcciones locales o privadas.');
  }

  if (net.isIP(host)) {
    if (isPrivateIp(host)) {
      throw new Error('No se permiten direcciones IP privadas o reservadas.');
    }
    return parsed;
  }

  try {
    const records = await dns.lookup(host, {all: true});
    if (!records.length || records.some((r) => isPrivateIp(r.address))) {
      throw new Error('El destino resuelve a una red privada no permitida.');
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('privada')) {
      throw err;
    }
    throw new Error('No se pudo resolver el dominio del enlace.');
  }

  return parsed;
}

export function sanitizeHttpUrl(candidate: unknown): string | undefined {
  if (typeof candidate !== 'string') return undefined;
  try {
    const u = new URL(candidate);
    if (u.protocol === 'https:' || u.protocol === 'http:') {
      return u.toString();
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export function sanitizeFilename(raw: string, ext: string): string {
  const cleanExt = ext.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'mp4';
  const base = raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\w\s.-]+/g, ' ')
    .replace(/\s+/g, '_')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 64);
  return `${base || 'veta_archivo'}.${cleanExt}`;
}

function guessExtension(urlStr: string, fallback: string): string {
  try {
    const pathname = new URL(urlStr).pathname.toLowerCase();
    const m = pathname.match(/\.(mp4|webm|mov|m4v|mp3|m4a|ogg|opus|wav|jpg|jpeg|png|webp|gif)$/);
    return m ? m[1] : fallback;
  } catch {
    return fallback;
  }
}

function isDirectMediaExtension(parsed: URL): 'video' | 'audio' | 'photo' | null {
  const p = parsed.pathname.toLowerCase();
  if (/\.(mp4|webm|mov|m4v)$/.test(p)) return 'video';
  if (/\.(mp3|m4a|ogg|opus|wav|flac)$/.test(p)) return 'audio';
  if (/\.(jpg|jpeg|png|webp|gif)$/.test(p)) return 'photo';
  return null;
}

// ── Extractor 1: Direct Media Links ──────────────────────────────────────────

async function tryDirectMedia(parsed: URL): Promise<ExtractionResult | null> {
  const extType = isDirectMediaExtension(parsed);
  if (extType) {
    const ext = guessExtension(parsed.toString(), extType === 'audio' ? 'mp3' : extType === 'photo' ? 'jpg' : 'mp4');
    const name = decodeURIComponent(parsed.pathname.split('/').pop() || 'archivo').replace(/\.[^.]+$/, '');
    return {
      ok: true,
      engine: 'direct',
      status: 'tunnel',
      title: name || 'Archivo multimedia',
      author: parsed.hostname.replace(/^www\./, ''),
      thumbnail: extType === 'photo' ? parsed.toString() : null,
      primary: {
        type: extType,
        url: parsed.toString(),
        filename: sanitizeFilename(name, ext),
      },
    };
  }

  try {
    const head = await fetch(parsed.toString(), {
      method: 'HEAD',
      headers: {'User-Agent': MOBILE_UA},
      redirect: 'manual',
      signal: AbortSignal.timeout(3500),
    });
    const ct = (head.headers.get('content-type') || '').toLowerCase();
    if (ct.startsWith('video/') || ct.startsWith('audio/') || ct.startsWith('image/')) {
      const kind = ct.startsWith('audio/') ? 'audio' : ct.startsWith('image/') ? 'photo' : 'video';
      const fallbackExt = kind === 'audio' ? 'mp3' : kind === 'photo' ? 'jpg' : 'mp4';
      const sub = ct.split('/')[1]?.split(';')[0] || fallbackExt;
      const ext = sub === 'mpeg' ? 'mp3' : sub === 'jpeg' ? 'jpg' : sub.slice(0, 4);
      const baseName = decodeURIComponent(parsed.pathname.split('/').filter(Boolean).pop() || 'veta_media');
      return {
        ok: true,
        engine: 'direct',
        status: 'tunnel',
        title: baseName,
        author: parsed.hostname.replace(/^www\./, ''),
        thumbnail: kind === 'photo' ? parsed.toString() : null,
        primary: {
          type: kind,
          url: parsed.toString(),
          filename: sanitizeFilename(baseName, ext),
        },
      };
    }
  } catch {
    // Not a direct media file or HEAD blocked; fall through
  }

  return null;
}

// ── Extractor 2: TikTok (via TikWM public API, zero key) ─────────────────────

async function tryTikTok(parsed: URL, opts: ExtractOptions): Promise<ExtractionResult | ExtractionFailure | null> {
  const host = parsed.hostname.toLowerCase().replace(/^www\.|^m\./, '');
  if (!['tiktok.com', 'vm.tiktok.com', 'vt.tiktok.com'].includes(host)) return null;

  try {
    const apiUrl = `https://www.tikwm.com/api/?url=${encodeURIComponent(parsed.toString())}&hd=1`;
    const res = await fetch(apiUrl, {
      headers: {Accept: 'application/json', 'User-Agent': MOBILE_UA},
      signal: AbortSignal.timeout(10_000),
    });
    const json = (await res.json().catch(() => null)) as {
      code?: number;
      msg?: string;
      data?: {
        id?: string;
        title?: string;
        cover?: string;
        play?: string;
        hdplay?: string;
        wmplay?: string;
        music?: string;
        images?: string[];
        author?: {nickname?: string; unique_id?: string};
      };
    } | null;

    if (!json || json.code !== 0 || !json.data) {
      return {
        ok: false,
        code: 'tiktok_unavailable',
        error: 'No se pudo obtener este video de TikTok. Verifica que sea público y el enlace esté completo.',
      };
    }

    const d = json.data;
    const title = (d.title || `tiktok_${d.id || 'video'}`).trim();
    const author = d.author?.nickname || d.author?.unique_id || 'TikTok';
    const thumb = sanitizeHttpUrl(d.cover) || null;
    const audioUrl = sanitizeHttpUrl(d.music);

    // Slideshow photos
    if (Array.isArray(d.images) && d.images.length > 0 && opts.downloadMode !== 'audio') {
      const picker: ExtractedMediaItem[] = d.images
        .map((img, i): ExtractedMediaItem | null => {
          const safe = sanitizeHttpUrl(img);
          if (!safe) return null;
          return {
            type: 'photo',
            url: safe,
            thumb: safe,
            filename: sanitizeFilename(`${title}_${i + 1}`, guessExtension(safe, 'jpg')),
          };
        })
        .filter((x): x is ExtractedMediaItem => x !== null);

      if (picker.length > 0) {
        return {
          ok: true,
          engine: 'tiktok',
          status: 'picker',
          title,
          author,
          thumbnail: thumb,
          picker,
          audio: audioUrl
            ? {
                type: 'audio',
                url: audioUrl,
                filename: sanitizeFilename(title, 'mp3'),
              }
            : undefined,
        };
      }
    }

    // Audio-only mode
    if (opts.downloadMode === 'audio') {
      if (!audioUrl) {
        return {
          ok: false,
          code: 'tiktok_no_audio',
          error: 'Esta publicación de TikTok no incluye pista de audio separada.',
        };
      }
      return {
        ok: true,
        engine: 'tiktok',
        status: 'tunnel',
        title,
        author,
        thumbnail: thumb,
        primary: {
          type: 'audio',
          url: audioUrl,
          filename: sanitizeFilename(title, 'mp3'),
        },
      };
    }

    const preferHd = ['max', '2160', '1440', '1080', '720'].includes(opts.videoQuality);
    const videoUrl = sanitizeHttpUrl(preferHd ? d.hdplay || d.play || d.wmplay : d.play || d.hdplay || d.wmplay);
    if (!videoUrl) {
      return {
        ok: false,
        code: 'tiktok_no_video',
        error: 'No se encontró un archivo de video descargable en este enlace de TikTok.',
      };
    }

    return {
      ok: true,
      engine: 'tiktok',
      status: 'tunnel',
      title,
      author,
      thumbnail: thumb,
      primary: {
        type: 'video',
        url: videoUrl,
        filename: sanitizeFilename(title, 'mp4'),
      },
      audio: audioUrl
        ? {
            type: 'audio',
            url: audioUrl,
            filename: sanitizeFilename(title, 'mp3'),
          }
        : undefined,
    };
  } catch {
    return {
      ok: false,
      code: 'tiktok_network',
      error: 'No se pudo conectar con TikTok en este momento. Inténtalo de nuevo en unos segundos.',
    };
  }
}

// ── Extractor 3: X / Twitter (via FxTwitter public API, zero key) ────────────

async function tryTwitter(parsed: URL, opts: ExtractOptions): Promise<ExtractionResult | ExtractionFailure | null> {
  const host = parsed.hostname.toLowerCase().replace(/^www\.|^mobile\./, '');
  if (!['x.com', 'twitter.com', 'fxtwitter.com', 'vxtwitter.com', 'fixupx.com'].includes(host)) {
    return null;
  }

  const match = parsed.pathname.match(/\/([^/]+)\/status\/(\d+)/);
  if (!match) return null;
  const [, handle, id] = match;

  try {
    const apiUrl = `https://api.fxtwitter.com/${encodeURIComponent(handle)}/status/${encodeURIComponent(id)}`;
    const res = await fetch(apiUrl, {
      headers: {Accept: 'application/json', 'User-Agent': 'VetaMobileApp/1.1'},
      signal: AbortSignal.timeout(9000),
    });
    const json = (await res.json().catch(() => null)) as {
      code?: number;
      tweet?: {
        text?: string;
        author?: {name?: string; screen_name?: string};
        media?: {
          all?: Array<{
            type?: string;
            url?: string;
            thumbnail_url?: string;
            width?: number;
            height?: number;
            variants?: Array<{url?: string; content_type?: string; bitrate?: number}>;
          }>;
          videos?: Array<{
            url?: string;
            thumbnail_url?: string;
            variants?: Array<{url?: string; content_type?: string; bitrate?: number}>;
          }>;
          photos?: Array<{url?: string}>;
        };
      };
    } | null;

    if (!json || json.code !== 200 || !json.tweet) {
      return {
        ok: false,
        code: 'x_unavailable',
        error: 'No se pudo obtener esta publicación de X. Asegúrate de que sea pública.',
      };
    }

    const tweet = json.tweet;
    const author = tweet.author?.name || tweet.author?.screen_name || 'X';
    const title = (tweet.text || `x_${id}`).replace(/\s+/g, ' ').trim().slice(0, 72);
    const videos = tweet.media?.videos || [];
    const photos = tweet.media?.photos || [];

    const pickVideoUrl = (v: {
      url?: string;
      variants?: Array<{url?: string; content_type?: string; bitrate?: number}>;
    }): string | undefined => {
      const mp4s = (v.variants || [])
        .filter((vr) => vr.content_type === 'video/mp4' && sanitizeHttpUrl(vr.url))
        .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));

      if (mp4s.length > 0) {
        if (['360', '480'].includes(opts.videoQuality)) {
          return sanitizeHttpUrl(mp4s[mp4s.length - 1].url);
        }
        return sanitizeHttpUrl(mp4s[0].url);
      }
      return sanitizeHttpUrl(v.url);
    };

    if (videos.length === 1 && photos.length === 0) {
      const url = pickVideoUrl(videos[0]);
      if (url) {
        return {
          ok: true,
          engine: 'x',
          status: 'tunnel',
          title,
          author,
          thumbnail: sanitizeHttpUrl(videos[0].thumbnail_url) || null,
          primary: {
            type: 'video',
            url,
            filename: sanitizeFilename(title, 'mp4'),
          },
        };
      }
    }

    const picker: ExtractedMediaItem[] = [];
    videos.forEach((v, idx) => {
      const url = pickVideoUrl(v);
      if (url) {
        picker.push({
          type: 'video',
          url,
          thumb: sanitizeHttpUrl(v.thumbnail_url),
          filename: sanitizeFilename(`${title}_${idx + 1}`, 'mp4'),
        });
      }
    });
    photos.forEach((p, idx) => {
      const url = sanitizeHttpUrl(p.url);
      if (url) {
        picker.push({
          type: 'photo',
          url,
          thumb: url,
          filename: sanitizeFilename(`${title}_${idx + 1}`, guessExtension(url, 'jpg')),
        });
      }
    });

    if (picker.length === 1) {
      return {
        ok: true,
        engine: 'x',
        status: 'tunnel',
        title,
        author,
        thumbnail: picker[0].thumb || null,
        primary: picker[0],
      };
    }

    if (picker.length > 1) {
      return {
        ok: true,
        engine: 'x',
        status: 'picker',
        title,
        author,
        thumbnail: picker[0].thumb || null,
        picker,
      };
    }

    return {
      ok: false,
      code: 'x_no_media',
      error: 'Esta publicación de X no contiene videos ni imágenes descargables.',
    };
  } catch {
    return {
      ok: false,
      code: 'x_network',
      error: 'No se pudo conectar para obtener el video de X en este momento.',
    };
  }
}

// ── Extractor 4: Bluesky (public AT Protocol API, zero key) ──────────────────

async function tryBluesky(parsed: URL): Promise<ExtractionResult | ExtractionFailure | null> {
  const host = parsed.hostname.toLowerCase();
  if (host !== 'bsky.app') return null;

  const match = parsed.pathname.match(/\/profile\/([^/]+)\/post\/([^/?#]+)/);
  if (!match) return null;
  const [, actor, rkey] = match;

  try {
    const uri = `at://${actor}/app.bsky.feed.post/${rkey}`;
    const apiUrl = `https://public.api.bsky.app/xrpc/app.bsky.feed.getPostThread?uri=${encodeURIComponent(uri)}&depth=0`;
    const res = await fetch(apiUrl, {
      headers: {Accept: 'application/json'},
      signal: AbortSignal.timeout(8000),
    });
    const data = (await res.json().catch(() => null)) as {
      thread?: {
        post?: {
          author?: {displayName?: string; handle?: string};
          record?: {text?: string};
          embed?: {
            images?: Array<{fullsize?: string; thumb?: string}>;
            playlist?: string;
            thumbnail?: string;
            media?: {
              images?: Array<{fullsize?: string; thumb?: string}>;
              playlist?: string;
              thumbnail?: string;
            };
          };
        };
      };
    } | null;

    const post = data?.thread?.post;
    if (!post) return null;

    const author = post.author?.displayName || post.author?.handle || 'Bluesky';
    const title = (post.record?.text || `bluesky_${rkey}`).replace(/\s+/g, ' ').trim().slice(0, 72);
    const embed = post.embed;
    const images = embed?.images || embed?.media?.images || [];
    const playlist = sanitizeHttpUrl(embed?.playlist || embed?.media?.playlist);
    const thumb = sanitizeHttpUrl(embed?.thumbnail || embed?.media?.thumbnail) || null;

    if (images.length > 0) {
      const picker: ExtractedMediaItem[] = images
        .map((img, i): ExtractedMediaItem | null => {
          const url = sanitizeHttpUrl(img.fullsize || img.thumb);
          if (!url) return null;
          return {
            type: 'photo',
            url,
            thumb: sanitizeHttpUrl(img.thumb) || url,
            filename: sanitizeFilename(`${title}_${i + 1}`, 'jpg'),
          };
        })
        .filter((x): x is ExtractedMediaItem => x !== null);

      if (picker.length === 1) {
        return {
          ok: true,
          engine: 'bluesky',
          status: 'tunnel',
          title,
          author,
          thumbnail: picker[0].thumb || null,
          primary: picker[0],
        };
      }
      if (picker.length > 1) {
        return {
          ok: true,
          engine: 'bluesky',
          status: 'picker',
          title,
          author,
          thumbnail: picker[0].thumb || null,
          picker,
        };
      }
    }

    if (playlist) {
      return {
        ok: true,
        engine: 'bluesky',
        status: 'tunnel',
        title,
        author,
        thumbnail: thumb,
        primary: {
          type: 'video',
          url: playlist,
          filename: sanitizeFilename(title, 'mp4'),
          referer: 'https://bsky.app',
        },
      };
    }

    if (thumb) {
      return {
        ok: true,
        engine: 'bluesky',
        status: 'tunnel',
        title,
        author,
        thumbnail: thumb,
        primary: {type: 'photo', url: thumb, filename: sanitizeFilename(title, 'jpg')},
      };
    }

    return null;
  } catch {
    return null;
  }
}

// ── Extractor 5: Generic HTML / Open Graph video & audio tags ────────────────

function extractMetaContent(html: string, key: string): string | undefined {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re1 = new RegExp(`<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']+)["']`, 'i');
  const re2 = new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${escaped}["']`, 'i');
  const m = html.match(re1) || html.match(re2);
  if (!m?.[1]) return undefined;
  return m[1].replace(/&amp;/g, '&').trim();
}

async function tryGenericOpenGraph(parsed: URL): Promise<ExtractionResult | null> {
  try {
    const res = await fetch(parsed.toString(), {
      headers: {
        'User-Agent': MOBILE_UA,
        Accept: 'text/html,application/xhtml+xml',
      },
      redirect: 'manual',
      signal: AbortSignal.timeout(6500),
    });

    if (!res.ok) return null;
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (!ct.includes('text/html') && !ct.includes('application/xhtml')) return null;

    const reader = res.body?.getReader();
    if (!reader) return null;

    const chunks: Uint8Array[] = [];
    let total = 0;
    const maxBytes = 600_000;
    while (total < maxBytes) {
      const {done, value} = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.byteLength;
    }
    reader.cancel().catch(() => {});

    const html = Buffer.concat(chunks).toString('utf8');
    const title =
      extractMetaContent(html, 'og:title') ||
      extractMetaContent(html, 'twitter:title') ||
      html.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1]?.trim() ||
      parsed.hostname.replace(/^www\./, '');
    const thumb = sanitizeHttpUrl(
      extractMetaContent(html, 'og:image') || extractMetaContent(html, 'twitter:image'),
    ) || null;

    const candidates: Array<{raw: string; type: 'video' | 'audio'}> = [];
    const ogVideoSecure = extractMetaContent(html, 'og:video:secure_url');
    const ogVideo = extractMetaContent(html, 'og:video');
    const ogVideoUrl = extractMetaContent(html, 'og:video:url');
    const twitterStream = extractMetaContent(html, 'twitter:player:stream');
    const ogAudio = extractMetaContent(html, 'og:audio');

    [ogVideoSecure, ogVideo, ogVideoUrl, twitterStream].forEach((c) => {
      if (c && /\.(mp4|webm|mov|m4v)(\?|$)/i.test(c)) {
        candidates.push({raw: c, type: 'video'});
      }
    });
    if (ogAudio && /\.(mp3|m4a|ogg|wav)(\?|$)/i.test(ogAudio)) {
      candidates.push({raw: ogAudio, type: 'audio'});
    }

    const tagMatches = html.matchAll(/<(?:video|source|audio)[^>]+src=["']([^"']+)["']/gi);
    for (const m of tagMatches) {
      const src = m[1].replace(/&amp;/g, '&').trim();
      if (/^https?:\/\//i.test(src) || src.startsWith('/')) {
        const resolved = src.startsWith('/') ? new URL(src, parsed.origin).toString() : src;
        if (/\.(mp4|webm|mov|m4v)(\?|$)/i.test(resolved)) {
          candidates.push({raw: resolved, type: 'video'});
        } else if (/\.(mp3|m4a|ogg|wav)(\?|$)/i.test(resolved)) {
          candidates.push({raw: resolved, type: 'audio'});
        }
      }
    }

    const first = candidates.find((c) => sanitizeHttpUrl(c.raw));
    if (!first) return null;

    const safeUrl = sanitizeHttpUrl(first.raw)!;
    const ext = guessExtension(safeUrl, first.type === 'audio' ? 'mp3' : 'mp4');
    return {
      ok: true,
      engine: 'webpage',
      status: 'tunnel',
      title: title.slice(0, 80),
      author: parsed.hostname.replace(/^www\./, ''),
      thumbnail: thumb,
      primary: {
        type: first.type,
        url: safeUrl,
        filename: sanitizeFilename(title, ext),
        referer: parsed.origin,
      },
    };
  } catch {
    return null;
  }
}

// ── Helpers for HTML decoding & safe redirect resolution ─────────────────────

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#0?39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_m, code) => String.fromCodePoint(Number(code)));
}

function unescapeJsonString(raw: string): string {
  try {
    return JSON.parse(`"${raw}"`) as string;
  } catch {
    return raw.replace(/\\\//g, '/').replace(/\\u0025/g, '%').replace(/\\u0026/g, '&');
  }
}

async function resolveSafeRedirects(startUrl: string, ua: string, maxHops = 4): Promise<URL> {
  let current = await assertSafePublicUrl(startUrl);
  for (let hop = 0; hop < maxHops; hop++) {
    const res = await fetch(current.toString(), {
      method: 'GET',
      headers: {'User-Agent': ua, Accept: 'text/html'},
      redirect: 'manual',
      signal: AbortSignal.timeout(6000),
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      res.body?.cancel().catch(() => {});
      if (!loc) break;
      current = await assertSafePublicUrl(new URL(loc, current).toString());
      continue;
    }
    res.body?.cancel().catch(() => {});
    break;
  }
  return current;
}

// ── Extractor 6: Instagram (Reels, Posts, TV via official OG response) ───────

async function tryInstagram(
  parsed: URL,
): Promise<ExtractionResult | ExtractionFailure | null> {
  const host = parsed.hostname.toLowerCase().replace(/^www\.|^m\./, '');
  if (!['instagram.com', 'instagr.am'].includes(host)) return null;

  const match = parsed.pathname.match(/\/(reel|reels|p|tv)\/([A-Za-z0-9_-]+)/);
  if (!match) return null;
  const kindPath = match[1] === 'reels' ? 'reel' : match[1];
  const code = match[2];
  const canonical = `https://www.instagram.com/${kindPath}/${code}/`;

  const bots = ['facebookexternalhit/1.1', 'Twitterbot/1.0'];
  for (const ua of bots) {
    try {
      const res = await fetch(canonical, {
        headers: {
          'User-Agent': ua,
          Accept: 'text/html,application/xhtml+xml',
          'Accept-Language': 'es-MX,es;q=0.9,en;q=0.8',
        },
        redirect: 'manual',
        signal: AbortSignal.timeout(9000),
      });
      if (!res.ok) continue;
      const html = await res.text();

      const rawVid =
        extractMetaContent(html, 'og:video:secure_url') ||
        extractMetaContent(html, 'og:video') ||
        extractMetaContent(html, 'og:video:url');
      const rawImg = extractMetaContent(html, 'og:image');
      const rawTitle = extractMetaContent(html, 'og:title') || '';
      const cleanTitle = decodeHtmlEntities(rawTitle).replace(/\s+/g, ' ').trim();
      const authorMatch = cleanTitle.match(/^([^:]{1,40}?)\s+(?:on Instagram|en Instagram)/i);
      const author = authorMatch ? authorMatch[1].trim() : 'Instagram';
      const title = (cleanTitle || `instagram_${code}`).slice(0, 80);
      const thumb = rawImg ? sanitizeHttpUrl(decodeHtmlEntities(rawImg)) || null : null;

      if (rawVid) {
        const videoUrl = sanitizeHttpUrl(decodeHtmlEntities(rawVid));
        if (videoUrl) {
          return {
            ok: true,
            engine: 'instagram',
            status: 'tunnel',
            title,
            author,
            thumbnail: thumb,
            primary: {
              type: 'video',
              url: videoUrl,
              filename: sanitizeFilename(title, 'mp4'),
              referer: 'https://www.instagram.com/',
            },
          };
        }
      }

      if (thumb && !thumb.includes('static.cdninstagram.com')) {
        return {
          ok: true,
          engine: 'instagram',
          status: 'tunnel',
          title,
          author,
          thumbnail: thumb,
          primary: {
            type: 'photo',
            url: thumb,
            filename: sanitizeFilename(title, guessExtension(thumb, 'jpg')),
            referer: 'https://www.instagram.com/',
          },
        };
      }
    } catch {
      // try next bot UA
    }
  }

  return {
    ok: false,
    code: 'instagram_private',
    error:
      'No se pudo extraer este video o reel de Instagram. Verifica que la publicación sea pública y que hayas copiado el enlace directo.',
  };
}

// ── Extractor 7: Facebook (Watch, Reels, Videos, fb.watch via plugin HTML) ───

async function tryFacebook(
  parsed: URL,
  opts: ExtractOptions,
): Promise<ExtractionResult | ExtractionFailure | null> {
  const host = parsed.hostname.toLowerCase().replace(/^www\.|^m\.|^web\./, '');
  if (!['facebook.com', 'fb.watch', 'fb.com'].includes(host)) return null;

  try {
    let targetUrl = parsed.toString();
    if (host === 'fb.watch' || parsed.pathname.includes('/share/')) {
      const resolved = await resolveSafeRedirects(targetUrl, MOBILE_UA);
      targetUrl = resolved.toString();
    }

    const pluginUrl = `https://www.facebook.com/plugins/video.php?href=${encodeURIComponent(targetUrl)}&show_text=false`;
    const res = await fetch(pluginUrl, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      signal: AbortSignal.timeout(10_000),
    });

    if (!res.ok) {
      throw new Error(`fb_plugin_${res.status}`);
    }

    const html = await res.text();
    const extractJsonUrl = (keys: string[]): string | undefined => {
      for (const key of keys) {
        const re = new RegExp(`"${key}":"([^"]+)"`);
        const m = html.match(re);
        if (m?.[1]) {
          const decoded = unescapeJsonString(m[1]);
          const safe = sanitizeHttpUrl(decoded);
          if (safe) return safe;
        }
      }
      return undefined;
    };

    const hdUrl = extractJsonUrl([
      'hd_src_no_ratelimit',
      'hd_src',
      'browser_native_hd_url',
      'playable_url_quality_hd',
    ]);
    const sdUrl = extractJsonUrl([
      'sd_src_no_ratelimit',
      'sd_src',
      'browser_native_sd_url',
      'playable_url',
    ]);

    const preferSd = ['360', '480'].includes(opts.videoQuality);
    const chosenUrl = preferSd ? sdUrl || hdUrl : hdUrl || sdUrl;

    if (!chosenUrl) {
      return {
        ok: false,
        code: 'facebook_unavailable',
        error:
          'No se encontró un video público descargable en este enlace de Facebook. Asegúrate de que sea un video o reel público.',
      };
    }

    const ogTitle =
      extractMetaContent(html, 'og:title') ||
      html.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1] ||
      'Video de Facebook';
    const title = decodeHtmlEntities(ogTitle).replace(/\s+/g, ' ').trim().slice(0, 80);
    const ogImg = extractMetaContent(html, 'og:image');
    const thumb = ogImg ? sanitizeHttpUrl(decodeHtmlEntities(ogImg)) || null : null;

    return {
      ok: true,
      engine: 'facebook',
      status: 'tunnel',
      title,
      author: 'Facebook',
      thumbnail: thumb,
      primary: {
        type: 'video',
        url: chosenUrl,
        filename: sanitizeFilename(title, 'mp4'),
        referer: 'https://www.facebook.com/',
      },
    };
  } catch {
    return {
      ok: false,
      code: 'facebook_network',
      error: 'No se pudo obtener el video de Facebook en este momento. Verifica que el enlace sea público.',
    };
  }
}

// ── Extractor 8: Vimeo (public player config API, progressive MP4 / HLS) ─────

async function tryVimeo(
  parsed: URL,
  opts: ExtractOptions,
): Promise<ExtractionResult | ExtractionFailure | null> {
  const host = parsed.hostname.toLowerCase().replace(/^www\.|^player\./, '');
  if (host !== 'vimeo.com') return null;

  const idMatch = parsed.pathname.match(/(?:\/video\/|^\/)(\d{6,})/);
  if (!idMatch) return null;
  const videoId = idMatch[1];

  try {
    const res = await fetch(`https://player.vimeo.com/video/${videoId}/config`, {
      headers: {
        'User-Agent': MOBILE_UA,
        Accept: 'application/json',
        Referer: 'https://vimeo.com/',
      },
      signal: AbortSignal.timeout(9000),
    });
    if (!res.ok) return null;

    const data = (await res.json().catch(() => null)) as {
      video?: {
        title?: string;
        owner?: {name?: string};
        thumbs?: Record<string, string>;
      };
      request?: {
        files?: {
          progressive?: Array<{url?: string; height?: number; mime?: string}>;
          hls?: {
            default_cdn?: string;
            cdns?: Record<string, {url?: string}>;
          };
        };
      };
    } | null;

    if (!data?.request?.files) return null;
    const title = (data.video?.title || `vimeo_${videoId}`).trim();
    const author = data.video?.owner?.name || 'Vimeo';
    const thumbs = data.video?.thumbs ? Object.values(data.video.thumbs) : [];
    const thumb = thumbs.length ? sanitizeHttpUrl(thumbs[thumbs.length - 1]) || null : null;

    const progressive = (data.request.files.progressive || [])
      .filter((f) => sanitizeHttpUrl(f.url))
      .sort((a, b) => (b.height || 0) - (a.height || 0));

    if (progressive.length > 0) {
      const targetH = opts.videoQuality === 'max' ? 9999 : Number(opts.videoQuality);
      const best =
        progressive.find((f) => (f.height || 0) <= targetH) ||
        progressive[progressive.length - 1];
      return {
        ok: true,
        engine: 'vimeo',
        status: 'tunnel',
        title,
        author,
        thumbnail: thumb,
        primary: {
          type: 'video',
          url: sanitizeHttpUrl(best.url)!,
          filename: sanitizeFilename(title, 'mp4'),
          referer: 'https://vimeo.com/',
        },
      };
    }

    const hlsInfo = data.request.files.hls;
    const defaultCdn = hlsInfo?.default_cdn;
    const cdnUrl =
      (defaultCdn && hlsInfo?.cdns?.[defaultCdn]?.url) ||
      (hlsInfo?.cdns ? Object.values(hlsInfo.cdns).find((c) => c?.url)?.url : undefined);
    const safeHls = sanitizeHttpUrl(cdnUrl);

    if (safeHls) {
      if (safeHls.includes('/drm/') || safeHls.includes('cbcs')) {
        return {
          ok: false,
          code: 'vimeo_drm',
          error:
            'Este video de Vimeo está protegido con cifrado DRM por el autor y no permite descarga directa.',
        };
      }
      return {
        ok: true,
        engine: 'vimeo',
        status: 'tunnel',
        title,
        author,
        thumbnail: thumb,
        primary: {
          type: 'video',
          url: safeHls,
          filename: sanitizeFilename(title, 'mp4'),
          referer: 'https://vimeo.com/',
        },
      };
    }

    return null;
  } catch {
    return null;
  }
}

// ── Extractor 9: Dailymotion (public player metadata API, HLS) ───────────────

async function tryDailymotion(
  parsed: URL,
  opts: ExtractOptions,
): Promise<ExtractionResult | ExtractionFailure | null> {
  const host = parsed.hostname.toLowerCase().replace(/^www\.|^m\./, '');
  if (!['dailymotion.com', 'dai.ly'].includes(host)) return null;

  const idMatch =
    host === 'dai.ly'
      ? parsed.pathname.match(/^\/([A-Za-z0-9]+)/)
      : parsed.pathname.match(/\/(?:video|embed\/video)\/([A-Za-z0-9]+)/);
  if (!idMatch) return null;
  const videoId = idMatch[1];

  try {
    const res = await fetch(`https://www.dailymotion.com/player/metadata/video/${videoId}`, {
      headers: {'User-Agent': MOBILE_UA, Accept: 'application/json'},
      signal: AbortSignal.timeout(9000),
    });
    if (!res.ok) return null;

    const data = (await res.json().catch(() => null)) as {
      title?: string;
      owner?: {screenname?: string; username?: string};
      thumbnails?: Record<string, string>;
      qualities?: Record<string, Array<{type?: string; url?: string}>>;
    } | null;

    let streamUrl = sanitizeHttpUrl(data?.qualities?.auto?.[0]?.url);
    if (!data || !streamUrl) return null;

    // Resolve master HLS playlist to a concrete variant URL matching requested quality
    try {
      const mRes = await fetch(streamUrl, {
        headers: {'User-Agent': MOBILE_UA, Referer: 'https://www.dailymotion.com/'},
        signal: AbortSignal.timeout(7000),
      });
      if (mRes.ok) {
        const master = await mRes.text();
        const lines = master.split(/\r?\n/);
        const variants: Array<{height: number; url: string}> = [];
        for (let i = 0; i < lines.length - 1; i++) {
          if (lines[i].startsWith('#EXT-X-STREAM-INF')) {
            const hMatch = lines[i].match(/RESOLUTION=\d+x(\d+)/);
            const next = lines[i + 1].trim();
            const safeVar = sanitizeHttpUrl(next);
            if (safeVar) {
              variants.push({height: hMatch ? Number(hMatch[1]) : 0, url: safeVar});
            }
          }
        }
        if (variants.length > 0) {
          variants.sort((a, b) => b.height - a.height);
          const targetH = opts.videoQuality === 'max' ? 9999 : Number(opts.videoQuality);
          const picked =
            variants.find((v) => v.height > 0 && v.height <= targetH) ||
            variants[variants.length - 1];
          streamUrl = picked.url;
        }
      }
    } catch {
      // fall back to master playlist URL
    }

    const title = (data.title || `dailymotion_${videoId}`).trim();
    const author = data.owner?.screenname || data.owner?.username || 'Dailymotion';
    const thumb = sanitizeHttpUrl(data.thumbnails?.['720'] || data.thumbnails?.['480'] || data.thumbnails?.['360']) || null;

    return {
      ok: true,
      engine: 'dailymotion',
      status: 'tunnel',
      title,
      author,
      thumbnail: thumb,
      primary: {
        type: 'video',
        url: streamUrl,
        filename: sanitizeFilename(title, 'mp4'),
        referer: 'https://www.dailymotion.com/',
      },
    };
  } catch {
    return null;
  }
}

// ── Extractor 10: SoundCloud (public hydration + client_id + HLS audio) ──────

let cachedSoundCloudClientId: {value: string; expiresAt: number} | null = null;

async function getSoundCloudClientId(html: string): Promise<string | null> {
  if (cachedSoundCloudClientId && cachedSoundCloudClientId.expiresAt > Date.now()) {
    return cachedSoundCloudClientId.value;
  }

  const jsUrls = [...html.matchAll(/https:\/\/a-v2\.sndcdn\.com\/assets\/[^"']+\.js/g)].map(
    (m) => m[0],
  );
  // Check last few bundles where SoundCloud embeds the public web client_id
  for (const jsUrl of jsUrls.slice(-4).reverse()) {
    try {
      const safe = sanitizeHttpUrl(jsUrl);
      if (!safe) continue;
      const res = await fetch(safe, {
        headers: {'User-Agent': MOBILE_UA},
        signal: AbortSignal.timeout(7000),
      });
      if (!res.ok) continue;
      const js = await res.text();
      const match = js.match(/client_id:"([a-zA-Z0-9]{20,})"/);
      if (match?.[1]) {
        cachedSoundCloudClientId = {
          value: match[1],
          expiresAt: Date.now() + 30 * 60 * 1000,
        };
        return match[1];
      }
    } catch {
      // continue checking other bundles
    }
  }
  return null;
}

async function trySoundCloud(
  parsed: URL,
): Promise<ExtractionResult | ExtractionFailure | null> {
  const host = parsed.hostname.toLowerCase().replace(/^www\.|^m\./, '');
  if (!['soundcloud.com', 'on.soundcloud.com'].includes(host)) return null;

  try {
    let targetUrl = parsed.toString();
    if (host === 'on.soundcloud.com') {
      const resolved = await resolveSafeRedirects(targetUrl, MOBILE_UA);
      targetUrl = resolved.toString();
    }

    const res = await fetch(targetUrl, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
        Accept: 'text/html',
      },
      signal: AbortSignal.timeout(9000),
    });
    if (!res.ok) return null;
    const html = await res.text();

    const hydMatch = html.match(/window\.__sc_hydration = (\[.*?\]);<\/script>/s);
    if (!hydMatch) return null;

    const hydration = JSON.parse(hydMatch[1]) as Array<{
      hydratable?: string;
      data?: {
        title?: string;
        artwork_url?: string;
        track_authorization?: string;
        user?: {username?: string};
        media?: {
          transcodings?: Array<{
            url?: string;
            preset?: string;
            format?: {protocol?: string; mime_type?: string};
          }>;
        };
      };
    }>;

    const track = hydration.find((item) => item.hydratable === 'sound')?.data;
    const transcodings = track?.media?.transcodings || [];
    if (!track || transcodings.length === 0) return null;

    const clientId = await getSoundCloudClientId(html);
    if (!clientId) return null;

    const chosen =
      transcodings.find((t) => t.format?.protocol === 'progressive') ||
      transcodings.find(
        (t) => t.format?.mime_type === 'audio/mpeg' && t.preset !== 'abr_sq',
      ) ||
      transcodings.find(
        (t) =>
          t.format?.protocol === 'hls' &&
          (t.preset === 'aac_160k' || t.format?.mime_type?.includes('audio/mp4')),
      ) ||
      transcodings.find((t) => t.format?.protocol === 'hls' && t.preset !== 'abr_sq') ||
      transcodings[0];

    if (!chosen?.url) return null;
    const authParam = track.track_authorization
      ? `&track_authorization=${encodeURIComponent(track.track_authorization)}`
      : '';
    const streamInfoRes = await fetch(
      `${chosen.url}?client_id=${encodeURIComponent(clientId)}${authParam}`,
      {headers: {'User-Agent': MOBILE_UA}, signal: AbortSignal.timeout(8000)},
    );
    if (!streamInfoRes.ok) return null;

    const streamInfo = (await streamInfoRes.json().catch(() => null)) as {url?: string} | null;
    const streamUrl = sanitizeHttpUrl(streamInfo?.url);
    if (!streamUrl) return null;

    const title = (track.title || 'soundcloud_audio').trim();
    const author = track.user?.username || 'SoundCloud';
    const thumb = track.artwork_url
      ? sanitizeHttpUrl(track.artwork_url.replace('-large.', '-t500x500.')) || null
      : null;

    return {
      ok: true,
      engine: 'soundcloud',
      status: 'tunnel',
      title,
      author,
      thumbnail: thumb,
      primary: {
        type: 'audio',
        url: streamUrl,
        filename: sanitizeFilename(title, chosen.format?.protocol === 'progressive' ? 'mp3' : 'm4a'),
        referer: 'https://soundcloud.com/',
      },
    };
  } catch {
    return null;
  }
}

// ── Unified built-in extraction entry point ──────────────────────────────────

export async function runBuiltInExtractors(
  parsed: URL,
  opts: ExtractOptions,
): Promise<ExtractionResult | ExtractionFailure> {
  const host = parsed.hostname.toLowerCase().replace(/^www\.|^m\.|^web\./, '');

  const direct = await tryDirectMedia(parsed);
  if (direct) return direct;

  const tiktok = await tryTikTok(parsed, opts);
  if (tiktok) return tiktok;

  const instagram = await tryInstagram(parsed);
  if (instagram) return instagram;

  const facebook = await tryFacebook(parsed, opts);
  if (facebook) return facebook;

  const twitter = await tryTwitter(parsed, opts);
  if (twitter) return twitter;

  const vimeo = await tryVimeo(parsed, opts);
  if (vimeo) return vimeo;

  const dailymotion = await tryDailymotion(parsed, opts);
  if (dailymotion) return dailymotion;

  const soundcloud = await trySoundCloud(parsed);
  if (soundcloud) return soundcloud;

  const bluesky = await tryBluesky(parsed);
  if (bluesky) return bluesky;

  const generic = await tryGenericOpenGraph(parsed);
  if (generic) return generic;

  if (host === 'youtube.com' || host === 'youtu.be' || host === 'music.youtube.com') {
    return {
      ok: false,
      code: 'youtube_protected',
      error:
        'YouTube bloquea las descargas automáticas desde servidores en la nube con verificación anti-bot. Toca "Copiar y abrir Cobalt Web" abajo para descargarlo directo desde tu celular sin configurar nada.',
    };
  }

  if (host === 'reddit.com' || host === 'redd.it') {
    return {
      ok: false,
      code: 'reddit_blocked',
      error:
        'Reddit bloquea descargas desde servidores en la nube. Toca "Copiar y abrir Cobalt Web" abajo para descargarlo directo desde tu celular.',
    };
  }

  return {
    ok: false,
    code: 'no_media_found',
    error:
      'No encontramos un archivo de video o audio directo en esta página. Asegúrate de pegar el enlace directo a la publicación pública o al archivo.',
  };
}
