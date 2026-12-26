import {useEffect, type ReactNode} from 'react';
import {X} from 'lucide-react';

interface BottomSheetProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  children: ReactNode;
  footer?: ReactNode;
}

export function BottomSheet({open, onClose, title, subtitle, children, footer}: BottomSheetProps) {
  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', handleKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', handleKey);
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div
        className="fixed inset-0 bg-black/60 backdrop-blur-[2px] transition-opacity"
        onClick={onClose}
        aria-hidden="true"
      />
      <div className="animate-sheet-up relative z-10 flex max-h-[88vh] w-full flex-col rounded-t-3xl border border-[#E1E5EB] bg-white text-[#111827] shadow-2xl sm:max-w-lg sm:rounded-3xl dark:border-[#262B34] dark:bg-[#13161B] dark:text-[#F3F4F6]">
        <div className="flex justify-center pt-3 sm:hidden">
          <div className="h-1 w-10 rounded-full bg-[#D1D5DB] dark:bg-[#374151]" />
        </div>
        <div className="flex items-start justify-between gap-4 border-b border-[#E1E5EB] px-5 pb-4 pt-3 sm:pt-5 dark:border-[#262B34]">
          <div className="min-w-0">
            <h2 className="font-display text-lg font-semibold tracking-tight">{title}</h2>
            {subtitle && (
              <p className="mt-0.5 text-xs text-[#6B7280] dark:text-[#9CA3AF]">{subtitle}</p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar"
            className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-xl text-[#6B7280] transition-colors hover:bg-[#EEF1F4] hover:text-[#111827] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2E6BE6] dark:text-[#9CA3AF] dark:hover:bg-[#1A1E25] dark:hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
        {footer && (
          <div className="border-t border-[#E1E5EB] px-5 py-4 pb-safe dark:border-[#262B34]">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}
