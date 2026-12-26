import {execFile} from 'node:child_process';
import {existsSync} from 'node:fs';
import fs from 'node:fs/promises';
import {createWriteStream} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Readable} from 'node:stream';
import type {ReadableStream as WebReadableStream} from 'node:stream/web';
import {pipeline} from 'node:stream/promises';
import {promisify} from 'node:util';
import ffmpegStatic from 'ffmpeg-static';
import {assertSafePublicUrl, sanitizeFilename} from './extractors.ts';

const execFileAsync = promisify(execFile);

let cachedFfmpegPath: string | null | undefined;
let cachedFfprobePath: string | null | undefined;

async function canExecuteBinary(bin: string, flag: string): Promise<boolean> {
  try {
    await execFileAsync(bin, [flag], {timeout: 4000, maxBuffer: 256 * 1024});
    return true;
  } catch {
    return false;
  }
}

export async function resolveFfmpegBinary(): Promise<string | null> {
  if (cachedFfmpegPath !== undefined) return cachedFfmpegPath;

  const candidates: string[] = ['/usr/bin/ffmpeg', '/usr/local/bin/ffmpeg', 'ffmpeg'];
  if (typeof ffmpegStatic === 'string' && ffmpegStatic && existsSync(ffmpegStatic)) {
    candidates.push(ffmpegStatic);
  }

  for (const bin of candidates) {
    if (await canExecuteBinary(bin, '-version')) {
      cachedFfmpegPath = bin;
      return bin;
    }
  }

  cachedFfmpegPath = null;
  return null;
}

async function resolveFfprobeBinary(): Promise<string | null> {
  if (cachedFfprobePath !== undefined) return cachedFfprobePath;

  for (const bin of ['/usr/bin/ffprobe', '/usr/local/bin/ffprobe', 'ffprobe']) {
    if (await canExecuteBinary(bin, '-version')) {
      cachedFfprobePath = bin;
      return bin;
    }
  }

  cachedFfprobePath = null;
  return null;
}

export async function isFfmpegReady(): Promise<boolean> {
  return (await resolveFfmpegBinary()) !== null;
}

function guessExtFromMime(mime: string, fallbackExt: string): {ext: string; contentType: string} {
  const clean = mime.split(';')[0].trim().toLowerCase();
  const map: Record<string, string> = {
    'video/mp4': 'mp4',
    'video/webm': 'webm',
    'video/quicktime': 'mov',
    'audio/mpeg': 'mp3',
    'audio/mp3': 'mp3',
    'audio/mp4': 'm4a',
    'audio/ogg': 'ogg',
    'audio/wav': 'wav',
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'image/gif': 'gif',
  };
  const ext = map[clean] || fallbackExt;
  return {ext, contentType: clean || 'application/octet-stream'};
}

function isBinaryMissingError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as {code?: string}).code;
  const msg = err instanceof Error ? err.message : '';
  return code === 'ENOENT' || code === 'EACCES' || msg.includes('ENOENT');
}

function isHlsUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    return (
      /\.m3u8(\?|$)/i.test(u.pathname + u.search) ||
      u.pathname.toLowerCase().includes('playlist') && u.pathname.toLowerCase().includes('m3u8')
    );
  } catch {
    return false;
  }
}

export interface ProcessingOptions {
  downloadMode: 'auto' | 'audio' | 'mute';
  videoQuality: 'max' | '2160' | '1440' | '1080' | '720' | '480' | '360';
  videoCodec: 'h264' | 'av1' | 'vp9';
  audioFormat: 'best' | 'mp3' | 'ogg' | 'wav' | 'opus';
  audioBitrate: '320' | '256' | '128' | '96' | '64';
  filenameStyle: 'classic' | 'pretty' | 'basic' | 'nerdy';
  disableMetadata: boolean;
}

export interface MediaProbeInfo {
  width: number;
  height: number;
  videoCodec: string;
  audioCodec: string;
  hasVideo: boolean;
  hasAudio: boolean;
}

const MAX_INPUT_BYTES = 120 * 1024 * 1024; // 120 MB safety cap
const FFMPEG_TIMEOUT_MS = 120_000;

