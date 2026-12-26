import express, {type Request, type Response} from 'express';
import crypto from 'node:crypto';
import {createReadStream} from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import dotenv from 'dotenv';
import {
  assertSafePublicUrl,
  runBuiltInExtractors,
  sanitizeFilename,
  sanitizeHttpUrl,
} from './server/extractors.ts';
import {
  buildStyledFilename,
  isFfmpegReady,
  processMediaFile,
  type ProcessingOptions,
} from './server/mediaProcessor.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

// ── Opaque stream token store (prevents arbitrary URL proxying) ───────────────

type ProcessedOutput = Awaited<ReturnType<typeof processMediaFile>>;

interface StreamTokenEntry {
  url: string;
  filename: string;
  mediaType: 'video' | 'audio' | 'photo';
  options: ProcessingOptions;
  referer?: string;
  expiresAt: number;
  processed?: ProcessedOutput;
  processingPromise?: Promise<ProcessedOutput>;
  lastAccessedAt: number;
}

const STREAM_TOKEN_TTL_MS = 15 * 60_000;
const MAX_CACHED_FILES = 15;
const streamTokens = new Map<string, StreamTokenEntry>();

function cleanupExpiredTokens() {
  const now = Date.now();
  for (const [k, v] of streamTokens) {
    if (v.expiresAt < now) {
      if (v.processed) void v.processed.cleanup();
      streamTokens.delete(k);
    }
  }
  const withFiles = [...streamTokens.entries()]
    .filter(([, v]) => Boolean(v.processed))
    .sort((a, b) => a[1].lastAccessedAt - b[1].lastAccessedAt);
  while (withFiles.length > MAX_CACHED_FILES) {
    const oldest = withFiles.shift();
    if (oldest) {
      const entry = oldest[1];
      if (entry.processed) {
        void entry.processed.cleanup();
        entry.processed = undefined;
      }
    }
  }
}

setInterval(cleanupExpiredTokens, 120_000).unref();

async function ensureProcessed(entry: StreamTokenEntry): Promise<ProcessedOutput> {
  entry.lastAccessedAt = Date.now();
  if (entry.processed) {
    return entry.processed;
  }
  if (!entry.processingPromise) {
    entry.processingPromise = processMediaFile({
      sourceUrl: entry.url,
      referer: entry.referer,
      mediaType: entry.mediaType,
      filename: entry.filename,
      opts: entry.options,
    })
      .then((result) => {
        entry.processed = result;
        entry.expiresAt = Date.now() + STREAM_TOKEN_TTL_MS;
        entry.processingPromise = undefined;
        cleanupExpiredTokens();
        return result;
      })
      .catch((err) => {
        entry.processingPromise = undefined;
        throw err;
      });
  }
  return entry.processingPromise;
}

function createStreamToken(params: {
  url: string;
  filename: string;
  mediaType: 'video' | 'audio' | 'photo';
  options: ProcessingOptions;
  referer?: string;
}): string {
  cleanupExpiredTokens();
  const now = Date.now();
  if (streamTokens.size > 400) {
    const oldest = streamTokens.keys().next().value;
    if (oldest) {
      const prev = streamTokens.get(oldest);
      if (prev?.processed) void prev.processed.cleanup();
      streamTokens.delete(oldest);
    }
  }
  const token = crypto.randomBytes(24).toString('hex');
  streamTokens.set(token, {
    url: params.url,
    filename: params.filename,
    mediaType: params.mediaType,
    options: params.options,
    referer: params.referer,
    expiresAt: now + STREAM_TOKEN_TTL_MS,
    lastAccessedAt: now,
  });
  return `/api/media/stream/${token}`;
}

// ── Platform detection for fast preview inspection ───────────────────────────

interface PlatformInfo {
  id: string;
  label: string;
  oEmbedUrl?: (target: URL) => string;
}

