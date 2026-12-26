import {useState} from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  DownloadCloud,
  Loader2,
  RefreshCw,
  Share2,
  Smartphone,
} from 'lucide-react';
import type {AppVersionInfo} from '../types';
import {CURRENT_BUNDLE_BUILD, CURRENT_BUNDLE_VERSION} from '../lib/platforms';
import {isNativeAndroidApp} from '../lib/nativeMediaBridge';
import {BrandLogo} from './BrandLogo';
import {PWAInstallButton} from './PWAInstallButton';

interface AppUpdatesViewProps {
  versionInfo: AppVersionInfo | null;
  checkingUpdate: boolean;
  updateAvailable: boolean;
  swUpdateReady: boolean;
  updateProgress: {active: boolean; percent: number; label: string} | null;
  onCheckUpdates: () => void;
  onInstallUpdate: () => void;
  onNotify: (message: string) => void;
}

const CAPACITOR_COMMANDS = `npm install @capacitor/core @capacitor/cli @capacitor/android
npx cap init Veta app.veta.downloader --web-dir=dist
npm run build
npx cap add android
npx cap sync android
npx cap open android`;

export function AppUpdatesView({
  versionInfo,
  checkingUpdate,
  updateAvailable,
  swUpdateReady,
  updateProgress,
  onCheckUpdates,
  onInstallUpdate,
  onNotify,
}: AppUpdatesViewProps) {
  const [showApkGuide, setShowApkGuide] = useState(false);
  const nativeAndroid = isNativeAndroidApp();

  const hasInstallableUpdate = !nativeAndroid && (updateAvailable || swUpdateReady);
  const isInstalling = Boolean(updateProgress?.active);
  const remoteVersion = versionInfo?.version || CURRENT_BUNDLE_VERSION;
  const remoteBuild = versionInfo?.build || CURRENT_BUNDLE_BUILD;

  const copyCommands = async () => {
    try {
      await navigator.clipboard.writeText(CAPACITOR_COMMANDS);
      onNotify('Comandos de Capacitor copiados.');
    } catch {
      onNotify('No se pudo copiar automáticamente.');
    }
  };

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="px-1">
        <h1 className="font-display text-2xl font-semibold tracking-tight">App y actualizaciones</h1>
        <p className="mt-1 text-xs text-[#6B7280] dark:text-[#9CA3AF]">
          Instalación móvil, control de versiones y compilación para Android
        </p>
      </div>

      {/* App Identity & Install */}
      <section className="rounded-3xl border border-[#E1E5EB] bg-white p-5 dark:border-[#262B34] dark:bg-[#13161B]">
        <div className="flex items-center gap-4">
          <BrandLogo size={56} className="shrink-0" />
          <div className="min-w-0 flex-1">
            <h2 className="font-display text-xl font-semibold">Veta</h2>
            <p className="mt-0.5 font-mono text-xs tabular-nums text-[#6B7280] dark:text-[#9CA3AF]">
              v{CURRENT_BUNDLE_VERSION} · Build {CURRENT_BUNDLE_BUILD} ·{' '}
              {nativeAndroid ? 'APK Nativo' : 'Canal estable'}
            </p>
            <p className="mt-1 text-xs text-[#6B7280] dark:text-[#9CA3AF]">
              ID Android: <span className="font-mono">{versionInfo?.packageId || 'app.veta.downloader'}</span>
            </p>
          </div>
        </div>

        <div className="mt-5">
          <PWAInstallButton variant="full" />
        </div>
      </section>

      {/* Live Updater */}
      <section className="rounded-3xl border border-[#E1E5EB] bg-white p-5 dark:border-[#262B34] dark:bg-[#13161B]">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="font-display text-base font-semibold">Actualizaciones</h2>
            <p className="mt-1 text-xs leading-relaxed text-[#6B7280] dark:text-[#9CA3AF]">
              {hasInstallableUpdate
                ? `Nueva actualización lista: v${remoteVersion} (Build ${remoteBuild}).`
                : 'Cada modificación publicada incrementa la versión para instalarla desde aquí.'}
            </p>
          </div>
          {hasInstallableUpdate ? (
            <DownloadCloud className="h-5 w-5 shrink-0 text-[#2E6BE6]" />
          ) : (
            <Check className="h-5 w-5 shrink-0 text-emerald-500" />
          )}
        </div>

        {isInstalling && updateProgress && (
          <div
            role="status"
            aria-live="polite"
            className="mt-4 space-y-2 rounded-2xl border border-[#2E6BE6]/30 bg-[#2E6BE6]/8 p-4 dark:bg-[#2E6BE6]/12"
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-2 text-xs font-semibold text-[#111827] dark:text-[#F3F4F6]">
                <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#2E6BE6]" />
                <span className="truncate">{updateProgress.label}</span>
              </div>
              <span className="shrink-0 font-mono text-xs font-semibold tabular-nums text-[#2E6BE6]">
                {updateProgress.percent}%
              </span>
            </div>
            <div className="h-2.5 w-full overflow-hidden rounded-full bg-[#DCE4F5] dark:bg-[#1A1E25]">
              <div
                className="h-full rounded-full bg-[#2E6BE6] transition-all duration-300 ease-out"
                style={{width: `${Math.max(8, Math.min(100, updateProgress.percent))}%`}}
              />
            </div>
          </div>
        )}

        <div className="mt-4 flex flex-col gap-2 sm:flex-row">
          {hasInstallableUpdate && (
            <button
              type="button"
              disabled={isInstalling}
              onClick={onInstallUpdate}
              className="flex min-h-[48px] flex-1 touch-manipulation select-none items-center justify-center gap-2 rounded-xl bg-[#2E6BE6] px-4 text-sm font-semibold text-white transition-all hover:bg-[#2557C2] active:scale-[0.97] active:brightness-95 disabled:opacity-75"
            >
              {isInstalling ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Instalando…</span>
                </>
              ) : (
                <>
                  <DownloadCloud className="h-4 w-4" />
                  <span>Instalar actualización</span>
                </>
              )}
            </button>
          )}
          <button
            type="button"
            onClick={onCheckUpdates}
            disabled={checkingUpdate || isInstalling}
            className="flex min-h-[48px] flex-1 touch-manipulation select-none items-center justify-center gap-2 rounded-xl bg-[#EEF1F4] px-4 text-sm font-semibold text-[#111827] transition-all hover:bg-[#E1E5EB] active:scale-[0.97] disabled:opacity-60 dark:bg-[#1A1E25] dark:text-[#F3F4F6] dark:hover:bg-[#262B34]"
          >
            {checkingUpdate ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Comprobando…</span>
              </>
            ) : (
              <>
                <RefreshCw className="h-4 w-4" />
                <span>Buscar actualizaciones</span>
              </>
            )}
          </button>
        </div>

        <div className="mt-5 border-t border-[#E1E5EB] pt-4 dark:border-[#262B34]">
          <p className="mb-3 text-xs font-semibold text-[#6B7280] dark:text-[#9CA3AF]">
            Historial de versiones
          </p>
          <div className="space-y-4">
            {(versionInfo?.changelog || []).map((entry) => (
              <div key={`${entry.version}-${entry.build}`} className="space-y-1.5">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <p className="text-sm font-semibold text-[#111827] dark:text-[#F3F4F6]">
                    {entry.title}
                  </p>
                  <p className="font-mono text-[11px] tabular-nums text-[#6B7280] dark:text-[#9CA3AF]">
                    v{entry.version} · Build {entry.build} · {entry.date}
                  </p>
                </div>
                <ul className="space-y-1 pl-4 text-xs leading-relaxed text-[#6B7280] marker:text-[#2E6BE6] dark:text-[#9CA3AF]">
                  {entry.changes.map((line, i) => (
                    <li key={i} className="list-disc">
                      {line}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Android Share Target info */}
      <section className="rounded-3xl border border-[#E1E5EB] bg-white p-5 dark:border-[#262B34] dark:bg-[#13161B]">
        <div className="flex items-start gap-3">
          <Share2 className="mt-0.5 h-5 w-5 shrink-0 text-[#2E6BE6]" />
          <div>
            <h2 className="font-display text-base font-semibold">Compartir desde otras apps</h2>
            <p className="mt-1 text-xs leading-relaxed text-[#6B7280] dark:text-[#9CA3AF]">
              {nativeAndroid
                ? 'Veta recibe enlaces directamente desde el botón Compartir de YouTube, TikTok o cualquier navegador y guarda tus descargas en Descargas/Veta.'
                : 'Esta aplicación incluye soporte para compartir desde Android y recibir enlaces directo en la pantalla principal.'}
            </p>
          </div>
        </div>
      </section>

      {/* Capacitor APK packaging guide */}
      <section className="rounded-3xl border border-[#E1E5EB] bg-white dark:border-[#262B34] dark:bg-[#13161B]">
        <button
          type="button"
          onClick={() => setShowApkGuide((v) => !v)}
          className="flex min-h-[60px] w-full items-center justify-between gap-4 px-5 py-4 text-left"
        >
          <div className="flex items-center gap-3">
            <Smartphone className="h-5 w-5 shrink-0 text-[#2E6BE6]" />
            <div>
              <p className="font-display text-base font-semibold">APK nativo en la nube (sin PC)</p>
              <p className="text-xs text-[#6B7280] dark:text-[#9CA3AF]">
                Compilación automática en GitHub para descargar YouTube
              </p>
            </div>
          </div>
          {showApkGuide ? (
            <ChevronUp className="h-4 w-4 shrink-0 text-[#9CA3AF]" />
          ) : (
            <ChevronDown className="h-4 w-4 shrink-0 text-[#9CA3AF]" />
          )}
        </button>

        {showApkGuide && (
          <div className="space-y-3 border-t border-[#E1E5EB] px-5 pb-5 pt-4 dark:border-[#262B34]">
            <p className="text-xs leading-relaxed text-[#6B7280] dark:text-[#9CA3AF]">
              El proyecto incluye compilación automática en la nube con{' '}
              <strong>GitHub Actions</strong> (Android SDK {versionInfo?.minAndroidSdk || 24}+ y
              motor nativo para YouTube). Al subir el repositorio a GitHub desde el celular, la
              pestaña <strong>Releases</strong> publica el archivo <strong>Veta.apk</strong> listo
              para instalar con un toque.
            </p>
            <p className="text-xs leading-relaxed text-[#6B7280] dark:text-[#9CA3AF]">
              Si alguna vez deseas compilar manualmente en computadora:
            </p>
            <pre className="overflow-x-auto rounded-2xl bg-[#0B0D10] p-4 font-mono text-[11px] leading-relaxed text-[#E5E7EB]">
              <code>{CAPACITOR_COMMANDS}</code>
            </pre>
            <button
              type="button"
              onClick={() => void copyCommands()}
              className="flex min-h-[44px] items-center gap-2 rounded-xl bg-[#EEF1F4] px-4 text-xs font-semibold text-[#111827] transition-colors hover:bg-[#E1E5EB] dark:bg-[#1A1E25] dark:text-[#F3F4F6] dark:hover:bg-[#262B34]"
            >
              <Copy className="h-3.5 w-3.5" />
              <span>Copiar comandos</span>
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