const MOBILE_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';

export function resolveOutputExtension(
  mediaType: 'video' | 'audio' | 'photo',
  opts: ProcessingOptions,
  originalFilename: string,
): {ext: string; contentType: string} {
  if (mediaType === 'photo') {
    const rawExt = originalFilename.split('.').pop()?.toLowerCase() || 'jpg';
    const ext = ['jpg', 'jpeg', 'png', 'webp', 'gif'].includes(rawExt) ? rawExt : 'jpg';
    const mime =
      ext === 'png'
        ? 'image/png'
        : ext === 'webp'
          ? 'image/webp'
          : ext === 'gif'
            ? 'image/gif'
            : 'image/jpeg';
    return {ext, contentType: mime};
  }

  if (opts.downloadMode === 'audio' || mediaType === 'audio') {
    switch (opts.audioFormat) {
      case 'mp3':
        return {ext: 'mp3', contentType: 'audio/mpeg'};
      case 'ogg':
        return {ext: 'ogg', contentType: 'audio/ogg'};
      case 'opus':
        return {ext: 'opus', contentType: 'audio/ogg'};
      case 'wav':
        return {ext: 'wav', contentType: 'audio/wav'};
      case 'best':
      default:
        return {ext: 'm4a', contentType: 'audio/mp4'};
    }
  }

  if (opts.videoCodec === 'vp9') {
    return {ext: 'webm', contentType: 'video/webm'};
  }
  return {ext: 'mp4', contentType: 'video/mp4'};
}

export function buildStyledFilename(params: {
  title: string;
  author?: string;
  platform?: string;
  mediaType: 'video' | 'audio' | 'photo';
  originalFilename: string;
  opts: ProcessingOptions;
}): string {
  const {title, author, platform, mediaType, originalFilename, opts} = params;
  const {ext} = resolveOutputExtension(mediaType, opts, originalFilename);

  const clean = (s: string) =>
    s
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^\w\s-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  const maxTitleLen = opts.filenameStyle === 'basic' ? 58 : 30;
  const safeTitle = clean(title || originalFilename.replace(/\.[^.]+$/, '')).slice(0, maxTitleLen).trim() || 'veta';
  const safeAuthor = clean(author || '').slice(0, 18);
  const safePlatform = clean(platform || 'web').toLowerCase().replace(/\s+/g, '') || 'web';

  const isAudio = mediaType !== 'photo' && (opts.downloadMode === 'audio' || mediaType === 'audio');
  const specTag = isAudio
    ? opts.audioFormat === 'wav'
      ? 'wav'
      : opts.audioFormat === 'best'
        ? 'audio'
        : `${opts.audioFormat}_${opts.audioBitrate}k`
    : mediaType === 'photo'
      ? 'foto'
      : `${opts.videoQuality === 'max' ? 'max' : `${opts.videoQuality}p`}_${opts.videoCodec}${opts.downloadMode === 'mute' ? '_mute' : ''}`;

  const metaTag = opts.disableMetadata ? '_nometa' : '';

  let stem: string;
  switch (opts.filenameStyle) {
    case 'basic':
      stem = safeTitle;
      break;
    case 'classic':
      stem = `${safePlatform}_${safeTitle}_${specTag}`;
      break;
    case 'nerdy':
      stem = `${safePlatform}_${safeTitle}_${specTag}${metaTag}`;
      break;
    case 'pretty':
    default:
      stem = safeAuthor && safeAuthor.toLowerCase() !== safePlatform
        ? `${safeAuthor} - ${safeTitle} (${specTag.replace(/_/g, ' ')})`
        : `${safeTitle} (${specTag.replace(/_/g, ' ')})`;
      break;
  }

  const maxStem = 90;
  const trimmedStem = stem.length > maxStem ? stem.slice(0, maxStem) : stem;
  return sanitizeFilename(trimmedStem, ext).replace(/^_+|_+$/g, '') || `veta.${ext}`;
}