function detectPlatformServer(parsed: URL): PlatformInfo {
  const host = parsed.hostname.toLowerCase().replace(/^www\.|^m\./, '');

  if (host === 'youtube.com' || host === 'youtu.be' || host === 'music.youtube.com') {
    return {
      id: 'youtube',
      label: 'YouTube',
      oEmbedUrl: (target) =>
        `https://www.youtube.com/oembed?url=${encodeURIComponent(target.toString())}&format=json`,
    };
  }
  if (host === 'tiktok.com' || host === 'vm.tiktok.com' || host === 'vt.tiktok.com') {
    return {id: 'tiktok', label: 'TikTok'};
  }
  if (host === 'instagram.com') {
    return {id: 'instagram', label: 'Instagram'};
  }
  if (host === 'x.com' || host === 'twitter.com' || host === 'fxtwitter.com' || host === 'vxtwitter.com') {
    return {
      id: 'x',
      label: 'X / Twitter',
      oEmbedUrl: (target) =>
        `https://publish.twitter.com/oembed?url=${encodeURIComponent(target.toString())}`,
    };
  }
  if (host === 'reddit.com' || host === 'redd.it') {
    return {id: 'reddit', label: 'Reddit'};
  }
  if (host === 'vimeo.com' || host === 'player.vimeo.com') {
    return {
      id: 'vimeo',
      label: 'Vimeo',
      oEmbedUrl: (target) =>
        `https://vimeo.com/api/oembed.json?url=${encodeURIComponent(target.toString())}`,
    };
  }
  if (host === 'soundcloud.com' || host === 'on.soundcloud.com') {
    return {
      id: 'soundcloud',
      label: 'SoundCloud',
      oEmbedUrl: (target) =>
        `https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(target.toString())}`,
    };
  }
  if (host === 'twitch.tv' || host === 'clips.twitch.tv') {
    return {id: 'twitch', label: 'Twitch'};
  }
  if (host === 'pinterest.com' || host === 'pin.it') {
    return {id: 'pinterest', label: 'Pinterest'};
  }
  if (host === 'bsky.app') {
    return {id: 'bluesky', label: 'Bluesky'};
  }
  if (host === 'facebook.com' || host === 'fb.watch') {
    return {id: 'facebook', label: 'Facebook'};
  }
  if (host === 'dailymotion.com' || host === 'dai.ly') {
    return {id: 'dailymotion', label: 'Dailymotion'};
  }

  return {id: 'web', label: host};
}

// ── Simple in-memory rate limiter ────────────────────────────────────────────

const requestBuckets = new Map<string, {count: number; resetAt: number}>();

function rateLimit(maxPerMinute: number) {
  return (req: Request, res: Response, next: () => void) => {
    const key = req.ip || 'global';
    const now = Date.now();
    const current = requestBuckets.get(key);
    if (!current || now > current.resetAt) {
      requestBuckets.set(key, {count: 1, resetAt: now + 60_000});
      next();
      return;
    }
    if (current.count >= maxPerMinute) {
      res.status(429).json({
        ok: false,
        error: 'Demasiadas solicitudes seguidas. Espera un minuto e inténtalo de nuevo.',
      });
      return;
    }
    current.count += 1;
    next();
  };
}

// ── Optional Cobalt v10+ upstream call ───────────────────────────────────────

