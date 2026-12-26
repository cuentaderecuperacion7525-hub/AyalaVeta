import {useState} from 'react';
import {Download, Share, Smartphone} from 'lucide-react';
import {usePWAInstall} from '../hooks/usePWAInstall';
import {isNativeAndroidApp} from '../lib/nativeMediaBridge';
import {BottomSheet} from './BottomSheet';

interface PWAInstallButtonProps {
  variant?: 'compact' | 'full';
}

export function PWAInstallButton({variant = 'compact'}: PWAInstallButtonProps) {
  const {isInstallable, isInstalled, isIOS, isAndroid, install} = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);
  const nativeAndroid = isNativeAndroidApp();

  if (nativeAndroid || isInstalled) {
    if (variant === 'full') {
      return (
        <div className="flex items-center gap-2 text-sm text-[#6B7280] dark:text-[#9CA3AF]">
          <Smartphone className="h-4 w-4 text-emerald-500" />
          <span>
            {nativeAndroid
              ? 'App Android nativa instalada · Descarga directa activa'
              : 'Instalada como aplicación independiente'}
          </span>
        </div>
      );
    }
    return null;
  }

  const handlePress = () => {
    if (isInstallable) {
      void install();
    } else {
      setShowGuide(true);
    }
  };

  if (variant === 'compact') {
    if (!isInstallable && !isIOS) return null;
    return (
      <>
        <button
          type="button"
          onClick={handlePress}
          className="flex min-h-[40px] items-center gap-1.5 whitespace-nowrap rounded-xl bg-[#2E6BE6] px-3.5 text-xs font-semibold text-white transition-colors hover:bg-[#2557C2] active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2E6BE6] focus-visible:ring-offset-2 dark:focus-visible:ring-offset-[#0B0D10]"
        >
          <Download className="h-3.5 w-3.5 shrink-0" />
          <span>Instalar</span>
        </button>

        <InstallGuideSheet
          open={showGuide}
          onClose={() => setShowGuide(false)}
          isIOS={isIOS}
          isAndroid={isAndroid}
        />
      </>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={handlePress}
        className="flex min-h-[48px] w-full items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-[#2E6BE6] px-5 text-sm font-semibold text-white transition-all hover:bg-[#2557C2] active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2E6BE6] focus-visible:ring-offset-2 dark:focus-visible:ring-offset-[#13161B]"
      >
        <Download className="h-4 w-4 shrink-0" />
        <span>{isInstallable ? 'Instalar Veta en el celular' : 'Ver cómo instalar en móvil'}</span>
      </button>

      <InstallGuideSheet
        open={showGuide}
        onClose={() => setShowGuide(false)}
        isIOS={isIOS}
        isAndroid={isAndroid}
      />
    </>
  );
}

function InstallGuideSheet({
  open,
  onClose,
  isIOS,
  isAndroid,
}: {
  open: boolean;
  onClose: () => void;
  isIOS: boolean;
  isAndroid: boolean;
}) {
  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title={isIOS ? 'Instalar en iPhone / iPad' : isAndroid ? 'Instalar en Android' : 'Instalar en tu celular'}
      subtitle="Se abrirá a pantalla completa sin barras del navegador"
      footer={
        <button
          type="button"
          onClick={onClose}
          className="min-h-[48px] w-full rounded-xl bg-[#EEF1F4] text-sm font-semibold text-[#111827] transition-colors hover:bg-[#E1E5EB] dark:bg-[#1A1E25] dark:text-[#F3F4F6] dark:hover:bg-[#262B34]"
        >
          Entendido
        </button>
      }
    >
      {isIOS ? (
        <ol className="space-y-4 text-sm leading-relaxed text-[#374151] dark:text-[#D1D5DB]">
          <li className="flex gap-3">
            <span className="font-mono text-xs font-semibold text-[#2E6BE6]">01</span>
            <span>
              Abre esta página en <strong>Safari</strong> y pulsa el botón{' '}
              <strong className="inline-flex items-center gap-1">
                Compartir <Share className="inline h-3.5 w-3.5" />
              </strong>{' '}
              en la barra inferior.
            </span>
          </li>
          <li className="flex gap-3">
            <span className="font-mono text-xs font-semibold text-[#2E6BE6]">02</span>
            <span>Desliza hacia abajo y elige <strong>Agregar a inicio</strong>.</span>
          </li>
          <li className="flex gap-3">
            <span className="font-mono text-xs font-semibold text-[#2E6BE6]">03</span>
            <span>Confirma en <strong>Agregar</strong> para crear el ícono de Veta.</span>
          </li>
        </ol>
      ) : (
        <ol className="space-y-4 text-sm leading-relaxed text-[#374151] dark:text-[#D1D5DB]">
          <li className="flex gap-3">
            <span className="font-mono text-xs font-semibold text-[#2E6BE6]">01</span>
            <span>Abre este enlace en <strong>Chrome</strong> o <strong>Brave</strong> en tu teléfono Android.</span>
          </li>
          <li className="flex gap-3">
            <span className="font-mono text-xs font-semibold text-[#2E6BE6]">02</span>
            <span>Pulsa el menú de tres puntos y selecciona <strong>Instalar aplicación</strong> o <strong>Agregar a la pantalla principal</strong>.</span>
          </li>
          <li className="flex gap-3">
            <span className="font-mono text-xs font-semibold text-[#2E6BE6]">03</span>
            <span>Al instalarla en Android, también aparecerá en el menú <strong>Compartir</strong> para enviar enlaces directo a Veta.</span>
          </li>
        </ol>
      )}
    </BottomSheet>
  );
}
