import {useMemo, useState} from 'react';
import {
  ArrowDownToLine,
  ChevronRight,
  Clock,
  Copy,
  Film,
  Music2,
  RotateCcw,
  Search,
  Trash2,
} from 'lucide-react';
import type {HistoryItem} from '../types';
import {formatRelativeDate} from '../lib/platforms';
import {BottomSheet} from './BottomSheet';

interface HistoryViewProps {
  items: HistoryItem[];
  onRetryUrl: (url: string) => void;
  onDeleteItem: (id: string) => void;
  onClearAll: () => void;
  onNotify: (message: string) => void;
  selectedItem: HistoryItem | null;
  onSelectItem: (item: HistoryItem | null) => void;
}

type HistoryFilter = 'all' | 'ready' | 'pending_server' | 'error';

const STATUS_LABEL: Record<HistoryItem['status'], string> = {
  ready: 'Listo',
  pending_server: 'Sin servidor',
  error: 'Error',
};

export function HistoryView({
  items,
  onRetryUrl,
  onDeleteItem,
  onClearAll,
  onNotify,
  selectedItem,
  onSelectItem,
}: HistoryViewProps) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<HistoryFilter>('all');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((item) => {
      if (filter !== 'all' && item.status !== filter) return false;
      if (!q) return true;
      return (
        item.title.toLowerCase().includes(q) ||
        item.platformLabel.toLowerCase().includes(q) ||
        item.url.toLowerCase().includes(q)
      );
    });
  }, [items, query, filter]);

  const handleCopy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onNotify('Enlace copiado.');
    } catch {
      onNotify('No se pudo copiar automáticamente.');
    }
  };

  return (
    <div className="space-y-5 animate-fade-in">
      <div className="flex items-end justify-between gap-4 px-1">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight">Historial</h1>
          <p className="mt-1 text-xs text-[#6B7280] dark:text-[#9CA3AF]">
            Guardado localmente en tu dispositivo · <span className="tabular-nums">{items.length}</span>{' '}
            {items.length === 1 ? 'registro' : 'registros'}
          </p>
        </div>
        {items.length > 0 && (
          <button
            type="button"
            onClick={onClearAll}
            className="min-h-[40px] whitespace-nowrap rounded-xl px-3 text-xs font-semibold text-[#6B7280] transition-colors hover:bg-[#EEF1F4] hover:text-red-500 dark:text-[#9CA3AF] dark:hover:bg-[#1A1E25] dark:hover:text-red-400"
          >
            Vaciar
          </button>
        )}
      </div>

      {items.length > 0 && (
        <div className="space-y-3">
          <div className="flex items-center gap-2 rounded-2xl border border-[#E1E5EB] bg-white px-3.5 dark:border-[#262B34] dark:bg-[#13161B]">
            <Search className="h-4 w-4 shrink-0 text-[#9CA3AF]" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Buscar por título o plataforma"
              className="min-h-[44px] w-full bg-transparent text-sm text-[#111827] placeholder:text-[#9CA3AF] focus:outline-none dark:text-[#F3F4F6] dark:placeholder:text-[#6B7280]"
            />
          </div>

          <div className="flex items-center gap-1 overflow-x-auto rounded-2xl bg-[#EEF1F4] p-1 dark:bg-[#13161B]">
            {(
              [
                {value: 'all', label: 'Todo'},
                {value: 'ready', label: 'Listos'},
                {value: 'pending_server', label: 'Pendientes'},
                {value: 'error', label: 'Error'},
              ] as const
            ).map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => setFilter(opt.value)}
                className={`min-h-[38px] flex-1 whitespace-nowrap rounded-xl px-3 text-xs font-semibold transition-colors ${
                  filter === opt.value
                    ? 'bg-white text-[#111827] shadow-sm dark:bg-[#1A1E25] dark:text-white'
                    : 'text-[#6B7280] hover:text-[#111827] dark:text-[#9CA3AF] dark:hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {filtered.length === 0 ? (
        <div className="rounded-3xl border border-[#E1E5EB] bg-white px-6 py-12 text-center dark:border-[#262B34] dark:bg-[#13161B]">
          <Clock className="mx-auto h-7 w-7 text-[#9CA3AF]" />
          <p className="mt-3 text-sm font-semibold text-[#111827] dark:text-[#F3F4F6]">
            {items.length === 0 ? 'Aún no hay descargas' : 'Sin coincidencias'}
          </p>
          <p className="mx-auto mt-1 max-w-xs text-xs leading-relaxed text-[#6B7280] dark:text-[#9CA3AF]">
            {items.length === 0
              ? 'Los enlaces que prepares aparecerán aquí para volver a abrirlos o repetir la descarga.'
              : 'Prueba con otro término o cambia el filtro seleccionado.'}
          </p>
        </div>
      ) : (
        <div className="divide-y divide-[#E1E5EB] rounded-3xl border border-[#E1E5EB] bg-white dark:divide-[#262B34] dark:border-[#262B34] dark:bg-[#13161B]">
          {filtered.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectItem(item)}
              className="flex min-h-[68px] w-full items-center gap-3.5 px-4 py-3 text-left transition-colors first:rounded-t-3xl last:rounded-b-3xl hover:bg-[#F6F7F9] dark:hover:bg-[#1A1E25]"
            >
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#EEF1F4] text-[#4B5563] dark:bg-[#1A1E25] dark:text-[#9CA3AF]">
                {item.mode === 'audio' ? (
                  <Music2 className="h-4 w-4" />
                ) : (
                  <Film className="h-4 w-4" />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-[#111827] dark:text-[#F3F4F6]">
                  {item.title}
                </p>
                <p className="mt-0.5 truncate text-xs text-[#6B7280] dark:text-[#9CA3AF]">
                  {item.platformLabel} · {item.qualityLabel} · {STATUS_LABEL[item.status]} ·{' '}
                  {formatRelativeDate(item.createdAt)}
                </p>
              </div>
              <ChevronRight className="h-4 w-4 shrink-0 text-[#9CA3AF]" />
            </button>
          ))}
        </div>
      )}

      {/* Detail Bottom Sheet */}
      <BottomSheet
        open={Boolean(selectedItem)}
        onClose={() => onSelectItem(null)}
        title={selectedItem?.title || 'Detalle'}
        subtitle={
          selectedItem
            ? `${selectedItem.platformLabel} · ${selectedItem.qualityLabel} · ${STATUS_LABEL[selectedItem.status]}`
            : undefined
        }
        footer={
          selectedItem && (
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => {
                  onDeleteItem(selectedItem.id);
                  onSelectItem(null);
                }}
                aria-label="Eliminar registro"
                className="flex min-h-[48px] min-w-[48px] items-center justify-center rounded-xl border border-[#E1E5EB] text-red-500 transition-colors hover:bg-red-50 dark:border-[#262B34] dark:hover:bg-red-950/30"
              >
                <Trash2 className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => {
                  onRetryUrl(selectedItem.url);
                  onSelectItem(null);
                }}
                className="flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-xl bg-[#2E6BE6] px-4 text-sm font-semibold text-white transition-colors hover:bg-[#2557C2]"
              >
                <RotateCcw className="h-4 w-4" />
                <span>Cargar de nuevo</span>
              </button>
            </div>
          )
        }
      >
        {selectedItem && (
          <div className="space-y-4">
            <div className="rounded-2xl bg-[#F6F7F9] p-3.5 dark:bg-[#0B0D10]">
              <p className="text-xs font-medium text-[#6B7280] dark:text-[#9CA3AF]">Enlace original</p>
              <p className="mt-1 break-all font-mono text-xs text-[#111827] dark:text-[#F3F4F6]">
                {selectedItem.url}
              </p>
              <button
                type="button"
                onClick={() => void handleCopy(selectedItem.url)}
                className="mt-3 flex min-h-[40px] items-center gap-1.5 rounded-xl bg-white px-3.5 text-xs font-semibold text-[#111827] transition-colors hover:bg-[#EEF1F4] dark:bg-[#1A1E25] dark:text-[#F3F4F6] dark:hover:bg-[#262B34]"
              >
                <Copy className="h-3.5 w-3.5" />
                <span>Copiar enlace</span>
              </button>
            </div>

            {selectedItem.message && (
              <p className="text-xs leading-relaxed text-[#6B7280] dark:text-[#9CA3AF]">
                {selectedItem.message}
              </p>
            )}

            {selectedItem.downloadUrl && (
              <a
                href={selectedItem.downloadUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl border border-[#E1E5EB] text-sm font-semibold text-[#111827] transition-colors hover:bg-[#F6F7F9] dark:border-[#262B34] dark:text-[#F3F4F6] dark:hover:bg-[#1A1E25]"
              >
                <ArrowDownToLine className="h-4 w-4 text-[#2E6BE6]" />
                <span>Abrir enlace de descarga</span>
              </a>
            )}
          </div>
        )}
      </BottomSheet>
    </div>
  );
}
