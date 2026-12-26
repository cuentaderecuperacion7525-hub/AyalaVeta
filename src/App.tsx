import {useCallback, useEffect, useState} from 'react';
import {
  ArrowDownToLine,
  Clock,
  DownloadCloud,
  Loader2,
  Moon,
  Settings,
  Smartphone,
  Sun,
  WifiOff,
} from 'lucide-react';
import {useRegisterSW} from 'virtual:pwa-register/react';
import type {AppTab, AppVersionInfo, DownloadSettings, HistoryItem} from './types';
import {
  CURRENT_BUNDLE_BUILD,
  CURRENT_BUNDLE_VERSION,
  DEFAULT_SETTINGS,
  extractUrlFromText,
  formatQualitySummary,
} from './lib/platforms';
import {useLocalStorage} from './hooks/useLocalStorage';
import {useOnlineStatus} from './hooks/useOnlineStatus';
import {
  addNativeShareListener,
  consumeNativeSharedUrl,
  isNativeAndroidApp,
} from './lib/nativeMediaBridge';
import {BrandLogo} from './components/BrandLogo';
import {PWAInstallButton} from './components/PWAInstallButton';
import {DownloadView} from './components/DownloadView';
import {HistoryView} from './components/HistoryView';
import {SettingsView} from './components/SettingsView';
import {AppUpdatesView} from './components/AppUpdatesView';

const NAV_ITEMS: {id: AppTab; label: string; icon: typeof ArrowDownToLine}[] = [
  {id: 'download', label: 'Descargar', icon: ArrowDownToLine},
  {id: 'history', label: 'Historial', icon: Clock},
  {id: 'settings', label: 'Ajustes', icon: Settings},
  {id: 'app', label: 'App', icon: Smartphone},
];

