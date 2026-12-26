import {useEffect, useRef, useState} from 'react';
import {
  AlertCircle,
  ArrowDownToLine,
  Check,
  ChevronRight,
  ClipboardPaste,
  ExternalLink,
  Film,
  Loader2,
  Music2,
  Share2,
  SlidersHorizontal,
  VolumeX,
  X,
} from 'lucide-react';
import type {
  DownloadMode,
  DownloadResult,
  DownloadSettings,
  HistoryItem,
  MediaInspection,
  VideoCodec,
  VideoQuality,
  AudioFormat,
  AudioBitrate,
} from '../types';
import {
  extractUrlFromText,
  formatQualitySummary,
  formatRelativeDate,
  isValidHttpUrl,
} from '../lib/platforms';
import {
  detectPlatformClientSide,
  downloadWithNativeAndroid,
  extractWithNativeAndroid,
  isNativeAndroidApp,
  shareNativeSavedFile,
  type NativeExtractResult,
  type NativeProgressEvent,
  type NativeSaveResult,
} from '../lib/nativeMediaBridge';
import {BottomSheet} from './BottomSheet';

interface DownloadViewProps {
  url: string;
  onUrlChange: (url: string) => void;
  settings: DownloadSettings;
  onSettingsChange: (patch: Partial<DownloadSettings>) => void;
  recentHistory: HistoryItem[];
  hasServerInstance: boolean;
  onOpenSettingsServer: () => void;
  onRecordHistory: (item: HistoryItem) => void;
  onSelectHistoryItem: (item: HistoryItem) => void;
  onNotify: (message: string) => void;
}

const MODE_OPTIONS: {value: DownloadMode; label: string; icon: typeof Film}[] = [
  {value: 'auto', label: 'Auto', icon: Film},
  {value: 'audio', label: 'Audio', icon: Music2},
  {value: 'mute', label: 'Silencio', icon: VolumeX},
];

const VIDEO_QUALITIES: VideoQuality[] = ['max', '2160', '1440', '1080', '720', '480', '360'];
const VIDEO_CODECS: {value: VideoCodec; label: string}[] = [
  {value: 'h264', label: 'H.264'},
  {value: 'av1', label: 'AV1'},
  {value: 'vp9', label: 'VP9'},
];
const AUDIO_FORMATS: {value: AudioFormat; label: string}[] = [
  {value: 'best', label: 'Original'},
  {value: 'mp3', label: 'MP3'},
  {value: 'ogg', label: 'OGG'},
  {value: 'wav', label: 'WAV'},
  {value: 'opus', label: 'Opus'},
];
const AUDIO_BITRATES: AudioBitrate[] = ['320', '256', '128', '96', '64'];

