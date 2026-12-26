import type {DownloadSettings} from '../types';

export const DEFAULT_SETTINGS: DownloadSettings = {
  downloadMode: 'auto',
  videoQuality: '1080',
  videoCodec: 'h264',
  audioFormat: 'mp3',
  audioBitrate: '128',
  filenameStyle: 'pretty',
  disableMetadata: false,
  instanceUrl: '',
  mobileOnlyGate: false,
  autoInspect: true,
};

export const CURRENT_BUNDLE_VERSION = '1.8.2';
export const CURRENT_BUNDLE_BUILD = 12;

export const SUPPORTED_SERVICES = [
  'YouTube',
  'TikTok',
  'Instagram',
  'X / Twitter',
  'Reddit',
  'Vimeo',
  'SoundCloud',
  'Twitch',
  'Pinterest',
  'Bluesky',
  'Facebook',
  'Dailymotion',
];

export function extractUrlFromText(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const match = trimmed.match(/https?:\/\/[^\s"'<>]+/i);
  if (match) return match[0];
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+\/\S*/i.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return null;
}

export function isValidHttpUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

export function formatQualitySummary(settings: DownloadSettings): string {
  if (settings.downloadMode === 'audio') {
    const fmt = settings.audioFormat === 'best' ? 'Audio original' : settings.audioFormat.toUpperCase();
    return `${fmt} · ${settings.audioBitrate} kbps`;
  }
  const q = settings.videoQuality === 'max' ? 'Máxima' : `${settings.videoQuality}p`;
  const suffix = settings.downloadMode === 'mute' ? ' · Sin audio' : '';
  return `${q} · ${settings.videoCodec.toUpperCase()}${suffix}`;
}

export function formatRelativeDate(iso: string): string {
  const date = new Date(iso);
  const diffSec = Math.floor((Date.now() - date.getTime()) / 1000);
  if (diffSec < 60) return 'Hace un momento';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `Hace ${diffMin} min`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `Hace ${diffHr} h`;
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays === 1) return 'Ayer';
  if (diffDays < 7) return `Hace ${diffDays} días`;
  return date.toLocaleDateString('es-MX', {day: 'numeric', month: 'short'});
}