export async function downloadToTempFile(
  upstreamUrl: string,
  destPath: string,
  referer?: string,
): Promise<{contentType: string; bytesWritten: number}> {
  let currentUrl = await assertSafePublicUrl(upstreamUrl);
  let upstream: globalThis.Response | null = null;

  for (let hop = 0; hop < 4; hop++) {
    const headers: Record<string, string> = {
      'User-Agent': MOBILE_UA,
      Accept: '*/*',
    };
    if (referer) headers.Referer = referer;

    const attempt = await fetch(currentUrl.toString(), {
      method: 'GET',
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(30_000),
    });

    if (attempt.status >= 300 && attempt.status < 400) {
      const loc = attempt.headers.get('location');
      if (!loc) break;
      currentUrl = await assertSafePublicUrl(new URL(loc, currentUrl).toString());
      continue;
    }

    upstream = attempt;
    break;
  }

  if (!upstream || !upstream.ok || !upstream.body) {
    throw new Error('No se pudo obtener el archivo desde el origen.');
  }

  const contentType = (upstream.headers.get('content-type') || 'application/octet-stream').toLowerCase();
  if (contentType.includes('text/html') || contentType.includes('javascript')) {
    throw new Error('El origen no devolvió un archivo multimedia válido.');
  }

  const declaredLength = Number(upstream.headers.get('content-length') || 0);
  if (declaredLength > MAX_INPUT_BYTES) {
    throw new Error('El archivo supera el límite máximo permitido (120 MB) para conversión en servidor.');
  }

  let bytesWritten = 0;
  const nodeReadable = Readable.fromWeb(upstream.body as unknown as WebReadableStream);
  nodeReadable.on('data', (chunk: Buffer) => {
    bytesWritten += chunk.byteLength;
    if (bytesWritten > MAX_INPUT_BYTES) {
      nodeReadable.destroy(new Error('El archivo supera el límite máximo de 120 MB.'));
    }
  });

  await pipeline(nodeReadable, createWriteStream(destPath));
  return {contentType, bytesWritten};
}