async function tryCobaltInstance(
  rawInstanceUrl: string,
  safeMediaUrl: URL,
  payloadOptions: Record<string, unknown>,
) {
  const safeInstance = await assertSafePublicUrl(rawInstanceUrl);
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
  const serverApiKey = process.env.COBALT_API_KEY?.trim();
  if (serverApiKey) {
    headers.Authorization = `Api-Key ${serverApiKey}`;
  }

  const upstream = await fetch(new URL('/', safeInstance.origin).toString(), {
    method: 'POST',
    headers,
    body: JSON.stringify({url: safeMediaUrl.toString(), ...payloadOptions}),
    redirect: 'manual',
    signal: AbortSignal.timeout(14_000),
  });

  const body = (await upstream.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body.status !== 'string') {
    throw new Error('upstream_invalid');
  }

  if (body.status === 'error') {
    const errObj = body.error as {code?: string} | undefined;
    const code = typeof errObj?.code === 'string' ? errObj.code : 'api_error';
    return {ok: false as const, code, error: mapCobaltErrorMessage(code)};
  }

  if (body.status === 'tunnel' || body.status === 'redirect') {
    const downloadUrl = sanitizeHttpUrl(body.url);
    if (!downloadUrl) throw new Error('invalid_download_url');
    return {
      ok: true as const,
      status: body.status,
      sourceEngine: 'cobalt',
      url: downloadUrl,
      filename: typeof body.filename === 'string' ? body.filename : undefined,
    };
  }

  if (body.status === 'picker' && Array.isArray(body.picker)) {
    const items = body.picker
      .map((item) => {
        if (!item || typeof item !== 'object') return null;
        const rec = item as Record<string, unknown>;
        const itemUrl = sanitizeHttpUrl(rec.url);
        if (!itemUrl) return null;
        return {
          type: typeof rec.type === 'string' ? rec.type : 'photo',
          url: itemUrl,
          thumb: sanitizeHttpUrl(rec.thumb),
        };
      })
      .filter(Boolean);

    return {
      ok: true as const,
      status: 'picker' as const,
      sourceEngine: 'cobalt',
      audio: sanitizeHttpUrl(body.audio),
      audioFilename: typeof body.audioFilename === 'string' ? body.audioFilename : undefined,
      picker: items,
    };
  }

  throw new Error('unsupported_status');
}

