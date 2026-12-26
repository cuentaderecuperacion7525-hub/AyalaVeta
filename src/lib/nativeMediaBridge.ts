import {Capacitor, registerPlugin, type PluginListenerHandle} from '@capacitor/core';
import type {DownloadSettings} from '../types';

export interface NativeExtractResult {
  ok: boolean;
  title: string;
  author: string;
  thumbnail: string;
  platformLabel: string;
  filename: string;
  mimeType: string;
  outputFormat: string;
  appliedLabel: string;
  selectedHeight: number;
  needsMux: boolean;
  stripAudio: boolean;
  videoUrl: string;
  audioUrl: string;
  availableQualities?: Array<{height: number; resolution: string; codec: string}>;
}

export interface NativeSaveResult {
  ok: boolean;
  filename: string;
  displayPath: string;
  bytes: number;
  contentUri: string;
  mimeType: string;
}

export interface NativeProgressEvent {
  phase: 'downloading_video' | 'downloading_audio' | 'downloading' | 'muxing' | 'saving' | 'done' | 'error';
  percent: number;
  loadedBytes: number;
  totalBytes: number;
  label: string;
}

interface VetaMediaPluginInterface {
  getPendingShare(): Promise<{url: string}>;
  extractMedia(options: {
    url: string;
    mode: string;
    quality: string;
    codec: string;
    audioFormat: string;
    filenameStyle: string;
  }): Promise<NativeExtractResult>;
  downloadAndSave(options: {
    videoUrl: string;
    audioUrl: string;
    filename: string;
    mimeType: string;
    outputFormat: string;
    needsMux: boolean;
    stripAudio: boolean;
  }): Promise<NativeSaveResult>;
  shareFile(options: {
    contentUri: string;
    mimeType: string;
    title: string;
  }): Promise<void>;
  addListener(
    eventName: 'nativeProgress',
    listenerFunc: (data: NativeProgressEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'nativeShareReceived',
    listenerFunc: (data: {url: string}) => void,
  ): Promise<PluginListenerHandle>;
}

const VetaMedia = registerPlugin<VetaMediaPluginInterface>('VetaMedia');

export function isNativeAndroidApp(): boolean {
  try {
    return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
  } catch {
    return false;
  }
}

export function detectPlatformClientSide(rawUrl: string): {
  platform: string;
  platformLabel: string;
} {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase().replace(/^(www\.|m\.|mobile\.)/, '');
    if (host.includes('youtube.com') || host === 'youtu.be') {
      return {platform: 'youtube', platformLabel: 'YouTube'};
    }
    if (host.includes('tiktok.com')) {
      return {platform: 'tiktok', platformLabel: 'TikTok'};
    }
    if (host.includes('instagram.com') || host === 'instagr.am') {
      return {platform: 'instagram', platformLabel: 'Instagram'};
    }
    if (host === 'x.com' || host === 'twitter.com' || host === 'fxtwitter.com' || host === 'vxtwitter.com') {
      return {platform: 'x', platformLabel: 'X / Twitter'};
    }
    if (host.includes('facebook.com') || host === 'fb.watch') {
      return {platform: 'facebook', platformLabel: 'Facebook'};
    }
    if (host.includes('vimeo.com')) {
      return {platform: 'vimeo', platformLabel: 'Vimeo'};
    }
    if (host.includes('soundcloud.com')) {
      return {platform: 'soundcloud', platformLabel: 'SoundCloud'};
    }
    if (host.includes('dailymotion.com') || host === 'dai.ly') {
      return {platform: 'dailymotion', platformLabel: 'Dailymotion'};
    }
    return {platform: 'web', platformLabel: host || 'Enlace web'};
  } catch {
    return {platform: 'web', platformLabel: 'Enlace web'};
  }
}

export async function consumeNativeSharedUrl(): Promise<string | null> {
  if (!isNativeAndroidApp()) return null;
  try {
    const res = await VetaMedia.getPendingShare();
    const cleaned = res?.url?.trim();
    return cleaned || null;
  } catch {
    return null;
  }
}

export async function addNativeShareListener(
  cb: (url: string) => void,
): Promise<(() => void) | null> {
  if (!isNativeAndroidApp()) return null;
  try {
    const handle = await VetaMedia.addListener('nativeShareReceived', (data) => {
      if (data?.url?.trim()) {
        cb(data.url.trim());
      }
    });
    return () => {
      void handle.remove();
    };
  } catch {
    return null;
  }
}

export async function extractWithNativeAndroid(
  url: string,
  settings: DownloadSettings,
): Promise<NativeExtractResult> {
  return VetaMedia.extractMedia({
    url,
    mode: settings.downloadMode,
    quality: settings.videoQuality,
    codec: settings.videoCodec,
    audioFormat: settings.audioFormat,
    filenameStyle: settings.filenameStyle,
  });
}

export async function downloadWithNativeAndroid(
  plan: NativeExtractResult,
  onProgress?: (event: NativeProgressEvent) => void,
): Promise<NativeSaveResult> {
  let listenerHandle: PluginListenerHandle | null = null;
  if (onProgress) {
    try {
      listenerHandle = await VetaMedia.addListener('nativeProgress', onProgress);
    } catch {
      listenerHandle = null;
    }
  }
  try {
    return await VetaMedia.downloadAndSave({
      videoUrl: plan.videoUrl || '',
      audioUrl: plan.audioUrl || '',
      filename: plan.filename,
      mimeType: plan.mimeType,
      outputFormat: plan.outputFormat,
      needsMux: Boolean(plan.needsMux),
      stripAudio: Boolean(plan.stripAudio),
    });
  } finally {
    if (listenerHandle) {
      await listenerHandle.remove().catch(() => undefined);
    }
  }
}

export async function shareNativeSavedFile(
  contentUri: string,
  mimeType: string,
  title: string,
): Promise<void> {
  await VetaMedia.shareFile({contentUri, mimeType, title});
}