export function DownloadView({
  url,
  onUrlChange,
  settings,
  onSettingsChange,
  recentHistory,
  onOpenSettingsServer,
  onRecordHistory,
  onSelectHistoryItem,
  onNotify,
}: DownloadViewProps) {
  const [inspecting, setInspecting] = useState(false);
  const [inspection, setInspection] = useState<MediaInspection | null>(null);
  const [thumbFailed, setThumbFailed] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloadResult, setDownloadResult] = useState<DownloadResult | null>(null);
  const [feedback, setFeedback] = useState<{
    type: 'error' | 'no_instance' | 'info';
    code?: string;
    message: string;
  } | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [preparedKey, setPreparedKey] = useState('');
  const [preparedMap, setPreparedMap] = useState<
    Record<
      string,
      {
        readyUrl: string;
        filename: string;
        contentType: string;
        size: number;
        appliedSummary?: string;
      }
    >
  >({});
  const [saveState, setSaveState] = useState<{
    targetUrl: string;
    phase: 'preparing' | 'ready' | 'started' | 'sharing' | 'error';
    percent: number;
    totalBytes: number;
    appliedSummary?: string;
    readyUrl?: string;
    filename?: string;
    contentType?: string;
    error?: string;
  } | null>(null);
  const [nativePlan, setNativePlan] = useState<NativeExtractResult | null>(null);
  const [nativeSaving, setNativeSaving] = useState(false);
  const [nativeProgress, setNativeProgress] = useState<NativeProgressEvent | null>(null);
  const [nativeSaved, setNativeSaved] = useState<NativeSaveResult | null>(null);
  const nativeAndroid = isNativeAndroidApp();
  const lastInspectedRef = useRef<string>('');
  const inputRef = useRef<HTMLInputElement>(null);
  const readyCardRef = useRef<HTMLElement>(null);
  const preparingTokenRef = useRef<string>('');

  const canUseWebShare =
    typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  const currentOptionsKey = JSON.stringify({
    mode: settings.downloadMode,
    q: settings.videoQuality,
    c: settings.videoCodec,
    af: settings.audioFormat,
    ab: settings.audioBitrate,
    fs: settings.filenameStyle,
    dm: settings.disableMetadata,
  });

  useEffect(() => {
    if ((downloadResult || nativePlan) && preparedKey && preparedKey !== currentOptionsKey) {
      setDownloadResult(null);
      setNativePlan(null);
      setNativeProgress(null);
      setNativeSaved(null);
      setPreparedKey('');
      setSaveState(null);
      setPreparedMap({});
      preparingTokenRef.current = '';
      onNotify('Ajustes actualizados. Pulsa Preparar descarga para aplicarlos.');
    }
  }, [currentOptionsKey, downloadResult, nativePlan, preparedKey, onNotify]);

  const pulseHaptic = (ms = 14) => {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        navigator.vibrate(ms);
      } catch {
        // ignore if unsupported
      }
    }
  };

  const formatMb = (bytes: number) => {
    if (!bytes || bytes <= 0) return '';
    if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  const prepareStreamTarget = async (targetUrl: string, suggestedFilename?: string) => {
    if (!targetUrl.startsWith('/api/media/stream/')) {
      const extInfo = {
        readyUrl: targetUrl,
        filename: suggestedFilename || 'veta_archivo',
        contentType: 'application/octet-stream',
        size: 0,
      };
      setPreparedMap((prev) => ({...prev, [targetUrl]: extInfo}));
      setSaveState({
        targetUrl,
        phase: 'ready',
        percent: 100,
        totalBytes: 0,
        ...extInfo,
      });
      return;
    }

    const token = targetUrl.replace('/api/media/stream/', '').split('?')[0];
    if (preparingTokenRef.current === targetUrl) return;
    preparingTokenRef.current = targetUrl;

    setSaveState({
      targetUrl,
      phase: 'preparing',
      percent: 25,
      totalBytes: 0,
      filename: suggestedFilename,
    });

    try {
      const prepRes = await fetch(`/api/media/prepare/${token}`, {
        method: 'POST',
      });
      const prepJson = (await prepRes.json().catch(() => null)) as {
        ok?: boolean;
        filename?: string;
        contentType?: string;
        size?: number;
        appliedSummary?: string;
        downloadUrl?: string;
        error?: string;
      } | null;

      if (!prepRes.ok || !prepJson?.ok || !prepJson.downloadUrl) {
        setSaveState({
          targetUrl,
          phase: 'error',
          percent: 0,
          totalBytes: 0,
          error: prepJson?.error || 'No se pudo convertir el archivo para guardar.',
        });
        return;
      }

      const finalFilename = prepJson.filename || suggestedFilename || 'veta_archivo';
      const totalBytes = Number(prepJson.size || 0);
      const contentType = prepJson.contentType || 'application/octet-stream';
      const readyEntry = {
        readyUrl: prepJson.downloadUrl,
        filename: finalFilename,
        contentType,
        size: totalBytes,
        appliedSummary: prepJson.appliedSummary,
      };

      setPreparedMap((prev) => ({...prev, [targetUrl]: readyEntry}));
      setSaveState({
        targetUrl,
        phase: 'ready',
        percent: 100,
        totalBytes,
        appliedSummary: prepJson.appliedSummary,
        readyUrl: prepJson.downloadUrl,
        filename: finalFilename,
        contentType,
      });
    } catch (err) {
      setSaveState({
        targetUrl,
        phase: 'error',
        percent: 0,
        totalBytes: 0,
        error:
          err instanceof Error ? err.message : 'Ocurrió un error al preparar la descarga.',
      });
    } finally {
      if (preparingTokenRef.current === targetUrl) {
        preparingTokenRef.current = '';
      }
    }
  };

  // Auto-prepare the main file as soon as extraction finishes so the user's download tap is 100% synchronous
  useEffect(() => {
    const primaryUrl = downloadResult?.url;
    if (!primaryUrl || !primaryUrl.startsWith('/api/media/stream/')) return;
    if (preparedMap[primaryUrl]) return;
    if (preparingTokenRef.current === primaryUrl) return;
    if (saveState?.targetUrl === primaryUrl && saveState.phase === 'error') return;
    void prepareStreamTarget(primaryUrl, downloadResult.filename);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [downloadResult?.url]);

  const handleDirectDownloadClick = (
    targetUrl: string,
    readyInfo: {
      readyUrl: string;
      filename: string;
      contentType: string;
      size: number;
      appliedSummary?: string;
    },
  ) => {
    pulseHaptic(14);
    setSaveState({
      targetUrl,
      phase: 'started',
      percent: 100,
      totalBytes: readyInfo.size,
      appliedSummary: readyInfo.appliedSummary,
      readyUrl: readyInfo.readyUrl,
      filename: readyInfo.filename,
      contentType: readyInfo.contentType,
    });
    onNotify('Descarga iniciada · Revisa tus notificaciones o Descargas');
  };

  const handleShareFile = async (
    targetUrl: string,
    readyInfo: {
      readyUrl: string;
      filename: string;
      contentType: string;
      size: number;
      appliedSummary?: string;
    },
  ) => {
    pulseHaptic(12);
    if (typeof navigator === 'undefined' || typeof navigator.share !== 'function') {
      onNotify('Tu navegador no soporta Compartir. Usa Descargar ahora.');
      return;
    }

    setSaveState({
      targetUrl,
      phase: 'sharing',
      percent: 100,
      totalBytes: readyInfo.size,
      appliedSummary: readyInfo.appliedSummary,
      readyUrl: readyInfo.readyUrl,
      filename: readyInfo.filename,
      contentType: readyInfo.contentType,
    });

    try {
      const res = await fetch(readyInfo.readyUrl);
      if (!res.ok) throw new Error('No se pudo leer el archivo listo.');
      const blob = await res.blob();
      const file = new File([blob], readyInfo.filename || 'veta_archivo', {
        type: readyInfo.contentType || blob.type || 'application/octet-stream',
      });

      if (typeof navigator.canShare === 'function' && !navigator.canShare({files: [file]})) {
        onNotify('Tu navegador no permite compartir este tipo de archivo. Usa Descargar ahora.');
        setSaveState({
          targetUrl,
          phase: 'ready',
          percent: 100,
          totalBytes: readyInfo.size,
          appliedSummary: readyInfo.appliedSummary,
          readyUrl: readyInfo.readyUrl,
          filename: readyInfo.filename,
          contentType: readyInfo.contentType,
        });
        return;
      }

      await navigator.share({
        files: [file],
        title: readyInfo.filename,
      });

      setSaveState({
        targetUrl,
        phase: 'started',
        percent: 100,
        totalBytes: readyInfo.size,
        appliedSummary: readyInfo.appliedSummary,
        readyUrl: readyInfo.readyUrl,
        filename: readyInfo.filename,
        contentType: readyInfo.contentType,
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setSaveState({
          targetUrl,
          phase: 'ready',
          percent: 100,
          totalBytes: readyInfo.size,
          appliedSummary: readyInfo.appliedSummary,
          readyUrl: readyInfo.readyUrl,
          filename: readyInfo.filename,
          contentType: readyInfo.contentType,
        });
        return;
      }
      setSaveState({
        targetUrl,
        phase: 'ready',
        percent: 100,
        totalBytes: readyInfo.size,
        appliedSummary: readyInfo.appliedSummary,
        readyUrl: readyInfo.readyUrl,
        filename: readyInfo.filename,
        contentType: readyInfo.contentType,
      });
      onNotify('No se pudo abrir Compartir. Usa el botón Descargar ahora.');
    }
  };

  const normalizedCandidate = extractUrlFromText(url);
  const isUrlReady = Boolean(normalizedCandidate && isValidHttpUrl(normalizedCandidate));

  useEffect(() => {
    setThumbFailed(false);
  }, [inspection?.thumbnail]);

  useEffect(() => {
    if (!settings.autoInspect) return;
    if (!normalizedCandidate || !isValidHttpUrl(normalizedCandidate)) {
      setInspection(null);
      lastInspectedRef.current = '';
      return;
    }
    if (normalizedCandidate === lastInspectedRef.current) return;

    const timer = window.setTimeout(() => {
      void runInspect(normalizedCandidate);
    }, 450);

    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [normalizedCandidate, settings.autoInspect]);

  const runInspect = async (targetUrl: string) => {
    lastInspectedRef.current = targetUrl;
    setFeedback(null);
    setDownloadResult(null);
    setNativePlan(null);
    setNativeSaved(null);
    setNativeProgress(null);

    if (nativeAndroid) {
      const detected = detectPlatformClientSide(targetUrl);
      setInspection({
        platform: detected.platform,
        platformLabel: detected.platformLabel,
        normalizedUrl: targetUrl,
        title: `Enlace de ${detected.platformLabel}`,
        author: 'Extracción directa en tu Android',
        thumbnail: null,
        metadataSource: 'url',
      });
      return;
    }

    setInspecting(true);
    try {
      const res = await fetch('/api/media/inspect', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({url: targetUrl}),
      });
      const data = await res.json();
      if (data?.ok) {
        setInspection({
          platform: data.platform,
          platformLabel: data.platformLabel,
          normalizedUrl: data.normalizedUrl,
          title: data.title,
          author: data.author,
          thumbnail: data.thumbnail,
          metadataSource: data.metadataSource,
        });
      }
    } catch {
      // Quietly fail preview lookup; user can still submit download directly
    } finally {
      setInspecting(false);
    }
  };

  const handlePaste = async () => {
    try {
      if (!navigator.clipboard?.readText) {
        inputRef.current?.focus();
        onNotify('Mantén pulsado el campo para pegar el enlace.');
        return;
      }
      const clip = await navigator.clipboard.readText();
      const extracted = extractUrlFromText(clip);
      if (!extracted) {
        onNotify('El portapapeles no contiene un enlace válido.');
        return;
      }
      onUrlChange(extracted);
      setFeedback(null);
      setDownloadResult(null);
      setNativePlan(null);
      setNativeSaved(null);
      setNativeProgress(null);
      void runInspect(extracted);
    } catch {
      inputRef.current?.focus();
      onNotify('Permite el acceso al portapapeles o pega manualmente.');
    }
  };

  const handleClear = () => {
    onUrlChange('');
    setInspection(null);
    setDownloadResult(null);
    setNativePlan(null);
    setNativeSaved(null);
    setNativeProgress(null);
    setSaveState(null);
    setPreparedMap({});
    preparingTokenRef.current = '';
    setFeedback(null);
    lastInspectedRef.current = '';
    inputRef.current?.focus();
  };

  const handleNativeSaveNow = async (plan: NativeExtractResult) => {
    if (nativeSaving) return;
    pulseHaptic(14);
    setNativeSaving(true);
    setNativeSaved(null);
    setNativeProgress({
      phase: 'downloading_video',
      percent: 4,
      loadedBytes: 0,
      totalBytes: 0,
      label: 'Iniciando descarga directa en tu teléfono…',
    });

    try {
      const saved = await downloadWithNativeAndroid(plan, (ev) => {
        setNativeProgress(ev);
      });
      setNativeSaved(saved);
      setNativeProgress({
        phase: 'done',
        percent: 100,
        loadedBytes: saved.bytes,
        totalBytes: saved.bytes,
        label: `Guardado en ${saved.displayPath}`,
      });
      pulseHaptic(18);
      onNotify(`¡Guardado en ${saved.displayPath}!`);
    } catch (err) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : 'No se pudo guardar el archivo en Descargas.';
      setNativeProgress({
        phase: 'error',
        percent: 0,
        loadedBytes: 0,
        totalBytes: 0,
        label: msg,
      });
      onNotify(msg);
    } finally {
      setNativeSaving(false);
    }
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!normalizedCandidate || !isValidHttpUrl(normalizedCandidate)) {
      setFeedback({
        type: 'error',
        message: 'Pega un enlace válido que empiece con https:// o http://.',
      });
      return;
    }

    setDownloading(true);
    setFeedback(null);
    setDownloadResult(null);
    setNativePlan(null);
    setNativeSaved(null);
    setNativeProgress(null);
    setSaveState(null);
    setPreparedMap({});
    preparingTokenRef.current = '';

    let meta = inspection;
    if (!nativeAndroid && (!meta || meta.normalizedUrl !== normalizedCandidate)) {
      try {
        const inspectRes = await fetch('/api/media/inspect', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({url: normalizedCandidate}),
        });
        const inspectJson = await inspectRes.json();
        if (inspectJson?.ok) {
          meta = {
            platform: inspectJson.platform,
            platformLabel: inspectJson.platformLabel,
            normalizedUrl: inspectJson.normalizedUrl,
            title: inspectJson.title,
            author: inspectJson.author,
            thumbnail: inspectJson.thumbnail,
            metadataSource: inspectJson.metadataSource,
          };
          setInspection(meta);
        }
      } catch {
        // Proceed even if preview lookup is unavailable
      }
    }

    const detectedNative = nativeAndroid ? detectPlatformClientSide(normalizedCandidate) : null;
    const qualityLabel = formatQualitySummary(settings);
    const baseEntry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      url: normalizedCandidate,
      title: meta?.title || (detectedNative ? `Enlace de ${detectedNative.platformLabel}` : 'Enlace multimedia'),
      platform: meta?.platform || detectedNative?.platform || 'web',
      platformLabel: meta?.platformLabel || detectedNative?.platformLabel || 'Enlace web',
      author: meta?.author || '',
      thumbnail: meta?.thumbnail || null,
      mode: settings.downloadMode,
      qualityLabel,
      createdAt: new Date().toISOString(),
    };

    if (nativeAndroid) {
      try {
        const extracted = await extractWithNativeAndroid(normalizedCandidate, settings);
        setNativePlan(extracted);
        setPreparedKey(currentOptionsKey);
        setInspection({
          platform: detectedNative?.platform || 'youtube',
          platformLabel: extracted.platformLabel || detectedNative?.platformLabel || 'Multimedia',
          normalizedUrl: normalizedCandidate,
          title: extracted.title || baseEntry.title,
          author: extracted.author || '',
          thumbnail: extracted.thumbnail || null,
          metadataSource: 'oembed',
        });
        onRecordHistory({
          ...baseEntry,
          title: extracted.title || baseEntry.title,
          author: extracted.author || '',
          thumbnail: extracted.thumbnail || null,
          platformLabel: extracted.platformLabel || baseEntry.platformLabel,
          status: 'ready',
          filename: extracted.filename,
          message: `${extracted.appliedLabel} · Listo en dispositivo`,
        });
        window.setTimeout(() => {
          readyCardRef.current?.scrollIntoView({behavior: 'smooth', block: 'nearest'});
        }, 80);
        onNotify('¡Listo! Toca Guardar en Descargas para bajarlo a tu teléfono.');
      } catch (err) {
        const errorMsg =
          err instanceof Error && err.message
            ? err.message
            : 'No se pudo extraer este enlace desde el dispositivo.';
        setFeedback({
          type: 'error',
          message: errorMsg,
        });
        onRecordHistory({
          ...baseEntry,
          status: 'error',
          message: errorMsg,
        });
      } finally {
        setDownloading(false);
      }
      return;
    }

    try {
      const res = await fetch('/api/media/download', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          url: normalizedCandidate,
          instanceUrl: settings.instanceUrl.trim(),
          options: {
            downloadMode: settings.downloadMode,
            videoQuality: settings.videoQuality,
            videoCodec: settings.videoCodec,
            audioFormat: settings.audioFormat,
            audioBitrate: settings.audioBitrate,
            filenameStyle: settings.filenameStyle,
            disableMetadata: settings.disableMetadata,
          },
        }),
      });

      const data = await res.json().catch(() => null);

      if (!res.ok || !data?.ok) {
        const errorMsg =
          data?.error || 'No se pudo obtener un archivo descargable de ese enlace.';
        setFeedback({
          type: 'error',
          code: typeof data?.code === 'string' ? data.code : undefined,
          message: errorMsg,
        });
        onRecordHistory({
          ...baseEntry,
          status: 'error',
          message: errorMsg,
        });
        return;
      }

      const result: DownloadResult = {
        status: data.status,
        url: data.url,
        filename: data.filename,
        audio: data.audio,
        audioFilename: data.audioFilename,
        picker: data.picker,
        sourceEngine: data.sourceEngine,
        title: data.title,
        author: data.author,
        thumbnail: data.thumbnail,
      };
      setDownloadResult(result);
      setPreparedKey(currentOptionsKey);
      window.setTimeout(() => {
        readyCardRef.current?.scrollIntoView({behavior: 'smooth', block: 'nearest'});
      }, 80);

      const resolvedTitle = result.title || baseEntry.title;
      const resolvedAuthor = result.author || baseEntry.author;
      const resolvedThumb = result.thumbnail ?? baseEntry.thumbnail;

      if (result.title || result.thumbnail) {
        setInspection({
          platform: meta?.platform || result.sourceEngine || 'web',
          platformLabel: meta?.platformLabel || 'Multimedia',
          normalizedUrl: normalizedCandidate,
          title: resolvedTitle,
          author: resolvedAuthor,
          thumbnail: resolvedThumb,
          metadataSource: 'oembed',
        });
      }

      onRecordHistory({
        ...baseEntry,
        title: resolvedTitle,
        author: resolvedAuthor,
        thumbnail: resolvedThumb,
        status: 'ready',
        downloadUrl: result.url || result.audio || result.picker?.[0]?.url,
        filename: result.filename || result.audioFilename,
        message:
          result.status === 'picker'
            ? `${result.picker?.length || 0} archivos listos`
            : 'Listo para guardar',
      });

      if (result.url) {
        onNotify('Enlace listo. Convirtiendo archivo con tus ajustes…');
      }
    } catch {
      const msg = 'No hay conexión con el servicio. Verifica tu red e inténtalo de nuevo.';
      setFeedback({type: 'error', message: msg});
      onRecordHistory({
        ...baseEntry,
        status: 'error',
        message: msg,
      });
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Main downloader anchor */}
      <section className="rounded-3xl border border-[#E1E5EB] bg-white p-5 sm:p-6 dark:border-[#262B34] dark:bg-[#13161B]">
        <div className="mb-5">
          <h1 className="font-display text-2xl font-semibold tracking-tight text-balance sm:text-[28px]">
            Pega y descarga
          </h1>
          <p className="mt-1.5 text-sm leading-relaxed text-[#6B7280] dark:text-[#9CA3AF]">
            Sin claves ni registros. Pega el enlace de tu video, audio o imagen para guardarlo.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {/* URL input field with one-tap Paste / Clear */}
          <div className="flex items-center gap-2 rounded-2xl border border-[#E1E5EB] bg-[#F6F7F9] p-1.5 transition-colors focus-within:border-[#2E6BE6] dark:border-[#262B34] dark:bg-[#0B0D10]">
            <input
              ref={inputRef}
              type="url"
              inputMode="url"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              value={url}
              onChange={(e) => {
                onUrlChange(e.target.value);
                if (feedback) setFeedback(null);
              }}
              placeholder={
                nativeAndroid
                  ? 'https://youtube.com/... o tiktok.com/...'
                  : 'https://tiktok.com/... o x.com/...'
              }
              aria-label="Enlace de video o audio"
              className="min-h-[44px] min-w-0 flex-1 bg-transparent px-3 text-sm text-[#111827] placeholder:text-[#9CA3AF] focus:outline-none dark:text-[#F3F4F6] dark:placeholder:text-[#6B7280]"
            />
            {url ? (
              <button
                type="button"
                onClick={handleClear}
                aria-label="Limpiar enlace"
                className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-xl text-[#6B7280] transition-colors hover:bg-[#E1E5EB] hover:text-[#111827] dark:text-[#9CA3AF] dark:hover:bg-[#1A1E25] dark:hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handlePaste()}
                className="flex min-h-[44px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl bg-white px-3.5 text-xs font-semibold text-[#111827] transition-colors hover:bg-[#EEF1F4] active:scale-[0.98] dark:bg-[#1A1E25] dark:text-[#F3F4F6] dark:hover:bg-[#262B34]"
              >
                <ClipboardPaste className="h-4 w-4 shrink-0" />
                <span>Pegar</span>
              </button>
            )}
          </div>

          {/* Mode segmented control */}
          <div
            className="grid grid-cols-3 gap-1 rounded-2xl bg-[#EEF1F4] p-1 dark:bg-[#0B0D10]"
            role="radiogroup"
            aria-label="Modo de descarga"
          >
            {MODE_OPTIONS.map((opt) => {
              const Icon = opt.icon;
              const active = settings.downloadMode === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => onSettingsChange({downloadMode: opt.value})}
                  className={`flex min-h-[44px] items-center justify-center gap-1.5 whitespace-nowrap rounded-xl px-2 text-xs font-semibold transition-all active:scale-[0.98] ${
                    active
                      ? 'bg-white text-[#111827] shadow-sm dark:bg-[#1A1E25] dark:text-white'
                      : 'text-[#6B7280] hover:text-[#111827] dark:text-[#9CA3AF] dark:hover:text-white'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" />
                  <span>{opt.label}</span>
                </button>
              );
            })}
          </div>

          {/* Quick format selector trigger */}
          <button
            type="button"
            onClick={() => setSheetOpen(true)}
            className="flex min-h-[48px] w-full items-center justify-between gap-3 rounded-2xl border border-[#E1E5EB] px-4 text-left transition-colors hover:bg-[#F6F7F9] active:scale-[0.99] dark:border-[#262B34] dark:hover:bg-[#1A1E25]"
          >
            <div className="flex min-w-0 items-center gap-2.5">
              <SlidersHorizontal className="h-4 w-4 shrink-0 text-[#6B7280] dark:text-[#9CA3AF]" />
              <span className="truncate text-sm font-medium text-[#111827] dark:text-[#F3F4F6]">
                {formatQualitySummary(settings)}
              </span>
            </div>
            <ChevronRight className="h-4 w-4 shrink-0 text-[#9CA3AF]" />
          </button>

          {/* Primary CTA */}
          <button
            type="submit"
            disabled={downloading}
            onClick={() => {
              if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
                try {
                  navigator.vibrate(10);
                } catch {
                  // ignore
                }
              }
            }}
            className="flex min-h-[52px] w-full touch-manipulation select-none items-center justify-center gap-2 whitespace-nowrap rounded-2xl bg-[#2E6BE6] px-6 text-sm font-semibold text-white transition-all hover:bg-[#2557C2] active:scale-[0.97] active:brightness-95 disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2E6BE6] focus-visible:ring-offset-2 dark:focus-visible:ring-offset-[#13161B]"
          >
            {downloading ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Procesando enlace…</span>
              </>
            ) : (
              <>
                <ArrowDownToLine className="h-4 w-4" />
                <span>{isUrlReady ? 'Preparar descarga' : 'Descargar'}</span>
              </>
            )}
          </button>
        </form>

      </section>

      {/* Live inspected preview */}
      {(inspecting || inspection) && (
        <section className="rounded-3xl border border-[#E1E5EB] bg-white p-4 dark:border-[#262B34] dark:bg-[#13161B]">
          {inspecting && !inspection ? (
            <div className="flex items-center gap-3 py-2 text-sm text-[#6B7280] dark:text-[#9CA3AF]">
              <Loader2 className="h-4 w-4 animate-spin text-[#2E6BE6]" />
              <span>Identificando plataforma y título…</span>
            </div>
          ) : (
            inspection && (
              <div className="flex items-center gap-3.5">
                {inspection.thumbnail && !thumbFailed ? (
                  <img
                    src={inspection.thumbnail}
                    alt={inspection.title}
                    referrerPolicy="no-referrer"
                    onError={() => setThumbFailed(true)}
                    className="h-16 w-24 shrink-0 rounded-xl bg-[#EEF1F4] object-cover dark:bg-[#1A1E25]"
                  />
                ) : (
                  <div className="flex h-16 w-24 shrink-0 items-center justify-center rounded-xl bg-[#EEF1F4] text-[#6B7280] dark:bg-[#1A1E25] dark:text-[#9CA3AF]">
                    {settings.downloadMode === 'audio' ? (
                      <Music2 className="h-6 w-6" />
                    ) : (
                      <Film className="h-6 w-6" />
                    )}
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-[#111827] dark:text-[#F3F4F6]">
                    {inspection.title}
                  </p>
                  <p className="mt-1 truncate text-xs text-[#6B7280] dark:text-[#9CA3AF]">
                    {inspection.platformLabel}
                    {inspection.author && inspection.author !== inspection.platformLabel
                      ? ` · ${inspection.author}`
                      : ''}
                    {inspection.metadataSource === 'oembed' ? ' · Vista previa real' : ''}
                  </p>
                </div>
              </div>
            )
          )}
        </section>
      )}

      {/* Calm error feedback */}
      {feedback && (
        <section
          role="alert"
          className="rounded-2xl border border-[#E1E5EB] bg-white p-4 dark:border-[#262B34] dark:bg-[#13161B]"
        >
          <div className="flex items-start gap-3">
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-amber-500" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-[#111827] dark:text-[#F3F4F6]">
                No se pudo extraer este enlace
              </p>
              <p className="mt-1 text-xs leading-relaxed text-[#6B7280] dark:text-[#9CA3AF]">
                {feedback.message}
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                {normalizedCandidate && isValidHttpUrl(normalizedCandidate) && (
                  <a
                    href="https://cobalt.tools/"
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => {
                      pulseHaptic(12);
                      if (navigator.clipboard?.writeText) {
                        void navigator.clipboard.writeText(normalizedCandidate).then(
                          () => onNotify('Enlace copiado. Pégalo en Cobalt Web para descargarlo.'),
                          () => {},
                        );
                      }
                    }}
                    className="flex min-h-[42px] touch-manipulation select-none items-center gap-1.5 rounded-xl bg-[#2E6BE6] px-4 text-xs font-semibold text-white transition-all hover:bg-[#2557C2] active:scale-[0.97]"
                  >
                    <span>Copiar y abrir en Cobalt Web</span>
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                )}
                {normalizedCandidate && isValidHttpUrl(normalizedCandidate) && (
                  <a
                    href={normalizedCandidate}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex min-h-[42px] items-center gap-1.5 rounded-xl bg-[#EEF1F4] px-3.5 text-xs font-semibold text-[#111827] transition-colors hover:bg-[#E1E5EB] dark:bg-[#1A1E25] dark:text-white dark:hover:bg-[#262B34]"
                  >
                    <span>Abrir enlace</span>
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                )}
                <button
                  type="button"
                  onClick={onOpenSettingsServer}
                  className="flex min-h-[42px] items-center gap-1 rounded-xl px-3 text-xs font-semibold text-[#6B7280] hover:underline dark:text-[#9CA3AF]"
                >
                  <span>Servidor propio</span>
                </button>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Native Android on-device download card */}
      {nativePlan && (
        <section
          ref={readyCardRef}
          className="rounded-3xl border border-[#E1E5EB] bg-white p-5 dark:border-[#262B34] dark:bg-[#13161B]"
        >
          <div className="flex items-center gap-2 text-sm font-semibold text-[#111827] dark:text-[#F3F4F6]">
            <Check className="h-4 w-4 text-emerald-500" />
            <span>
              {nativeSaved ? 'Guardado en tu teléfono' : 'Listo para guardar en tu teléfono'}
            </span>
          </div>

          <div className="mt-4 space-y-3">
            <p className="truncate font-mono text-xs text-[#6B7280] dark:text-[#9CA3AF]">
              {nativeSaved?.filename || nativePlan.filename}
            </p>
            <p className="text-xs text-[#6B7280] dark:text-[#9CA3AF]">
              Formato: {nativePlan.appliedLabel}
              {nativePlan.needsMux && !nativePlan.stripAudio ? ' · Unión automática en tu Android' : ''}
            </p>

            {nativeSaving && nativeProgress && (
              <div className="space-y-2 rounded-2xl border border-[#2E6BE6]/30 bg-[#2E6BE6]/8 p-3.5 dark:bg-[#2E6BE6]/12">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="flex min-w-0 items-center gap-2 font-medium text-[#111827] dark:text-[#F3F4F6]">
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#2E6BE6]" />
                    <span className="truncate">{nativeProgress.label}</span>
                  </span>
                  <span className="shrink-0 font-mono font-semibold tabular-nums text-[#2E6BE6]">
                    {nativeProgress.percent}%
                  </span>
                </div>
                <div className="h-2.5 w-full overflow-hidden rounded-full bg-[#DCE4F5] dark:bg-[#1A1E25]">
                  <div
                    className="h-full rounded-full bg-[#2E6BE6] transition-all duration-200"
                    style={{width: `${Math.max(4, Math.min(100, nativeProgress.percent))}%`}}
                  />
                </div>
                {nativeProgress.totalBytes > 0 && (
                  <p className="text-right font-mono text-[11px] tabular-nums text-[#6B7280] dark:text-[#9CA3AF]">
                    {formatMb(nativeProgress.loadedBytes)} / {formatMb(nativeProgress.totalBytes)}
                  </p>
                )}
              </div>
            )}

            {nativeProgress?.phase === 'error' && !nativeSaving && (
              <p role="alert" className="text-xs leading-relaxed text-amber-600 dark:text-amber-400">
                {nativeProgress.label}
              </p>
            )}

            <button
              type="button"
              disabled={nativeSaving}
              onClick={() => void handleNativeSaveNow(nativePlan)}
              className="flex min-h-[52px] w-full touch-manipulation select-none items-center justify-center gap-2 rounded-2xl bg-emerald-600 px-4 text-sm font-semibold text-white transition-all hover:bg-emerald-700 active:scale-[0.97] active:brightness-95 disabled:opacity-60"
            >
              {nativeSaving ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Descargando y guardando…</span>
                </>
              ) : nativeSaved ? (
                <>
                  <Check className="h-4 w-4" />
                  <span>
                    Volver a guardar ({formatMb(nativeSaved.bytes)})
                  </span>
                </>
              ) : (
                <>
                  <ArrowDownToLine className="h-4 w-4" />
                  <span>Guardar en Descargas</span>
                </>
              )}
            </button>

            {nativeSaved && (
              <div className="space-y-2.5">
                <p className="text-center text-xs font-medium text-emerald-600 dark:text-emerald-400">
                  Guardado en {nativeSaved.displayPath} ({formatMb(nativeSaved.bytes)})
                </p>
                <button
                  type="button"
                  onClick={() =>
                    void shareNativeSavedFile(
                      nativeSaved.contentUri,
                      nativeSaved.mimeType,
                      nativeSaved.filename,
                    ).catch(() => onNotify('No se pudo abrir el menú Compartir.'))
                  }
                  className="flex min-h-[46px] w-full touch-manipulation select-none items-center justify-center gap-2 rounded-xl border border-[#E1E5EB] bg-[#F6F7F9] px-4 text-xs font-semibold text-[#111827] transition-all hover:bg-[#EEF1F4] active:scale-[0.97] dark:border-[#262B34] dark:bg-[#1A1E25] dark:text-[#F3F4F6] dark:hover:bg-[#262B34]"
                >
                  <Share2 className="h-4 w-4 text-[#2E6BE6]" />
                  <span>Compartir / Abrir archivo</span>
                </button>
              </div>
            )}
          </div>
        </section>
      )}

      {/* Ready download result */}
      {downloadResult && (
        <section
          ref={readyCardRef}
          className="rounded-3xl border border-[#E1E5EB] bg-white p-5 dark:border-[#262B34] dark:bg-[#13161B]"
        >
          <div className="flex items-center gap-2 text-sm font-semibold text-[#111827] dark:text-[#F3F4F6]">
            <Check className="h-4 w-4 text-emerald-500" />
            <span>
              {downloadResult.status === 'picker'
                ? 'Selecciona el archivo que quieres guardar'
                : 'Archivo listo para descargar'}
            </span>
          </div>

          {downloadResult.url && (() => {
            const targetUrl = downloadResult.url!;
            const isExternal = !targetUrl.startsWith('/api/media/stream/');
            const readyInfo =
              preparedMap[targetUrl] ||
              (isExternal
                ? {
                    readyUrl: targetUrl,
                    filename: downloadResult.filename || 'veta_archivo',
                    contentType: 'application/octet-stream',
                    size: 0,
                  }
                : null);
            const isActiveTarget = saveState?.targetUrl === targetUrl;
            const preparing = !readyInfo && (!isActiveTarget || saveState.phase === 'preparing');
            const sharing = isActiveTarget && saveState.phase === 'sharing';
            const started = isActiveTarget && saveState.phase === 'started';
            const failed = isActiveTarget && saveState.phase === 'error';
            const displayFilename = readyInfo?.filename || downloadResult.filename;
            const sizeLabel = readyInfo?.size ? formatMb(readyInfo.size) : '';

            return (
              <div className="mt-4 space-y-3">
                {displayFilename && (
                  <p className="truncate font-mono text-xs text-[#6B7280] dark:text-[#9CA3AF]">
                    {displayFilename}
                  </p>
                )}
                <p className="text-xs text-[#6B7280] dark:text-[#9CA3AF]">
                  {readyInfo?.appliedSummary
                    ? `Aplicado: ${readyInfo.appliedSummary}`
                    : `Se aplicará: ${formatQualitySummary(settings)}${settings.disableMetadata ? ' · Sin metadatos' : ''}`}
                </p>

                {preparing && (
                  <div className="space-y-2.5">
                    <div className="flex min-h-[52px] w-full items-center justify-center gap-2 rounded-2xl bg-[#2E6BE6]/15 px-4 text-sm font-semibold text-[#2E6BE6] dark:bg-[#2E6BE6]/20 dark:text-[#7FA8FF]">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>Convirtiendo con tus ajustes…</span>
                    </div>
                    <div className="h-2 w-full overflow-hidden rounded-full bg-[#EEF1F4] dark:bg-[#1A1E25]">
                      <div className="h-full w-2/3 animate-pulse rounded-full bg-[#2E6BE6]" />
                    </div>
                    <p className="text-center text-[11px] text-[#6B7280] dark:text-[#9CA3AF]">
                      Preparando el archivo en el servidor para que descargue al instante al tocar.
                    </p>
                  </div>
                )}

                {readyInfo && (
                  <div className="space-y-2.5">
                    <a
                      href={readyInfo.readyUrl}
                      download={readyInfo.filename || true}
                      target={isExternal ? '_blank' : undefined}
                      rel={isExternal ? 'noopener noreferrer' : undefined}
                      onClick={() => handleDirectDownloadClick(targetUrl, readyInfo)}
                      className="flex min-h-[52px] w-full touch-manipulation select-none items-center justify-center gap-2 rounded-2xl bg-emerald-600 px-4 text-sm font-semibold text-white transition-all hover:bg-emerald-700 active:scale-[0.97] active:brightness-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-[#13161B]"
                    >
                      {started ? <Check className="h-4 w-4" /> : <ArrowDownToLine className="h-4 w-4" />}
                      <span className="tabular-nums">
                        {started
                          ? `Volver a descargar${sizeLabel ? ` (${sizeLabel})` : ''}`
                          : `Descargar ahora${sizeLabel ? ` (${sizeLabel})` : ''}`}
                      </span>
                    </a>

                    {!isExternal && canUseWebShare && (
                      <button
                        type="button"
                        disabled={sharing}
                        onClick={() => void handleShareFile(targetUrl, readyInfo)}
                        className="flex min-h-[46px] w-full touch-manipulation select-none items-center justify-center gap-2 rounded-xl border border-[#E1E5EB] bg-[#F6F7F9] px-4 text-xs font-semibold text-[#111827] transition-all hover:bg-[#EEF1F4] active:scale-[0.97] active:brightness-95 disabled:opacity-70 dark:border-[#262B34] dark:bg-[#1A1E25] dark:text-[#F3F4F6] dark:hover:bg-[#262B34]"
                      >
                        {sharing ? (
                          <>
                            <Loader2 className="h-4 w-4 animate-spin text-[#2E6BE6]" />
                            <span>Abriendo menú Compartir…</span>
                          </>
                        ) : (
                          <>
                            <Share2 className="h-4 w-4 text-[#2E6BE6]" />
                            <span>Compartir / Guardar en galería</span>
                          </>
                        )}
                      </button>
                    )}

                    {started && !isExternal && (
                      <div className="space-y-1 text-center">
                        <p className="text-xs text-emerald-600 dark:text-emerald-400">
                          Descarga iniciada · Revisa tus notificaciones o la carpeta Descargas.
                        </p>
                        <a
                          href={readyInfo.readyUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex min-h-[36px] items-center gap-1.5 text-xs font-semibold text-[#2E6BE6] hover:underline"
                        >
                          <span>¿No inició? Abrir enlace directo</span>
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      </div>
                    )}
                  </div>
                )}

                {failed && (
                  <div className="space-y-2.5">
                    <p
                      role="alert"
                      className="text-xs leading-relaxed text-amber-600 dark:text-amber-400"
                    >
                      {saveState.error}
                    </p>
                    <button
                      type="button"
                      onClick={() => void prepareStreamTarget(targetUrl, downloadResult.filename)}
                      className="flex min-h-[46px] w-full touch-manipulation select-none items-center justify-center gap-2 rounded-xl bg-[#2E6BE6] px-4 text-xs font-semibold text-white transition-all hover:bg-[#2557C2] active:scale-[0.97]"
                    >
                      <span>Reintentar conversión</span>
                    </button>
                  </div>
                )}
              </div>
            );
          })()}

          {downloadResult.status === 'picker' && downloadResult.picker && (() => {
            const activePickerItem = downloadResult.picker.find(
              (item) => saveState?.targetUrl === item.url && preparedMap[item.url],
            );
            const activeReady = activePickerItem ? preparedMap[activePickerItem.url] : null;
            return (
              <div className="mt-4 space-y-3">
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                  {downloadResult.picker.map((item, idx) => {
                    const itemReady = preparedMap[item.url];
                    const busy =
                      saveState?.targetUrl === item.url && saveState.phase === 'preparing';
                    const started =
                      saveState?.targetUrl === item.url && saveState.phase === 'started';
                    return (
                      <button
                        key={`${item.url}-${idx}`}
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          pulseHaptic(10);
                          if (!itemReady) {
                            void prepareStreamTarget(item.url, item.filename);
                          } else {
                            setSaveState({
                              targetUrl: item.url,
                              phase: 'ready',
                              percent: 100,
                              totalBytes: itemReady.size,
                              appliedSummary: itemReady.appliedSummary,
                              readyUrl: itemReady.readyUrl,
                              filename: itemReady.filename,
                              contentType: itemReady.contentType,
                            });
                          }
                        }}
                        className={`group touch-manipulation select-none overflow-hidden rounded-2xl border bg-[#F6F7F9] text-left transition-all active:scale-[0.97] disabled:opacity-75 dark:bg-[#0B0D10] ${
                          saveState?.targetUrl === item.url
                            ? 'border-[#2E6BE6]'
                            : 'border-[#E1E5EB] hover:border-[#2E6BE6] dark:border-[#262B34]'
                        }`}
                      >
                        {item.thumb ? (
                          <img
                            src={item.thumb}
                            alt={`Archivo ${idx + 1}`}
                            referrerPolicy="no-referrer"
                            className="aspect-square w-full object-cover"
                          />
                        ) : (
                          <div className="flex aspect-square items-center justify-center text-[#6B7280] dark:text-[#9CA3AF]">
                            <Film className="h-6 w-6" />
                          </div>
                        )}
                        <div className="flex items-center justify-between px-3 py-2 text-xs font-medium">
                          <span className="capitalize">{item.type}</span>
                          {busy ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin text-[#2E6BE6]" />
                          ) : started || itemReady ? (
                            <Check className="h-3.5 w-3.5 text-emerald-500" />
                          ) : (
                            <ArrowDownToLine className="h-3.5 w-3.5 text-[#2E6BE6]" />
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>

                {activePickerItem && activeReady && (
                  <a
                    href={activeReady.readyUrl}
                    download={activeReady.filename || true}
                    onClick={() => handleDirectDownloadClick(activePickerItem.url, activeReady)}
                    className="flex min-h-[50px] w-full touch-manipulation select-none items-center justify-center gap-2 rounded-2xl bg-emerald-600 px-4 text-sm font-semibold text-white transition-all hover:bg-emerald-700 active:scale-[0.97]"
                  >
                    <ArrowDownToLine className="h-4 w-4" />
                    <span className="tabular-nums">
                      Descargar ahora{activeReady.size ? ` (${formatMb(activeReady.size)})` : ''}
                    </span>
                  </a>
                )}

                {saveState?.phase === 'error' &&
                  downloadResult.picker.some((p) => p.url === saveState.targetUrl) && (
                    <p role="alert" className="text-xs text-amber-600 dark:text-amber-400">
                      {saveState.error}
                    </p>
                  )}
              </div>
            );
          })()}

          {downloadResult.audio && (() => {
            const audioUrl = downloadResult.audio!;
            const audioReady = preparedMap[audioUrl];
            const audioBusy = saveState?.targetUrl === audioUrl && saveState.phase === 'preparing';
            const audioStarted = saveState?.targetUrl === audioUrl && saveState.phase === 'started';

            if (audioReady) {
              const audioSize = audioReady.size ? formatMb(audioReady.size) : '';
              return (
                <a
                  href={audioReady.readyUrl}
                  download={audioReady.filename || true}
                  onClick={() => handleDirectDownloadClick(audioUrl, audioReady)}
                  className="mt-3 flex min-h-[48px] w-full touch-manipulation select-none items-center justify-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-600/10 px-4 text-xs font-semibold text-emerald-700 transition-all hover:bg-emerald-600/20 active:scale-[0.97] dark:text-emerald-300"
                >
                  {audioStarted ? (
                    <Check className="h-4 w-4" />
                  ) : (
                    <Music2 className="h-4 w-4" />
                  )}
                  <span className="tabular-nums">
                    {audioStarted
                      ? `Volver a descargar audio${audioSize ? ` (${audioSize})` : ''}`
                      : `Descargar audio (${settings.audioFormat.toUpperCase()}${audioSize ? ` · ${audioSize}` : ''})`}
                  </span>
                </a>
              );
            }

            return (
              <button
                type="button"
                disabled={audioBusy}
                onClick={() => {
                  pulseHaptic(10);
                  void prepareStreamTarget(audioUrl, downloadResult.audioFilename);
                }}
                className="mt-3 flex min-h-[48px] w-full touch-manipulation select-none items-center justify-center gap-2 rounded-xl border border-[#E1E5EB] text-xs font-semibold text-[#111827] transition-all hover:bg-[#F6F7F9] active:scale-[0.97] disabled:opacity-75 dark:border-[#262B34] dark:text-[#F3F4F6] dark:hover:bg-[#1A1E25]"
              >
                {audioBusy ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin text-[#2E6BE6]" />
                    <span>Convirtiendo audio…</span>
                  </>
                ) : (
                  <>
                    <Music2 className="h-4 w-4 text-[#2E6BE6]" />
                    <span>Preparar solo audio ({settings.audioFormat.toUpperCase()})</span>
                  </>
                )}
              </button>
            );
          })()}
        </section>
      )}

      {/* Recent real activity or quiet supported platforms list */}
      {recentHistory.length > 0 ? (
        <section className="space-y-2">
          <h2 className="px-1 text-xs font-semibold text-[#6B7280] dark:text-[#9CA3AF]">
            Actividad reciente
          </h2>
          <div className="divide-y divide-[#E1E5EB] rounded-3xl border border-[#E1E5EB] bg-white dark:divide-[#262B34] dark:border-[#262B34] dark:bg-[#13161B]">
            {recentHistory.slice(0, 4).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectHistoryItem(item)}
                className="flex min-h-[64px] w-full items-center gap-3.5 px-4 py-3 text-left transition-colors first:rounded-t-3xl last:rounded-b-3xl hover:bg-[#F6F7F9] dark:hover:bg-[#1A1E25]"
              >
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#EEF1F4] text-[#4B5563] dark:bg-[#1A1E25] dark:text-[#9CA3AF]">
                  {item.mode === 'audio' ? (
                    <Music2 className="h-4 w-4" />
                  ) : (
                    <Film className="h-4 w-4" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-[#111827] dark:text-[#F3F4F6]">
                    {item.title}
                  </p>
                  <p className="mt-0.5 truncate text-xs text-[#6B7280] dark:text-[#9CA3AF]">
                    {item.platformLabel} · {item.qualityLabel} · {formatRelativeDate(item.createdAt)}
                  </p>
                </div>
                <ChevronRight className="h-4 w-4 shrink-0 text-[#9CA3AF]" />
              </button>
            ))}
          </div>
        </section>
      ) : (
        <section className="px-1 pt-2">
          <h2 className="text-xs font-semibold text-[#6B7280] dark:text-[#9CA3AF]">
            {nativeAndroid ? 'Motor nativo integrado en tu Android' : 'Listo para usar sin claves'}
          </h2>
          <p className="mt-1.5 text-xs leading-6 text-[#6B7280] dark:text-[#9CA3AF]">
            {nativeAndroid
              ? 'YouTube · YouTube Shorts · YouTube Music · TikTok · X / Twitter · Vimeo · SoundCloud · Enlaces directos MP4/MP3/JPG'
              : 'TikTok · Instagram · Facebook · X / Twitter · Vimeo · Dailymotion · SoundCloud · Bluesky · Enlaces directos MP4/MP3/JPG · Páginas web con video incrustado'}
          </p>
        </section>
      )}

      {/* Quick quality bottom sheet */}
      <BottomSheet
        open={sheetOpen}
        onClose={() => setSheetOpen(false)}
        title="Calidad y formato"
        subtitle="Se aplica de inmediato a la próxima descarga"
        footer={
          <button
            type="button"
            onClick={() => setSheetOpen(false)}
            className="min-h-[48px] w-full rounded-xl bg-[#2E6BE6] text-sm font-semibold text-white transition-colors hover:bg-[#2557C2]"
          >
            Listo
          </button>
        }
      >
        <div className="space-y-6">
          {settings.downloadMode !== 'audio' ? (
            <>
              <div>
                <p className="mb-2.5 text-xs font-semibold text-[#6B7280] dark:text-[#9CA3AF]">
                  Resolución de video
                </p>
                <div className="grid grid-cols-4 gap-2">
                  {VIDEO_QUALITIES.map((q) => {
                    const active = settings.videoQuality === q;
                    return (
                      <button
                        key={q}
                        type="button"
                        onClick={() => onSettingsChange({videoQuality: q})}
                        className={`min-h-[44px] rounded-xl font-mono text-xs font-medium tabular-nums transition-colors ${
                          active
                            ? 'bg-[#2E6BE6] text-white'
                            : 'bg-[#EEF1F4] text-[#111827] hover:bg-[#E1E5EB] dark:bg-[#1A1E25] dark:text-[#F3F4F6] dark:hover:bg-[#262B34]'
                        }`}
                      >
                        {q === 'max' ? 'Máx' : `${q}p`}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div>
                <p className="mb-2.5 text-xs font-semibold text-[#6B7280] dark:text-[#9CA3AF]">
                  Códec preferido
                </p>
                <div className="grid grid-cols-3 gap-2">
                  {VIDEO_CODECS.map((c) => {
                    const active = settings.videoCodec === c.value;
                    return (
                      <button
                        key={c.value}
                        type="button"
                        onClick={() => onSettingsChange({videoCodec: c.value})}
                        className={`min-h-[44px] rounded-xl text-xs font-semibold transition-colors ${
                          active
                            ? 'bg-[#2E6BE6] text-white'
                            : 'bg-[#EEF1F4] text-[#111827] hover:bg-[#E1E5EB] dark:bg-[#1A1E25] dark:text-[#F3F4F6] dark:hover:bg-[#262B34]'
                        }`}
                      >
                        {c.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          ) : (
            <>
              <div>
                <p className="mb-2.5 text-xs font-semibold text-[#6B7280] dark:text-[#9CA3AF]">
                  Formato de audio
                </p>
                <div className="grid grid-cols-3 gap-2">
                  {AUDIO_FORMATS.map((f) => {
                    const active = settings.audioFormat === f.value;
                    return (
                      <button
                        key={f.value}
                        type="button"
                        onClick={() => onSettingsChange({audioFormat: f.value})}
                        className={`min-h-[44px] rounded-xl text-xs font-semibold transition-colors ${
                          active
                            ? 'bg-[#2E6BE6] text-white'
                            : 'bg-[#EEF1F4] text-[#111827] hover:bg-[#E1E5EB] dark:bg-[#1A1E25] dark:text-[#F3F4F6] dark:hover:bg-[#262B34]'
                        }`}
                      >
                        {f.label}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div>
                <p className="mb-2.5 text-xs font-semibold text-[#6B7280] dark:text-[#9CA3AF]">
                  Calidad (bitrate)
                </p>
                <div className="grid grid-cols-5 gap-2">
                  {AUDIO_BITRATES.map((b) => {
                    const active = settings.audioBitrate === b;
                    return (
                      <button
                        key={b}
                        type="button"
                        onClick={() => onSettingsChange({audioBitrate: b})}
                        className={`min-h-[44px] rounded-xl font-mono text-xs font-medium tabular-nums transition-colors ${
                          active
                            ? 'bg-[#2E6BE6] text-white'
                            : 'bg-[#EEF1F4] text-[#111827] hover:bg-[#E1E5EB] dark:bg-[#1A1E25] dark:text-[#F3F4F6] dark:hover:bg-[#262B34]'
                        }`}
                      >
                        {b}
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          )}
        </div>
      </BottomSheet>
    </div>
  );
}