function mapCobaltErrorMessage(code: string): string {
  const messages: Record<string, string> = {
    'error.api.auth.jwt.missing': 'El servidor Cobalt externo requiere verificación anti-bot.',
    'error.api.auth.key.missing': 'El servidor Cobalt externo requiere una API Key privada.',
    'error.api.rate_exceeded': 'El servidor alcanzó su límite temporal de descargas.',
    'error.api.link.invalid': 'El enlace no es válido o no está soportado.',
    'error.api.link.unsupported': 'Esta plataforma no está habilitada en el servidor configurado.',
    'error.api.fetch.empty': 'No se encontró contenido descargable en ese enlace.',
    'error.api.fetch.fail': 'No se pudo obtener el archivo desde la plataforma.',
    'error.api.content.too_long': 'El contenido supera la duración máxima permitida.',
    'error.api.content.video.unavailable': 'El video no está disponible o es privado.',
  };
  return messages[code] || `No se pudo procesar este enlace (${code}).`;
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({limit: '16kb'}));

  // ── GET /api/version ────────────────────────────────────────────────────────
  app.get('/api/version', async (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    try {
      const versionPath = path.resolve(__dirname, 'app-version.json');
      const raw = await fs.readFile(versionPath, 'utf8');
      const parsed = JSON.parse(raw);
      res.json({
        ok: true,
        ...parsed,
        hasDefaultInstance: Boolean(process.env.COBALT_API_URL?.trim()),
        builtInEngine: true,
        ffmpegReady: await isFfmpegReady(),
      });
    } catch {
      res.status(500).json({
        ok: false,
        error: 'No se pudo leer la información de versión.',
      });
    }
  });

  // ── POST /api/check-instance (optional advanced Cobalt server test) ────────
  app.post('/api/check-instance', rateLimit(20), async (req: Request, res: Response) => {
    const candidate =
      typeof req.body?.instanceUrl === 'string' && req.body.instanceUrl.trim()
        ? req.body.instanceUrl.trim()
        : process.env.COBALT_API_URL?.trim() || '';

    if (!candidate) {
      res.status(400).json({
        ok: false,
        error: 'Ingresa la URL de tu servidor API compatible con Cobalt.',
      });
      return;
    }

    let safeUrl: URL;
    try {
      safeUrl = await assertSafePublicUrl(candidate);
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'URL del servidor inválida.',
      });
      return;
    }

    const start = Date.now();
    try {
      const infoUrl = new URL('/', safeUrl.origin).toString();
      const response = await fetch(infoUrl, {
        method: 'GET',
        headers: {Accept: 'application/json'},
        redirect: 'manual',
        signal: AbortSignal.timeout(5500),
      });
      const latencyMs = Date.now() - start;

      if (!response.ok) {
        res.status(502).json({
          ok: false,
          latencyMs,
          error: `El servidor respondió con estado HTTP ${response.status}.`,
        });
        return;
      }

      const data = (await response.json().catch(() => null)) as {
        cobalt?: {version?: string; services?: string[]};
      } | null;

      if (!data?.cobalt) {
        res.status(502).json({
          ok: false,
          latencyMs,
          error: 'El servidor respondió, pero no parece ser una API compatible con Cobalt v10+.',
        });
        return;
      }

      res.json({
        ok: true,
        origin: safeUrl.origin,
        latencyMs,
        version: typeof data.cobalt.version === 'string' ? data.cobalt.version : 'desconocida',
        services: Array.isArray(data.cobalt.services)
          ? data.cobalt.services.filter((s): s is string => typeof s === 'string').slice(0, 40)
          : [],
      });
    } catch {
      res.status(504).json({
        ok: false,
        error: 'No se pudo conectar con el servidor en el tiempo esperado.',
      });
    }
  });

  // ── POST /api/media/inspect ─────────────────────────────────────────────────
  app.post('/api/media/inspect', rateLimit(30), async (req: Request, res: Response) => {
    const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    let parsed: URL;
    try {
      parsed = await assertSafePublicUrl(rawUrl);
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Enlace inválido.',
      });
      return;
    }

    const platform = detectPlatformServer(parsed);
    const fallbackTitle = (() => {
      const segment = parsed.pathname.split('/').filter(Boolean).pop();
      if (!segment) return `Enlace de ${platform.label}`;
      return decodeURIComponent(segment).replace(/[-_]+/g, ' ').slice(0, 80);
    })();

    if (!platform.oEmbedUrl) {
      res.json({
        ok: true,
        platform: platform.id,
        platformLabel: platform.label,
        normalizedUrl: parsed.toString(),
        title: fallbackTitle,
        author: parsed.hostname.replace(/^www\./, ''),
        thumbnail: null,
        metadataSource: 'url',
      });
      return;
    }

    try {
      const oembedResponse = await fetch(platform.oEmbedUrl(parsed), {
        method: 'GET',
        headers: {Accept: 'application/json'},
        redirect: 'manual',
        signal: AbortSignal.timeout(4500),
      });

      if (!oembedResponse.ok) {
        res.json({
          ok: true,
          platform: platform.id,
          platformLabel: platform.label,
          normalizedUrl: parsed.toString(),
          title: fallbackTitle,
          author: parsed.hostname.replace(/^www\./, ''),
          thumbnail: null,
          metadataSource: 'url',
        });
        return;
      }

      const meta = (await oembedResponse.json().catch(() => null)) as {
        title?: string;
        author_name?: string;
        thumbnail_url?: string;
      } | null;

      res.json({
        ok: true,
        platform: platform.id,
        platformLabel: platform.label,
        normalizedUrl: parsed.toString(),
        title: typeof meta?.title === 'string' && meta.title.trim() ? meta.title.trim() : fallbackTitle,
        author:
          typeof meta?.author_name === 'string' && meta.author_name.trim()
            ? meta.author_name.trim()
            : platform.label,
        thumbnail: sanitizeHttpUrl(meta?.thumbnail_url) || null,
        metadataSource: 'oembed',
      });
    } catch {
      res.json({
        ok: true,
        platform: platform.id,
        platformLabel: platform.label,
        normalizedUrl: parsed.toString(),
        title: fallbackTitle,
        author: parsed.hostname.replace(/^www\./, ''),
        thumbnail: null,
        metadataSource: 'url',
      });
    }
  });

  // ── POST /api/media/download: Zero-config built-in engine + optional Cobalt ─
  app.post('/api/media/download', rateLimit(25), async (req: Request, res: Response) => {
    const rawMediaUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    const rawInstanceUrl =
      typeof req.body?.instanceUrl === 'string' && req.body.instanceUrl.trim()
        ? req.body.instanceUrl.trim()
        : process.env.COBALT_API_URL?.trim() || '';

    let safeMediaUrl: URL;
    try {
      safeMediaUrl = await assertSafePublicUrl(rawMediaUrl);
    } catch (err) {
      res.status(400).json({
        ok: false,
        code: 'invalid_url',
        error: err instanceof Error ? err.message : 'El enlace no es válido.',
      });
      return;
    }

    const allowedModes = new Set(['auto', 'audio', 'mute']);
    const allowedQualities = new Set(['max', '2160', '1440', '1080', '720', '480', '360']);
    const allowedCodecs = new Set(['h264', 'av1', 'vp9']);
    const allowedAudioFormats = new Set(['best', 'mp3', 'ogg', 'wav', 'opus']);
    const allowedBitrates = new Set(['320', '256', '128', '96', '64']);
    const allowedFilenameStyles = new Set(['classic', 'pretty', 'basic', 'nerdy']);

    const opts = req.body?.options || {};
    const processingOpts: ProcessingOptions = {
      downloadMode: (allowedModes.has(opts.downloadMode) ? opts.downloadMode : 'auto') as
        | 'auto'
        | 'audio'
        | 'mute',
      videoQuality: (allowedQualities.has(opts.videoQuality) ? opts.videoQuality : '1080') as
        ProcessingOptions['videoQuality'],
      videoCodec: (allowedCodecs.has(opts.videoCodec) ? opts.videoCodec : 'h264') as
        ProcessingOptions['videoCodec'],
      audioFormat: (allowedAudioFormats.has(opts.audioFormat) ? opts.audioFormat : 'mp3') as
        ProcessingOptions['audioFormat'],
      audioBitrate: (allowedBitrates.has(opts.audioBitrate) ? opts.audioBitrate : '128') as
        ProcessingOptions['audioBitrate'],
      filenameStyle: (allowedFilenameStyles.has(opts.filenameStyle)
        ? opts.filenameStyle
        : 'pretty') as ProcessingOptions['filenameStyle'],
      disableMetadata: Boolean(opts.disableMetadata),
    };

    // 1. If user explicitly configured an optional Cobalt instance, try it first
    if (rawInstanceUrl) {
      try {
        const cobaltResult = await tryCobaltInstance(rawInstanceUrl, safeMediaUrl, {
          downloadMode: processingOpts.downloadMode,
          videoQuality: processingOpts.videoQuality,
          youtubeVideoCodec: processingOpts.videoCodec,
          audioFormat: processingOpts.audioFormat,
          audioBitrate: processingOpts.audioBitrate,
          filenameStyle: processingOpts.filenameStyle,
          disableMetadata: processingOpts.disableMetadata,
        });
        if (cobaltResult.ok) {
          res.json(cobaltResult);
          return;
        }
      } catch {
        // Fall through smoothly to built-in zero-config extractors + ffmpeg
      }
    }

    // 2. Built-in zero-key extraction engine + real ffmpeg processing
    const extracted = await runBuiltInExtractors(safeMediaUrl, {
      downloadMode: processingOpts.downloadMode,
      videoQuality: processingOpts.videoQuality,
      filenameStyle: processingOpts.filenameStyle,
    });

    if (!extracted.ok) {
      res.status(422).json({
        ok: false,
        code: extracted.code,
        error: extracted.error,
      });
      return;
    }

    const audioOpts: ProcessingOptions = {
      ...processingOpts,
      downloadMode: 'audio',
    };

    if (extracted.status === 'picker' && extracted.picker) {
      const styledAudioName = extracted.audio
        ? buildStyledFilename({
            title: extracted.title || 'audio',
            author: extracted.author,
            platform: extracted.engine,
            mediaType: 'audio',
            originalFilename: extracted.audio.filename,
            opts: audioOpts,
          })
        : undefined;

      res.json({
        ok: true,
        status: 'picker',
        sourceEngine: extracted.engine,
        title: extracted.title,
        author: extracted.author,
        thumbnail: extracted.thumbnail,
        picker: extracted.picker.map((item, idx) => {
          const itemOpts: ProcessingOptions =
            item.type === 'audio' ? audioOpts : processingOpts;
          const styledName = buildStyledFilename({
            title: `${extracted.title || 'archivo'}_${idx + 1}`,
            author: extracted.author,
            platform: extracted.engine,
            mediaType: item.type,
            originalFilename: item.filename,
            opts: itemOpts,
          });
          return {
            type: item.type,
            url: createStreamToken({
              url: item.url,
              filename: styledName,
              mediaType: item.type,
              options: itemOpts,
              referer: item.referer,
            }),
            thumb: item.thumb,
            filename: styledName,
          };
        }),
        audio:
          extracted.audio && styledAudioName
            ? createStreamToken({
                url: extracted.audio.url,
                filename: styledAudioName,
                mediaType: 'audio',
                options: audioOpts,
                referer: extracted.audio.referer,
              })
            : undefined,
        audioFilename: styledAudioName,
      });
      return;
    }

    if (extracted.primary) {
      const primaryOpts: ProcessingOptions =
        extracted.primary.type === 'audio' ? audioOpts : processingOpts;
      const styledPrimaryName = buildStyledFilename({
        title: extracted.title || 'archivo',
        author: extracted.author,
        platform: extracted.engine,
        mediaType: extracted.primary.type,
        originalFilename: extracted.primary.filename,
        opts: primaryOpts,
      });

      const styledAudioName = extracted.audio
        ? buildStyledFilename({
            title: extracted.title || 'audio',
            author: extracted.author,
            platform: extracted.engine,
            mediaType: 'audio',
            originalFilename: extracted.audio.filename,
            opts: audioOpts,
          })
        : undefined;

      res.json({
        ok: true,
        status: 'tunnel',
        sourceEngine: extracted.engine,
        title: extracted.title,
        author: extracted.author,
        thumbnail: extracted.thumbnail,
        url: createStreamToken({
          url: extracted.primary.url,
          filename: styledPrimaryName,
          mediaType: extracted.primary.type,
          options: primaryOpts,
          referer: extracted.primary.referer,
        }),
        filename: styledPrimaryName,
        audio:
          extracted.audio && styledAudioName
            ? createStreamToken({
                url: extracted.audio.url,
                filename: styledAudioName,
                mediaType: 'audio',
                options: audioOpts,
                referer: extracted.audio.referer,
              })
            : undefined,
        audioFilename: styledAudioName,
      });
      return;
    }

    res.status(422).json({
      ok: false,
      code: 'empty_result',
      error: 'No se encontró un archivo descargable en ese enlace.',
    });
  });

  // ── POST /api/media/prepare/:token — Convert & cache file before download ───
  app.post('/api/media/prepare/:token', rateLimit(40), async (req: Request, res: Response) => {
    const token = req.params.token;
    if (typeof token !== 'string' || !/^[a-f0-9]{48}$/.test(token)) {
      res.status(400).json({ok: false, error: 'Token inválido.'});
      return;
    }

    const entry = streamTokens.get(token);
    if (!entry || entry.expiresAt < Date.now()) {
      if (entry?.processed) void entry.processed.cleanup();
      streamTokens.delete(token);
      res.status(410).json({
        ok: false,
        error: 'El enlace temporal expiró. Vuelve a pulsar Preparar descarga.',
      });
      return;
    }

    try {
      const processed = await ensureProcessed(entry);
      res.json({
        ok: true,
        filename: processed.filename,
        contentType: processed.contentType,
        size: processed.size,
        appliedSummary: processed.appliedSummary,
        downloadUrl: `/api/media/stream/${token}`,
      });
    } catch (err) {
      const message =
        err instanceof Error && err.message
          ? err.message
          : 'No se pudo convertir el archivo.';
      res.status(502).json({ok: false, error: message});
    }
  });

  // ── HEAD/GET /api/media/stream/:token — Fast Range-safe file delivery ───────
  app.all('/api/media/stream/:token', rateLimit(80), async (req: Request, res: Response) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.status(405).send('Método no permitido.');
      return;
    }

    const token = req.params.token;
    if (typeof token !== 'string' || !/^[a-f0-9]{48}$/.test(token)) {
      res.status(400).send('Token inválido.');
      return;
    }

    const entry = streamTokens.get(token);
    if (!entry || entry.expiresAt < Date.now()) {
      if (entry?.processed) void entry.processed.cleanup();
      streamTokens.delete(token);
      res.status(410).send('El enlace temporal expiró. Vuelve a procesar el enlace.');
      return;
    }

    try {
      const processed = await ensureProcessed(entry);
      const safeName = sanitizeFilename(
        processed.filename.replace(/\.[^.]+$/, ''),
        processed.filename.split('.').pop() || 'mp4',
      );
      const total = processed.size;

      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('X-Veta-Applied', encodeURIComponent(processed.appliedSummary));
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Cache-Control', 'private, max-age=600');
      res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, X-Veta-Applied, Content-Length');
      res.setHeader('Content-Type', processed.contentType);
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(safeName)}`,
      );

      const rangeHeader = req.headers.range;
      if (rangeHeader && /^bytes=\d*-\d*$/.test(rangeHeader)) {
        const [startStr, endStr] = rangeHeader.replace(/^bytes=/, '').split('-');
        let start = startStr ? Number(startStr) : 0;
        let end = endStr ? Number(endStr) : total - 1;
        if (!startStr && endStr) {
          start = Math.max(0, total - Number(endStr));
          end = total - 1;
        }
        if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= total) {
          res.status(416).setHeader('Content-Range', `bytes */${total}`).end();
          return;
        }
        end = Math.min(end, total - 1);
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
        res.setHeader('Content-Length', String(end - start + 1));
        if (req.method === 'HEAD') {
          res.end();
          return;
        }
        const stream = createReadStream(processed.filePath, {start, end});
        stream.on('error', () => {
          if (!res.headersSent) res.status(502).end();
          else res.end();
        });
        stream.pipe(res);
        return;
      }

      res.setHeader('Content-Length', String(total));
      if (req.method === 'HEAD') {
        res.end();
        return;
      }

      const fileStream = createReadStream(processed.filePath);
      fileStream.on('error', () => {
        if (!res.headersSent) res.status(502).end();
        else res.end();
      });
      fileStream.pipe(res);
    } catch (err) {
      if (!res.headersSent) {
        const message =
          err instanceof Error && err.message
            ? err.message
            : 'No se pudo procesar o convertir el archivo.';
        res.status(502).send(message);
      }
    }
  });

  // ── Mount Vite middleware (dev) or static build (prod) ─────────────────────
  if (!isProduction) {
    const {createServer: createViteServer} = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
        watch: null,
      },
      appType: 'spa',
    });

    // Vite 8 still calls transport.connect() inside /@vite/client even with hmr/ws disabled.
    // Neutralize only that call in dev middleware so no dead WebSocket is opened in preview.
    app.get('/@vite/client', async (_req: Request, res: Response, next) => {
      try {
        const result = await vite.transformRequest('/@vite/client');
        if (!result?.code) {
          next();
          return;
        }
        const patched = result.code
          .replace(
            'transport.connect(createHMRHandler(handleMessage));',
            '/* HMR WebSocket disabled in preview */',
          )
          .replace('wsTransport.send(data);', '/* HMR send disabled in preview */')
          .replace('await wsTransport.disconnect();', '/* HMR disconnect disabled in preview */')
          .replace(
            'else throw new SendBeforeConnectError("send was called before connect");',
            'else return;',
          );
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.send(patched);
      } catch {
        next();
      }
    });

    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get(/.*/, (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Veta server running on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