export default function App() {
  const [activeTab, setActiveTab] = useState<AppTab>('download');
  const [url, setUrl] = useState('');
  const [settings, setSettings] = useLocalStorage<DownloadSettings>(
    'veta_settings_v1',
    DEFAULT_SETTINGS,
  );
  const [history, setHistory] = useLocalStorage<HistoryItem[]>('veta_history_v1', []);
  const [selectedHistoryItem, setSelectedHistoryItem] = useState<HistoryItem | null>(null);
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    try {
      return window.localStorage.getItem('veta_theme') !== 'light';
    } catch {
      return true;
    }
  });
  const [versionInfo, setVersionInfo] = useState<AppVersionInfo | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateProgress, setUpdateProgress] = useState<{
    active: boolean;
    percent: number;
    label: string;
  } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const isOnline = useOnlineStatus();

  const {
    needRefresh: [swNeedRefresh, setSwNeedRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisterError(err) {
      console.error('SW registration error:', err);
    },
  });

  const notify = useCallback((message: string) => {
    setToast(message);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 2800);
    return () => window.clearTimeout(t);
  }, [toast]);

  // Sync dark/light mode with <html> class and theme-color meta
  useEffect(() => {
    const root = document.documentElement;
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (darkMode) {
      root.classList.add('dark');
      if (metaTheme) metaTheme.setAttribute('content', '#0B0D10');
    } else {
      root.classList.remove('dark');
      if (metaTheme) metaTheme.setAttribute('content', '#F6F7F9');
    }
    try {
      window.localStorage.setItem('veta_theme', darkMode ? 'dark' : 'light');
    } catch {
      // ignore storage errors
    }
  }, [darkMode]);

  // Show confirmation toast after a completed in-app update reload
  useEffect(() => {
    try {
      const updatedTo = window.sessionStorage.getItem('veta_just_updated_to');
      if (updatedTo) {
        window.sessionStorage.removeItem('veta_just_updated_to');
        notify(`¡Actualizado correctamente a v${updatedTo}!`);
      }
    } catch {
      // ignore storage errors
    }
  }, [notify]);

  // Capture Android Web Share Target parameters (?url=... or ?text=...)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const sharedRaw = params.get('url') || params.get('text') || '';
    if (!sharedRaw) return;
    const extracted = extractUrlFromText(sharedRaw);
    if (extracted) {
      setUrl(extracted);
      setActiveTab('download');
      notify('Enlace recibido desde Compartir.');
    }
    window.history.replaceState({}, '', window.location.pathname);
  }, [notify]);

  // Capture native Android ACTION_SEND share intents (cold launch & warm launch)
  useEffect(() => {
    if (!isNativeAndroidApp()) return;
    let removeListener: (() => void) | null = null;

    void consumeNativeSharedUrl().then((shared) => {
      if (!shared) return;
      const extracted = extractUrlFromText(shared) || shared;
      setUrl(extracted);
      setActiveTab('download');
      notify('Enlace recibido desde Compartir.');
    });

    void addNativeShareListener((shared) => {
      const extracted = extractUrlFromText(shared) || shared;
      setUrl(extracted);
      setActiveTab('download');
      notify('Enlace recibido desde Compartir.');
    }).then((cleanup) => {
      removeListener = cleanup;
    });

    return () => {
      removeListener?.();
    };
  }, [notify]);

  const fetchVersionInfo = useCallback(
    async (manual = false) => {
      if (manual) setCheckingUpdate(true);
      try {
        const res = await fetch(`/api/version?ts=${Date.now()}`, {cache: 'no-store'});
        if (!res.ok) throw new Error('version fetch failed');
        const data = (await res.json()) as AppVersionInfo & {ok?: boolean};
        if (data?.ok) {
          setVersionInfo(data);
          if (manual) {
            const isNewer = data.build > CURRENT_BUNDLE_BUILD || swNeedRefresh;
            notify(
              isNewer
                ? `Actualización v${data.version} disponible.`
                : `Tienes la versión más reciente (v${CURRENT_BUNDLE_VERSION}).`,
            );
          }
        }
      } catch {
        if (manual) notify('No se pudo comprobar actualizaciones ahora.');
      } finally {
        if (manual) setCheckingUpdate(false);
      }
    },
    [notify, swNeedRefresh],
  );

  useEffect(() => {
    void fetchVersionInfo(false);
  }, [fetchVersionInfo]);

  const nativeAndroid = isNativeAndroidApp();
  const updateAvailable = Boolean(versionInfo && versionInfo.build > CURRENT_BUNDLE_BUILD);
  const hasAnyUpdate = updateAvailable || swNeedRefresh;
  const hasServerInstance = Boolean(
    nativeAndroid || settings.instanceUrl.trim() || versionInfo?.hasDefaultInstance,
  );

  const handleSettingsChange = useCallback(
    (patch: Partial<DownloadSettings>) => {
      setSettings((prev) => ({...prev, ...patch}));
    },
    [setSettings],
  );

  const handleRecordHistory = useCallback(
    (item: HistoryItem) => {
      setHistory((prev) => [item, ...prev].slice(0, 60));
    },
    [setHistory],
  );

  const handleDeleteHistoryItem = useCallback(
    (id: string) => {
      setHistory((prev) => prev.filter((item) => item.id !== id));
      notify('Registro eliminado.');
    },
    [setHistory, notify],
  );

  const handleClearHistory = useCallback(() => {
    setHistory([]);
    notify('Historial vaciado.');
  }, [setHistory, notify]);

  const handleRetryUrl = useCallback((targetUrl: string) => {
    setUrl(targetUrl);
    setActiveTab('download');
  }, []);

  const handleSelectHistoryFromDownload = useCallback((item: HistoryItem) => {
    setSelectedHistoryItem(item);
    setActiveTab('history');
  }, []);

  const handleInstallUpdate = useCallback(async () => {
    if (updateProgress?.active) return;

    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        navigator.vibrate(14);
      } catch {
        // ignore
      }
    }

    const wait = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));
    let targetVersion = versionInfo?.version || CURRENT_BUNDLE_VERSION;
    let targetBuild = versionInfo?.build || CURRENT_BUNDLE_BUILD;

    // Stage 1: Check latest version info from server
    setUpdateProgress({
      active: true,
      percent: 20,
      label: 'Verificando versión en el servidor…',
    });
    const t1 = wait(450);
    try {
      const res = await fetch(`/api/version?ts=${Date.now()}`, {cache: 'no-store'});
      if (res.ok) {
        const data = (await res.json()) as AppVersionInfo & {ok?: boolean};
        if (data?.ok) {
          setVersionInfo(data);
          targetVersion = data.version;
          targetBuild = data.build;
        }
      }
    } catch {
      // Continue update reload gracefully
    }
    await t1;

    // Stage 2: Clear cached assets and check Service Worker registration
    setUpdateProgress({
      active: true,
      percent: 55,
      label: 'Actualizando caché de la aplicación…',
    });
    const t2 = wait(550);
    try {
      if (typeof window !== 'undefined' && 'caches' in window) {
        const cacheKeys = await window.caches.keys();
        await Promise.all(cacheKeys.map((key) => window.caches.delete(key)));
      }
      if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((reg) => reg.update().catch(() => undefined)));
      }
    } catch {
      // ignore cache/SW errors
    }
    await t2;

    // Stage 3: Save confirmation target so next boot confirms the new version
    setUpdateProgress({
      active: true,
      percent: 85,
      label: `Aplicando v${targetVersion} (Build ${targetBuild})…`,
    });
    try {
      window.sessionStorage.setItem('veta_just_updated_to', targetVersion);
    } catch {
      // ignore storage errors
    }
    await wait(550);

    // Stage 4: Complete and restart cleanly
    setUpdateProgress({
      active: true,
      percent: 100,
      label: 'Reiniciando Veta…',
    });
    await wait(350);

    if (swNeedRefresh) {
      setSwNeedRefresh(false);
      await updateServiceWorker(true);
    } else {
      window.location.reload();
    }
  }, [
    updateProgress?.active,
    versionInfo?.version,
    versionInfo?.build,
    swNeedRefresh,
    setSwNeedRefresh,
    updateServiceWorker,
  ]);

  const mainContent = (
    <>
      {activeTab === 'download' && (
        <DownloadView
          url={url}
          onUrlChange={setUrl}
          settings={settings}
          onSettingsChange={handleSettingsChange}
          recentHistory={history}
          hasServerInstance={hasServerInstance}
          onOpenSettingsServer={() => setActiveTab('settings')}
          onRecordHistory={handleRecordHistory}
          onSelectHistoryItem={handleSelectHistoryFromDownload}
          onNotify={notify}
        />
      )}

      {activeTab === 'history' && (
        <HistoryView
          items={history}
          onRetryUrl={handleRetryUrl}
          onDeleteItem={handleDeleteHistoryItem}
          onClearAll={handleClearHistory}
          onNotify={notify}
          selectedItem={selectedHistoryItem}
          onSelectItem={setSelectedHistoryItem}
        />
      )}

      {activeTab === 'settings' && (
        <SettingsView
          settings={settings}
          onSettingsChange={handleSettingsChange}
          hasDefaultInstance={Boolean(versionInfo?.hasDefaultInstance)}
          darkMode={darkMode}
          onToggleTheme={setDarkMode}
          onNotify={notify}
        />
      )}

      {activeTab === 'app' && (
        <AppUpdatesView
          versionInfo={versionInfo}
          checkingUpdate={checkingUpdate}
          updateAvailable={updateAvailable}
          swUpdateReady={swNeedRefresh}
          updateProgress={updateProgress}
          onCheckUpdates={() => void fetchVersionInfo(true)}
          onInstallUpdate={() => void handleInstallUpdate()}
          onNotify={notify}
        />
      )}
    </>
  );

  // Compact Android-preview frame only if the user explicitly enabled "Modo solo Android / celular"
  const compactGate = settings.mobileOnlyGate;

  return (
    <div className="min-h-screen bg-[#F6F7F9] text-[#111827] dark:bg-[#0B0D10] dark:text-[#F3F4F6]">
      {/* Mobile-only top app bar (hidden on desktop when not in compact preview) */}
      <header
        className={`sticky top-0 z-30 border-b border-[#E1E5EB] bg-[#F6F7F9]/90 backdrop-blur-md pt-safe dark:border-[#262B34] dark:bg-[#0B0D10]/90 ${
          compactGate ? '' : 'lg:hidden'
        }`}
      >
        <div
          className={`mx-auto flex h-14 items-center justify-between gap-4 px-4 ${
            compactGate ? 'max-w-md' : ''
          }`}
        >
          <button
            type="button"
            onClick={() => setActiveTab('download')}
            className="flex min-h-[44px] items-center gap-2.5 whitespace-nowrap"
          >
            <BrandLogo size={28} />
            <span className="font-display text-lg font-semibold tracking-tight">Veta</span>
          </button>

          <div className="flex items-center gap-1.5">
            <PWAInstallButton variant="compact" />
            <button
              type="button"
              onClick={() => setDarkMode((v) => !v)}
              aria-label={darkMode ? 'Cambiar a tema claro' : 'Cambiar a tema oscuro'}
              className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-[#4B5563] transition-colors hover:bg-[#EEF1F4] dark:text-[#9CA3AF] dark:hover:bg-[#1A1E25]"
            >
              {darkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
          </div>
        </div>
      </header>

      {/* Main layout container */}
      {compactGate ? (
        <main className="mx-auto w-full max-w-md px-4 pb-24 pt-5">{mainContent}</main>
      ) : (
        <div className="mx-auto flex w-full max-w-6xl gap-8 px-4 pb-24 pt-5 lg:px-8 lg:pb-12 lg:pt-8">
          {/* Desktop Left Rail Navigation */}
          <aside className="hidden w-56 shrink-0 flex-col lg:flex">
            <div className="sticky top-8 flex flex-col gap-6">
              <button
                type="button"
                onClick={() => setActiveTab('download')}
                className="flex items-center gap-3 px-2 text-left"
              >
                <BrandLogo size={36} />
                <span className="font-display text-2xl font-semibold tracking-tight">Veta</span>
              </button>

              <nav className="space-y-1" aria-label="Navegación principal">
                {NAV_ITEMS.map((item) => {
                  const Icon = item.icon;
                  const active = activeTab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setActiveTab(item.id)}
                      className={`flex min-h-[46px] w-full items-center justify-between gap-3 rounded-2xl px-3.5 text-sm font-medium transition-colors ${
                        active
                          ? 'bg-white text-[#111827] shadow-sm dark:bg-[#13161B] dark:text-white'
                          : 'text-[#6B7280] hover:bg-[#EEF1F4] hover:text-[#111827] dark:text-[#9CA3AF] dark:hover:bg-[#13161B]/60 dark:hover:text-white'
                      }`}
                    >
                      <span className="flex items-center gap-3">
                        <Icon className={`h-4 w-4 ${active ? 'text-[#2E6BE6]' : ''}`} />
                        <span>{item.label}</span>
                      </span>
                      {item.id === 'app' && hasAnyUpdate && (
                        <DownloadCloud className="h-4 w-4 text-[#2E6BE6]" />
                      )}
                    </button>
                  );
                })}
              </nav>

              <div className="border-t border-[#E1E5EB] pt-4 dark:border-[#262B34]">
                <button
                  type="button"
                  onClick={() => setDarkMode((v) => !v)}
                  className="flex min-h-[44px] w-full items-center gap-3 rounded-2xl px-3.5 text-sm font-medium text-[#6B7280] transition-colors hover:bg-[#EEF1F4] hover:text-[#111827] dark:text-[#9CA3AF] dark:hover:bg-[#13161B]/60 dark:hover:text-white"
                >
                  {darkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
                  <span>{darkMode ? 'Tema claro' : 'Tema oscuro'}</span>
                </button>
              </div>
            </div>
          </aside>

          {/* Center Workspace */}
          <main className="min-w-0 flex-1">{mainContent}</main>

          {/* Desktop Contextual Right Panel */}
          <aside className="hidden w-72 shrink-0 xl:block">
            <div className="sticky top-8 space-y-4">
              <div className="rounded-3xl border border-[#E1E5EB] bg-white p-5 dark:border-[#262B34] dark:bg-[#13161B]">
                <h2 className="font-display text-sm font-semibold">Perfil activo</h2>
                <dl className="mt-3 space-y-2.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-[#6B7280] dark:text-[#9CA3AF]">Formato</dt>
                    <dd className="font-medium text-[#111827] dark:text-[#F3F4F6]">
                      {formatQualitySummary(settings)}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-[#6B7280] dark:text-[#9CA3AF]">Motor</dt>
                    <dd className="font-medium text-[#111827] dark:text-[#F3F4F6]">
                      {nativeAndroid
                        ? 'Nativo Android'
                        : hasServerInstance
                          ? 'Propio + Integrado'
                          : 'Integrado (sin claves)'}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-[#6B7280] dark:text-[#9CA3AF]">Versión</dt>
                    <dd className="font-mono tabular-nums text-[#111827] dark:text-[#F3F4F6]">
                      v{CURRENT_BUNDLE_VERSION} · b{CURRENT_BUNDLE_BUILD}
                    </dd>
                  </div>
                </dl>

                {hasAnyUpdate && (
                  <div className="mt-4 space-y-2">
                    {updateProgress?.active && (
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2 text-[11px]">
                          <span className="truncate font-medium text-[#6B7280] dark:text-[#9CA3AF]">
                            {updateProgress.label}
                          </span>
                          <span className="shrink-0 font-mono font-semibold tabular-nums text-[#2E6BE6]">
                            {updateProgress.percent}%
                          </span>
                        </div>
                        <div className="h-2 w-full overflow-hidden rounded-full bg-[#EEF1F4] dark:bg-[#1A1E25]">
                          <div
                            className="h-full rounded-full bg-[#2E6BE6] transition-all duration-300"
                            style={{width: `${updateProgress.percent}%`}}
                          />
                        </div>
                      </div>
                    )}
                    <button
                      type="button"
                      disabled={Boolean(updateProgress?.active)}
                      onClick={() => void handleInstallUpdate()}
                      className="flex min-h-[42px] w-full touch-manipulation select-none items-center justify-center gap-2 rounded-xl bg-[#2E6BE6] px-3 text-xs font-semibold text-white transition-all hover:bg-[#2557C2] active:scale-[0.97] disabled:opacity-75"
                    >
                      {updateProgress?.active ? (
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
                  </div>
                )}
              </div>

              <div className="rounded-3xl border border-[#E1E5EB] bg-white p-5 dark:border-[#262B34] dark:bg-[#13161B]">
                <h2 className="font-display text-sm font-semibold">Instalar en Android</h2>
                <p className="mt-1.5 text-xs leading-relaxed text-[#6B7280] dark:text-[#9CA3AF]">
                  Agrégala a la pantalla principal para usarla como app independiente y recibir
                  enlaces desde Compartir.
                </p>
                <div className="mt-4">
                  <PWAInstallButton variant="full" />
                </div>
              </div>
            </div>
          </aside>
        </div>
      )}

      {/* Offline indicator */}
      {!isOnline && (
        <div
          role="status"
          className="fixed bottom-20 left-1/2 z-40 flex -translate-x-1/2 items-center gap-2 whitespace-nowrap rounded-xl border border-amber-500/40 bg-[#13161B] px-3.5 py-2 text-xs font-medium text-amber-300 shadow-lg lg:bottom-6"
        >
          <WifiOff className="h-3.5 w-3.5" />
          <span>Sin conexión · Historial disponible</span>
        </div>
      )}

      {/* Transient toast */}
      {toast && (
        <div
          role="status"
          className="animate-fade-in fixed bottom-20 left-1/2 z-50 -translate-x-1/2 whitespace-nowrap rounded-xl bg-[#111827] px-4 py-2.5 text-xs font-medium text-white shadow-xl lg:bottom-6 dark:bg-white dark:text-[#111827]"
        >
          {toast}
        </div>
      )}

      {/* Fixed Bottom Tab Bar (Mobile & compact Android preview) */}
      <nav
        aria-label="Navegación inferior"
        className={`fixed bottom-0 left-0 right-0 z-40 border-t border-[#E1E5EB] bg-white/92 backdrop-blur-md pb-safe dark:border-[#262B34] dark:bg-[#0B0D10]/92 ${
          compactGate ? '' : 'lg:hidden'
        }`}
      >
        <div className={`mx-auto grid h-16 grid-cols-4 items-center ${compactGate ? 'max-w-md' : ''}`}>
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`relative flex min-h-[48px] flex-col items-center justify-center gap-1 transition-colors active:scale-[0.96] ${
                  active
                    ? 'text-[#2E6BE6]'
                    : 'text-[#6B7280] hover:text-[#111827] dark:text-[#9CA3AF] dark:hover:text-white'
                }`}
              >
                <span className="relative">
                  <Icon className="h-[21px] w-[21px]" strokeWidth={active ? 2.4 : 1.9} />
                  {item.id === 'app' && hasAnyUpdate && (
                    <DownloadCloud className="absolute -right-2 -top-1.5 h-3 w-3 text-[#2E6BE6]" />
                  )}
                </span>
                <span className="text-[10px] font-semibold tracking-tight">{item.label}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
