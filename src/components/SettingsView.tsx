import {useState} from 'react';
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronUp,
  Loader2,
  Moon,
  Server,
  Smartphone,
  Sun,
} from 'lucide-react';
import type {
  AudioBitrate,
  AudioFormat,
  DownloadSettings,
  FilenameStyle,
  InstanceCheckResult,
  VideoCodec,
  VideoQuality,
} from '../types';

interface SettingsViewProps {
  settings: DownloadSettings;
  onSettingsChange: (patch: Partial<DownloadSettings>) => void;
  hasDefaultInstance: boolean;
  darkMode: boolean;
  onToggleTheme: (nextDark: boolean) => void;
  onNotify: (message: string) => void;
}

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
const FILENAME_STYLES: {value: FilenameStyle; label: string}[] = [
  {value: 'pretty', label: 'Legible'},
  {value: 'classic', label: 'Clásico'},
  {value: 'basic', label: 'Básico'},
  {value: 'nerdy', label: 'Técnico'},
];

export function SettingsView({
  settings,
  onSettingsChange,
  hasDefaultInstance,
  darkMode,
  onToggleTheme,
  onNotify,
}: SettingsViewProps) {
  const [draftInstance, setDraftInstance] = useState(settings.instanceUrl);
  const [showAdvanced, setShowAdvanced] = useState(Boolean(settings.instanceUrl.trim()));
  const [checking, setChecking] = useState(false);
  const [checkResult, setCheckResult] = useState<InstanceCheckResult | null>(null);

  const handleSaveInstance = () => {
    const trimmed = draftInstance.trim();
    if (trimmed && !/^https?:\/\//i.test(trimmed)) {
      setCheckResult({
        ok: false,
        error: 'Incluye https:// o http:// al inicio de la URL del servidor.',
      });
      return;
    }
    onSettingsChange({instanceUrl: trimmed});
    setCheckResult(null);
    onNotify(trimmed ? 'Servidor guardado.' : 'URL de servidor eliminada.');
  };

  const handleTestInstance = async () => {
    const target = draftInstance.trim();
    if (!target && !hasDefaultInstance) {
      setCheckResult({
        ok: false,
        error: 'Escribe la dirección de tu instancia Cobalt antes de probar.',
      });
      return;
    }
    setChecking(true);
    setCheckResult(null);
    try {
      const res = await fetch('/api/check-instance', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({instanceUrl: target}),
      });
      const data = (await res.json()) as InstanceCheckResult;
      setCheckResult(data);
      if (data.ok && target) {
        onSettingsChange({instanceUrl: target});
      }
    } catch {
      setCheckResult({
        ok: false,
        error: 'No se pudo realizar la comprobación en este momento.',
      });
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="px-1">
        <h1 className="font-display text-2xl font-semibold tracking-tight">Ajustes</h1>
        <p className="mt-1 text-xs text-[#6B7280] dark:text-[#9CA3AF]">
          Preferencias guardadas en este dispositivo · No requiere claves ni cuentas
        </p>
      </div>

      {/* Video defaults */}
      <section className="space-y-4 rounded-3xl border border-[#E1E5EB] bg-white p-5 dark:border-[#262B34] dark:bg-[#13161B]">
        <h2 className="font-display text-base font-semibold">Video</h2>
        <div>
          <p className="mb-2 text-xs font-medium text-[#6B7280] dark:text-[#9CA3AF]">
            Resolución predeterminada
          </p>
          <div className="grid grid-cols-4 gap-2">
            {VIDEO_QUALITIES.map((q) => (
              <button
                key={q}
                type="button"
                onClick={() => onSettingsChange({videoQuality: q})}
                className={`min-h-[44px] rounded-xl font-mono text-xs font-medium tabular-nums transition-colors ${
                  settings.videoQuality === q
                    ? 'bg-[#2E6BE6] text-white'
                    : 'bg-[#EEF1F4] text-[#111827] hover:bg-[#E1E5EB] dark:bg-[#1A1E25] dark:text-[#F3F4F6] dark:hover:bg-[#262B34]'
                }`}
              >
                {q === 'max' ? 'Máx' : `${q}p`}
              </button>
            ))}
          </div>
        </div>

        <div>
          <p className="mb-2 text-xs font-medium text-[#6B7280] dark:text-[#9CA3AF]">Códec</p>
          <div className="grid grid-cols-3 gap-2">
            {VIDEO_CODECS.map((c) => (
              <button
                key={c.value}
                type="button"
                onClick={() => onSettingsChange({videoCodec: c.value})}
                className={`min-h-[44px] rounded-xl text-xs font-semibold transition-colors ${
                  settings.videoCodec === c.value
                    ? 'bg-[#2E6BE6] text-white'
                    : 'bg-[#EEF1F4] text-[#111827] hover:bg-[#E1E5EB] dark:bg-[#1A1E25] dark:text-[#F3F4F6] dark:hover:bg-[#262B34]'
                }`}
              >
                {c.label}
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* Audio defaults */}
      <section className="space-y-4 rounded-3xl border border-[#E1E5EB] bg-white p-5 dark:border-[#262B34] dark:bg-[#13161B]">
        <h2 className="font-display text-base font-semibold">Audio</h2>
        <div>
          <p className="mb-2 text-xs font-medium text-[#6B7280] dark:text-[#9CA3AF]">Formato</p>
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
            {AUDIO_FORMATS.map((f) => (
              <button
                key={f.value}
                type="button"
                onClick={() => onSettingsChange({audioFormat: f.value})}
                className={`min-h-[44px] rounded-xl text-xs font-semibold transition-colors ${
                  settings.audioFormat === f.value
                    ? 'bg-[#2E6BE6] text-white'
                    : 'bg-[#EEF1F4] text-[#111827] hover:bg-[#E1E5EB] dark:bg-[#1A1E25] dark:text-[#F3F4F6] dark:hover:bg-[#262B34]'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>

        <div>
          <p className="mb-2 text-xs font-medium text-[#6B7280] dark:text-[#9CA3AF]">
            Bitrate (kbps)
          </p>
          <div className="grid grid-cols-5 gap-2">
            {AUDIO_BITRATES.map((b) => (
              <button
                key={b}
                type="button"
                onClick={() => onSettingsChange({audioBitrate: b})}
                className={`min-h-[44px] rounded-xl font-mono text-xs font-medium tabular-nums transition-colors ${
                  settings.audioBitrate === b
                    ? 'bg-[#2E6BE6] text-white'
                    : 'bg-[#EEF1F4] text-[#111827] hover:bg-[#E1E5EB] dark:bg-[#1A1E25] dark:text-[#F3F4F6] dark:hover:bg-[#262B34]'
                }`}
              >
                {b}
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* Behavior & Appearance */}
      <section className="divide-y divide-[#E1E5EB] rounded-3xl border border-[#E1E5EB] bg-white dark:divide-[#262B34] dark:border-[#262B34] dark:bg-[#13161B]">
        <div className="p-5">
          <p className="mb-2 text-xs font-medium text-[#6B7280] dark:text-[#9CA3AF]">
            Nombre de archivo
          </p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {FILENAME_STYLES.map((s) => (
              <button
                key={s.value}
                type="button"
                onClick={() => onSettingsChange({filenameStyle: s.value})}
                className={`min-h-[42px] rounded-xl text-xs font-semibold transition-colors ${
                  settings.filenameStyle === s.value
                    ? 'bg-[#2E6BE6] text-white'
                    : 'bg-[#EEF1F4] text-[#111827] hover:bg-[#E1E5EB] dark:bg-[#1A1E25] dark:text-[#F3F4F6] dark:hover:bg-[#262B34]'
                }`}
              >
                {s.label}
              </button>
            ))}
          </div>
        </div>

        <ToggleRow
          title="Quitar metadatos"
          description="Elimina etiquetas internas del archivo descargado."
          checked={settings.disableMetadata}
          onToggle={() => onSettingsChange({disableMetadata: !settings.disableMetadata})}
        />

        <ToggleRow
          title="Inspección automática"
          description="Obtiene el título y miniatura apenas pegas un enlace."
          checked={settings.autoInspect}
          onToggle={() => onSettingsChange({autoInspect: !settings.autoInspect})}
        />

        <ToggleRow
          title="Modo solo Android / celular"
          description="Muestra una vista compacta tipo app de teléfono en pantallas grandes."
          icon={<Smartphone className="h-4 w-4 text-[#2E6BE6]" />}
          checked={settings.mobileOnlyGate}
          onToggle={() => onSettingsChange({mobileOnlyGate: !settings.mobileOnlyGate})}
        />

        <div className="flex items-center justify-between gap-4 p-5">
          <div>
            <p className="text-sm font-semibold text-[#111827] dark:text-[#F3F4F6]">Apariencia</p>
            <p className="mt-0.5 text-xs text-[#6B7280] dark:text-[#9CA3AF]">
              {darkMode ? 'Tema oscuro para pantallas OLED' : 'Tema claro para exteriores'}
            </p>
          </div>
          <div className="flex gap-1 rounded-xl bg-[#EEF1F4] p-1 dark:bg-[#0B0D10]">
            <button
              type="button"
              onClick={() => onToggleTheme(false)}
              aria-label="Tema claro"
              className={`flex min-h-[40px] min-w-[44px] items-center justify-center rounded-lg transition-colors ${
                !darkMode
                  ? 'bg-white text-[#111827] shadow-sm'
                  : 'text-[#6B7280] hover:text-white'
              }`}
            >
              <Sun className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => onToggleTheme(true)}
              aria-label="Tema oscuro"
              className={`flex min-h-[40px] min-w-[44px] items-center justify-center rounded-lg transition-colors ${
                darkMode
                  ? 'bg-[#1A1E25] text-white shadow-sm'
                  : 'text-[#6B7280] hover:text-[#111827]'
              }`}
            >
              <Moon className="h-4 w-4" />
            </button>
          </div>
        </div>
      </section>

      {/* Optional Advanced Cobalt Instance section */}
      <section className="rounded-3xl border border-[#E1E5EB] bg-white dark:border-[#262B34] dark:bg-[#13161B]">
        <button
          type="button"
          onClick={() => setShowAdvanced((v) => !v)}
          className="flex min-h-[60px] w-full items-center justify-between gap-4 px-5 py-4 text-left"
        >
          <div className="flex items-center gap-3">
            <Server className="h-5 w-5 shrink-0 text-[#6B7280] dark:text-[#9CA3AF]" />
            <div>
              <p className="font-display text-sm font-semibold">Avanzado · Servidor propio (opcional)</p>
              <p className="text-xs text-[#6B7280] dark:text-[#9CA3AF]">
                No es necesario. Úsalo solo si tienes una instancia Cobalt propia.
              </p>
            </div>
          </div>
          {showAdvanced ? (
            <ChevronUp className="h-4 w-4 shrink-0 text-[#9CA3AF]" />
          ) : (
            <ChevronDown className="h-4 w-4 shrink-0 text-[#9CA3AF]" />
          )}
        </button>

        {showAdvanced && (
          <div className="space-y-3 border-t border-[#E1E5EB] px-5 pb-5 pt-4 dark:border-[#262B34]">
            <p className="text-xs leading-relaxed text-[#6B7280] dark:text-[#9CA3AF]">
              El motor integrado ya funciona sin configurar nada. Solo si deseas ampliar soporte para
              plataformas restringidas (como YouTube), puedes indicar aquí tu instancia Cobalt v10+.
              {hasDefaultInstance ? ' Hay una instancia configurada en el servidor.' : ''}
            </p>
            <input
              type="url"
              inputMode="url"
              value={draftInstance}
              onChange={(e) => {
                setDraftInstance(e.target.value);
                if (checkResult) setCheckResult(null);
              }}
              placeholder="https://tu-instancia.ejemplo.com"
              aria-label="URL del servidor API Cobalt"
              className="min-h-[48px] w-full rounded-2xl border border-[#E1E5EB] bg-[#F6F7F9] px-4 text-sm text-[#111827] placeholder:text-[#9CA3AF] focus:border-[#2E6BE6] focus:outline-none dark:border-[#262B34] dark:bg-[#0B0D10] dark:text-[#F3F4F6] dark:placeholder:text-[#6B7280]"
            />

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={handleSaveInstance}
                className="min-h-[44px] rounded-xl bg-[#2E6BE6] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#2557C2]"
              >
                Guardar URL
              </button>
              <button
                type="button"
                onClick={() => void handleTestInstance()}
                disabled={checking}
                className="flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-[#EEF1F4] px-4 text-xs font-semibold text-[#111827] transition-colors hover:bg-[#E1E5EB] disabled:opacity-60 dark:bg-[#1A1E25] dark:text-[#F3F4F6] dark:hover:bg-[#262B34]"
              >
                {checking ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>Probando…</span>
                  </>
                ) : (
                  <span>Probar conexión</span>
                )}
              </button>
            </div>

            {checkResult && (
              <div className="flex items-start gap-2.5 rounded-2xl bg-[#F6F7F9] p-3.5 text-xs dark:bg-[#0B0D10]">
                {checkResult.ok ? (
                  <Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-500" />
                ) : (
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
                )}
                <div className="min-w-0 leading-relaxed text-[#374151] dark:text-[#D1D5DB]">
                  {checkResult.ok ? (
                    <>
                      <p className="font-semibold text-[#111827] dark:text-white">
                        Conexión correcta
                      </p>
                      <p className="mt-0.5 font-mono text-[11px] tabular-nums text-[#6B7280] dark:text-[#9CA3AF]">
                        API {checkResult.version} · {checkResult.latencyMs} ms ·{' '}
                        {checkResult.services?.length || 0} servicios
                      </p>
                    </>
                  ) : (
                    <p>{checkResult.error}</p>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}

function ToggleRow({
  title,
  description,
  checked,
  onToggle,
  icon,
}: {
  title: string;
  description: string;
  checked: boolean;
  onToggle: () => void;
  icon?: React.ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-4 p-5">
      <div className="min-w-0">
        <p className="flex items-center gap-2 text-sm font-semibold text-[#111827] dark:text-[#F3F4F6]">
          {icon}
          <span>{title}</span>
        </p>
        <p className="mt-0.5 text-xs text-[#6B7280] dark:text-[#9CA3AF]">{description}</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={onToggle}
        className={`relative h-7 w-12 shrink-0 rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2E6BE6] focus-visible:ring-offset-2 dark:focus-visible:ring-offset-[#13161B] ${
          checked ? 'bg-[#2E6BE6]' : 'bg-[#D1D5DB] dark:bg-[#262B34]'
        }`}
      >
        <span
          className={`absolute left-0.5 top-0.5 h-6 w-6 rounded-full bg-white shadow transition-transform ${
            checked ? 'translate-x-5' : 'translate-x-0'
          }`}
        />
      </button>
    </div>
  );
}
