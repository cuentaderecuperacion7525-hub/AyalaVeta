export type AppTab = 'download' | 'history' | 'settings' | 'app';

export type DownloadMode = 'auto' | 'audio' | 'mute';
export type VideoQuality = 'max' | '2160' | '1440' | '1080' | '720' | '480' | '360';
export type VideoCodec = 'h264' | 'av1' | 'vp9';
export type AudioFormat = 'best' | 'mp3' | 'ogg' | 'wav' | 'opus';
export type AudioBitrate = '320' | '256' | '128' | '96' | '64';
export type FilenameStyle = 'classic' | 'pretty' | 'basic' | 'nerdy';

export interface DownloadSettings {
  downloadMode: DownloadMode;
  videoQuality: VideoQuality;
  videoCodec: VideoCodec;
  audioFormat: AudioFormat;
  audioBitrate: AudioBitrate;
  filenameStyle: FilenameStyle;
  disableMetadata: boolean;
  instanceUrl: string;
  mobileOnlyGate: boolean;
  autoInspect: boolean;
}

export interface MediaInspection {
  platform: string;
  platformLabel: string;
  normalizedUrl: string;
  title: string;
  author: string;
  thumbnail: string | null;
  metadataSource: 'oembed' | 'url';
}

export interface PickerItem {
  type: string;
  url: string;
  thumb?: string;
  filename?: string;
}

export interface DownloadResult {
  status: 'tunnel' | 'redirect' | 'picker';
  url?: string;
  filename?: string;
  audio?: string;
  audioFilename?: string;
  picker?: PickerItem[];
  sourceEngine?: string;
  title?: string;
  author?: string;
  thumbnail?: string | null;
}

export interface HistoryItem {
  id: string;
  url: string;
  title: string;
  platform: string;
  platformLabel: string;
  author: string;
  thumbnail: string | null;
  mode: DownloadMode;
  qualityLabel: string;
  status: 'ready' | 'pending_server' | 'error';
  message?: string;
  downloadUrl?: string;
  filename?: string;
  createdAt: string;
}

export interface ChangelogEntry {
  version: string;
  build: number;
  date: string;
  title: string;
  changes: string[];
}

export interface AppVersionInfo {
  appName: string;
  version: string;
  build: number;
  channel: string;
  releaseDate: string;
  packageId: string;
  minAndroidSdk: number;
  summary: string;
  changelog: ChangelogEntry[];
  hasDefaultInstance?: boolean;
}

export interface InstanceCheckResult {
  ok: boolean;
  origin?: string;
  latencyMs?: number;
  version?: string;
  services?: string[];
  error?: string;
}