async function fetchTextSafe(
  urlStr: string,
  referer?: string,
): Promise<{finalUrl: URL; text: string}> {
  let currentUrl = await assertSafePublicUrl(urlStr);
  for (let hop = 0; hop < 4; hop++) {
    const headers: Record<string, string> = {'User-Agent': MOBILE_UA, Accept: '*/*'};
    if (referer) headers.Referer = referer;
    const res = await fetch(currentUrl.toString(), {
      method: 'GET',
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      res.body?.cancel().catch(() => {});
      if (!loc) break;
      currentUrl = await assertSafePublicUrl(new URL(loc, currentUrl).toString());
      continue;
    }
    if (!res.ok) {
      throw new Error(`No se pudo descargar la lista de reproducción (HTTP ${res.status}).`);
    }
    const text = await res.text();
    if (text.length > 5 * 1024 * 1024) {
      throw new Error('La lista de reproducción HLS supera el tamaño permitido.');
    }
    return {finalUrl: currentUrl, text};
  }
  throw new Error('Demasiadas redirecciones al leer el stream HLS.');
}

async function downloadHlsToTempFile(
  playlistUrl: string,
  destPath: string,
  referer?: string,
): Promise<{contentType: string; bytesWritten: number}> {
  let {finalUrl, text} = await fetchTextSafe(playlistUrl, referer);

  // Follow master playlist to a concrete media variant
  if (text.includes('#EXT-X-STREAM-INF')) {
    const lines = text.split(/\r?\n/);
    const variants: Array<{bw: number; url: string}> = [];
    for (let i = 0; i < lines.length - 1; i++) {
      if (lines[i].startsWith('#EXT-X-STREAM-INF')) {
        const bw = Number(lines[i].match(/BANDWIDTH=(\d+)/)?.[1] || 0);
        const next = lines[i + 1].trim();
        if (next && !next.startsWith('#')) {
          variants.push({bw, url: new URL(next, finalUrl).toString()});
        }
      }
    }
    if (variants.length > 0) {
      variants.sort((a, b) => b.bw - a.bw);
      const nextRes = await fetchTextSafe(variants[0].url, referer);
      finalUrl = nextRes.finalUrl;
      text = nextRes.text;
    }
  }

  if (/URI=["']skd:\/\//i.test(text) || /METHOD=SAMPLE-AES/i.test(text)) {
    throw new Error('Este video usa cifrado DRM y no permite descarga directa.');
  }
  if (/#EXT-X-KEY:.*METHOD=(?!NONE)/i.test(text)) {
    throw new Error('Este stream HLS está cifrado y no se puede convertir directamente.');
  }

  const segments: string[] = [];
  let isFmp4 = false;
  const mapMatch = text.match(/#EXT-X-MAP:URI=["']([^"']+)["']/i);
  if (mapMatch?.[1]) {
    isFmp4 = true;
    segments.push(new URL(mapMatch[1], finalUrl).toString());
  }

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    segments.push(new URL(line, finalUrl).toString());
  }

  if (segments.length === 0) {
    throw new Error('La lista HLS no contiene segmentos descargables.');
  }

  const checkedHosts = new Set<string>();
  const out = createWriteStream(destPath);
  let bytesWritten = 0;

  try {
    for (let i = 0; i < segments.length; i += 4) {
      const batch = segments.slice(i, i + 4);
      const buffers = await Promise.all(
        batch.map(async (segUrl) => {
          const parsed = new URL(segUrl);
          if (!checkedHosts.has(parsed.hostname)) {
            await assertSafePublicUrl(segUrl);
            checkedHosts.add(parsed.hostname);
          }
          const headers: Record<string, string> = {'User-Agent': MOBILE_UA, Accept: '*/*'};
          if (referer) headers.Referer = referer;
          const res = await fetch(segUrl, {
            method: 'GET',
            headers,
            signal: AbortSignal.timeout(20_000),
          });
          if (!res.ok) {
            throw new Error(`No se pudo descargar un segmento del video (HTTP ${res.status}).`);
          }
          const ab = await res.arrayBuffer();
          return Buffer.from(ab);
        }),
      );

      for (const buf of buffers) {
        bytesWritten += buf.byteLength;
        if (bytesWritten > MAX_INPUT_BYTES) {
          throw new Error('El video supera el límite máximo permitido (120 MB).');
        }
        if (!out.write(buf)) {
          await new Promise<void>((resolve) => out.once('drain', resolve));
        }
      }
    }
  } finally {
    await new Promise<void>((resolve, reject) => {
      out.end((err?: Error | null) => (err ? reject(err) : resolve()));
    });
  }

  return {
    contentType: isFmp4 ? 'video/mp4' : 'video/mp2t',
    bytesWritten,
  };
}

export async function probeMedia(
  filePath: string,
  options?: {isHls?: boolean; referer?: string},
): Promise<MediaProbeInfo> {
  const ffprobeBin = await resolveFfprobeBinary();
  if (ffprobeBin && !options?.isHls) {
    try {
      const {stdout} = await execFileAsync(
        ffprobeBin,
        ['-v', 'error', '-show_streams', '-of', 'json', filePath],
        {timeout: 15_000, maxBuffer: 2 * 1024 * 1024},
      );
      const parsed = JSON.parse(stdout) as {
        streams?: Array<{
          codec_type?: string;
          codec_name?: string;
          width?: number;
          height?: number;
        }>;
      };
      const streams = parsed.streams || [];
      const v = streams.find((s) => s.codec_type === 'video');
      const a = streams.find((s) => s.codec_type === 'audio');
      return {
        width: Number(v?.width || 0),
        height: Number(v?.height || 0),
        videoCodec: String(v?.codec_name || '').toLowerCase(),
        audioCodec: String(a?.codec_name || '').toLowerCase(),
        hasVideo: Boolean(v),
        hasAudio: Boolean(a),
      };
    } catch {
      // fall through to ffmpeg stderr probe
    }
  }

  // Fallback: inspect stream details using the bundled ffmpeg binary
  const ffmpegBin = await resolveFfmpegBinary();
  if (ffmpegBin) {
    try {
      const probeArgs = options?.isHls
        ? [
            '-hide_banner',
            '-user_agent',
            MOBILE_UA,
            '-protocol_whitelist',
            'http,https,tcp,tls,crypto,httpproxy',
            ...(options.referer ? ['-headers', `Referer: ${options.referer}\r\n`] : []),
            '-i',
            filePath,
          ]
        : ['-hide_banner', '-i', filePath];
      await execFileAsync(ffmpegBin, probeArgs, {
        timeout: 15_000,
        maxBuffer: 2 * 1024 * 1024,
      });
    } catch (err) {
      const stderr = String((err as {stderr?: string})?.stderr || '');
      if (stderr) {
        const videoLine = stderr.match(/Stream #[^\n]*Video:\s*([a-zA-Z0-9_]+)[^\n]*/);
        const audioLine = stderr.match(/Stream #[^\n]*Audio:\s*([a-zA-Z0-9_]+)[^\n]*/);
        const dimMatch = videoLine?.[0]?.match(/\b(\d{2,5})x(\d{2,5})\b/);
        return {
          width: dimMatch ? Number(dimMatch[1]) : 0,
          height: dimMatch ? Number(dimMatch[2]) : 0,
          videoCodec: videoLine ? videoLine[1].toLowerCase() : '',
          audioCodec: audioLine ? audioLine[1].toLowerCase() : '',
          hasVideo: Boolean(videoLine),
          hasAudio: Boolean(audioLine),
        };
      }
    }
  }

  return {
    width: 0,
    height: 0,
    videoCodec: '',
    audioCodec: '',
    hasVideo: true,
    hasAudio: true,
  };
}

export interface ProcessedFileResult {
  workDir: string;
  filePath: string;
  contentType: string;
  filename: string;
  size: number;
  appliedSummary: string;
  cleanup: () => Promise<void>;
}

export async function processMediaFile(params: {
  sourceUrl: string;
  referer?: string;
  mediaType: 'video' | 'audio' | 'photo';
  filename: string;
  opts: ProcessingOptions;
}): Promise<ProcessedFileResult> {
  const {sourceUrl, referer, mediaType, filename, opts} = params;
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'veta-'));
  const cleanup = async () => {
    await fs.rm(workDir, {recursive: true, force: true}).catch(() => {});
  };

  try {
    const safeJoin = (name: string) => {
      const target = path.resolve(workDir, name);
      if (!target.startsWith(workDir + path.sep)) {
        throw new Error('Ruta temporal no válida.');
      }
      return target;
    };

    const ffmpegBin = await resolveFfmpegBinary();
    const hlsMode = mediaType !== 'photo' && isHlsUrl(sourceUrl);
    const inputPath = safeJoin('input_media');
    let inputMime = 'application/octet-stream';

    if (hlsMode) {
      const dl = await downloadHlsToTempFile(sourceUrl, inputPath, referer);
      inputMime = dl.contentType;
    } else {
      const dl = await downloadToTempFile(sourceUrl, inputPath, referer);
      inputMime = dl.contentType;
    }

    const buildOriginalFallback = async (reason: string): Promise<ProcessedFileResult> => {
      if (hlsMode) {
        throw new Error('No se pudo convertir este flujo HLS sin ffmpeg.');
      }
      const stat = await fs.stat(inputPath);
      const rawExt = filename.split('.').pop()?.toLowerCase() || (mediaType === 'audio' ? 'mp3' : mediaType === 'photo' ? 'jpg' : 'mp4');
      const guessed = guessExtFromMime(inputMime, rawExt);
      const baseStem = filename.replace(/\.[^.]+$/, '');
      const safeOriginalFilename = sanitizeFilename(baseStem, guessed.ext);
      return {
        workDir,
        filePath: inputPath,
        contentType: guessed.contentType,
        filename: safeOriginalFilename,
        size: stat.size,
        appliedSummary: reason,
        cleanup,
      };
    };

    // ── Photos: strip metadata only if requested and ffmpeg is available ────
    if (mediaType === 'photo') {
      const outInfo = resolveOutputExtension('photo', opts, filename);
      if (!opts.disableMetadata || !ffmpegBin) {
        const stat = await fs.stat(inputPath);
        return {
          workDir,
          filePath: inputPath,
          contentType: inputMime.startsWith('image/') ? inputMime : outInfo.contentType,
          filename,
          size: stat.size,
          appliedSummary: 'Imagen original',
          cleanup,
        };
      }
      const outPath = safeJoin(`output.${outInfo.ext}`);
      try {
        await execFileAsync(
          ffmpegBin,
          ['-y', '-i', inputPath, '-map_metadata', '-1', '-fflags', '+bitexact', outPath],
          {timeout: 30_000, maxBuffer: 2 * 1024 * 1024},
        );
      } catch (err) {
        if (isBinaryMissingError(err)) {
          return await buildOriginalFallback('Imagen original');
        }
        throw err;
      }
      const stat = await fs.stat(outPath);
      return {
        workDir,
        filePath: outPath,
        contentType: outInfo.contentType,
        filename,
        size: stat.size,
        appliedSummary: 'Imagen sin metadatos',
        cleanup,
      };
    }

    // If no ffmpeg binary is available anywhere, deliver the original file cleanly
    if (!ffmpegBin) {
      return await buildOriginalFallback(
        mediaType === 'audio' ? 'Audio original' : 'Archivo original (sin conversor disponible)',
      );
    }

    const probe = await probeMedia(inputPath);
    const outInfo = resolveOutputExtension(mediaType, opts, filename);
    const outPath = safeJoin(`output.${outInfo.ext}`);
    const args: string[] = ['-y', '-i', inputPath];

    // ── Audio extraction / conversion ───────────────────────────────────────
    if (opts.downloadMode === 'audio' || mediaType === 'audio') {
      if (!probe.hasAudio) {
        throw new Error('Este archivo no contiene ninguna pista de audio para extraer.');
      }
      args.push('-vn');

      let appliedSummary = '';
      if (opts.audioFormat === 'mp3') {
        args.push('-c:a', 'libmp3lame', '-b:a', `${opts.audioBitrate}k`);
        appliedSummary = `MP3 · ${opts.audioBitrate} kbps`;
      } else if (opts.audioFormat === 'ogg') {
        args.push('-c:a', 'libvorbis', '-b:a', `${opts.audioBitrate}k`);
        appliedSummary = `OGG · ${opts.audioBitrate} kbps`;
      } else if (opts.audioFormat === 'opus') {
        args.push('-c:a', 'libopus', '-b:a', `${opts.audioBitrate}k`);
        appliedSummary = `Opus · ${opts.audioBitrate} kbps`;
      } else if (opts.audioFormat === 'wav') {
        args.push('-c:a', 'pcm_s16le');
        appliedSummary = 'WAV sin compresión';
      } else {
        // best
        if (probe.audioCodec === 'aac') {
          args.push('-c:a', 'copy');
          appliedSummary = 'Audio original (AAC)';
        } else {
          args.push('-c:a', 'aac', '-b:a', '256k');
          appliedSummary = 'Audio alta calidad (M4A)';
        }
      }

      if (opts.disableMetadata) {
        args.push('-map_metadata', '-1', '-map_chapters', '-1', '-fflags', '+bitexact');
        appliedSummary += ' · Sin metadatos';
      }

      args.push(outPath);
      try {
        await execFileAsync(ffmpegBin, args, {
          timeout: FFMPEG_TIMEOUT_MS,
          maxBuffer: 4 * 1024 * 1024,
        });
      } catch (err) {
        if (isBinaryMissingError(err) && inputMime.startsWith('audio/')) {
          return await buildOriginalFallback('Audio original');
        }
        throw err;
      }

      const stat = await fs.stat(outPath);
      return {
        workDir,
        filePath: outPath,
        contentType: outInfo.contentType,
        filename,
        size: stat.size,
        appliedSummary,
        cleanup,
      };
    }

    // ── Video processing (resolution, codec, mute, metadata) ────────────────
    const targetHeight = opts.videoQuality === 'max' ? 0 : Number(opts.videoQuality);
    // For portrait videos (height > width), limit against the shorter side so
    // "720p" on a 9:16 TikTok produces 720x1280 rather than downscaling to 406x720!
    const isPortrait = probe.height > probe.width && probe.width > 0;
    const currentShortSide = isPortrait ? probe.width : probe.height;
    const needsScale = targetHeight > 0 && currentShortSide > targetHeight;

    const normalizedSourceCodec = probe.videoCodec.toLowerCase();
    const needsCodecEncode = normalizedSourceCodec !== opts.videoCodec;
    const shouldReencodeVideo = needsScale || needsCodecEncode;

    const summaryParts: string[] = [];

    if (shouldReencodeVideo) {
      if (needsScale) {
        if (isPortrait) {
          args.push('-vf', `scale='min(iw,${targetHeight})':-2`);
        } else {
          args.push('-vf', `scale=-2:'min(ih,${targetHeight})'`);
        }
        summaryParts.push(`${targetHeight}p`);
      } else {
        summaryParts.push(opts.videoQuality === 'max' ? 'Máx original' : `${opts.videoQuality}p`);
      }

      if (opts.videoCodec === 'h264') {
        args.push(
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-crf',
          '23',
          '-pix_fmt',
          'yuv420p',
          '-movflags',
          '+faststart',
        );
        summaryParts.push('H.264');
      } else if (opts.videoCodec === 'vp9') {
        args.push('-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '5', '-crf', '32', '-b:v', '0');
        summaryParts.push('VP9');
      } else {
        args.push(
          '-c:v',
          'libaom-av1',
          '-cpu-used',
          '8',
          '-crf',
          '34',
          '-b:v',
          '0',
          '-row-mt',
          '1',
          '-movflags',
          '+faststart',
        );
        summaryParts.push('AV1');
      }
    } else {
      args.push('-c:v', 'copy');
      if (outInfo.ext === 'mp4') {
        args.push('-movflags', '+faststart');
      }
      summaryParts.push(`${opts.videoQuality === 'max' ? 'Original' : `${opts.videoQuality}p`} · ${opts.videoCodec.toUpperCase()}`);
    }

    // Audio handling inside video
    if (opts.downloadMode === 'mute') {
      args.push('-an');
      summaryParts.push('Sin audio');
    } else if (probe.hasAudio) {
      if (outInfo.ext === 'webm') {
        if (probe.audioCodec === 'opus' || probe.audioCodec === 'vorbis') {
          args.push('-c:a', 'copy');
        } else {
          args.push('-c:a', 'libopus', '-b:a', '128k');
        }
      } else if (probe.audioCodec === 'aac' || probe.audioCodec === 'mp3') {
        args.push('-c:a', 'copy');
      } else {
        args.push('-c:a', 'aac', '-b:a', '160k');
      }
    }

    if (opts.disableMetadata) {
      args.push('-map_metadata', '-1', '-map_chapters', '-1', '-fflags', '+bitexact');
      summaryParts.push('Sin metadatos');
    }

    args.push(outPath);

    try {
      await execFileAsync(ffmpegBin, args, {
        timeout: FFMPEG_TIMEOUT_MS,
        maxBuffer: 4 * 1024 * 1024,
      });
    } catch (err) {
      const killedBySig = (err as {signal?: string})?.signal === 'SIGSEGV';
      if (isBinaryMissingError(err) || killedBySig) {
        if (hlsMode && inputMime === 'video/mp2t') {
          const stat = await fs.stat(inputPath);
          const safeTs = sanitizeFilename(filename.replace(/\.[^.]+$/, ''), 'ts');
          return {
            workDir,
            filePath: inputPath,
            contentType: 'video/mp2t',
            filename: safeTs,
            size: stat.size,
            appliedSummary: 'Video HLS original (.ts)',
            cleanup,
          };
        }
        return await buildOriginalFallback('Video original');
      }
      throw err;
    }

    const stat = await fs.stat(outPath);
    return {
      workDir,
      filePath: outPath,
      contentType: outInfo.contentType,
      filename,
      size: stat.size,
      appliedSummary: summaryParts.join(' · '),
      cleanup,
    };
  } catch (err) {
    await cleanup();
    throw err;
  }
}
