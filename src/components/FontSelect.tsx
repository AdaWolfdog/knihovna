import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Check } from 'lucide-react';
import { useLanguage } from '../i18n';

const STORAGE_KEY = 'knihovnik_preferred_font';
const FONTS = [
  { id: 'default', label: 'Default' },
  { id: 'classic', label: 'Klasika' },
  { id: 'notes', label: 'Poznámky' },
  { id: 'ink', label: 'Inkoust' },
  { id: 'basic', label: 'Basic' },
  { id: 'typewriter', label: 'Psací stroj' },
] as const;

function readFont() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    return FONTS.find(({ id }) => id === saved) ?? FONTS[0];
  } catch {
    return FONTS[0];
  }
}

export function FontSelect() {
  const { t } = useLanguage();
  const [font, setFont] = useState(readFont);
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const wrapper = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    document.documentElement.dataset.font = font.id;
  }, [font]);

  useEffect(() => {
    if (!open) return;

    function closeOutside(event: PointerEvent) {
      if (event.target instanceof Node && !wrapper.current?.contains(event.target)) {
        setOpen(false);
      }
    }

    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, [open]);

  function closeAndFocusTrigger() {
    setOpen(false);
    trigger.current?.focus();
  }

  function chooseFont(next: (typeof FONTS)[number]) {
    setFont(next);
    try {
      localStorage.setItem(STORAGE_KEY, next.id);
    } catch {
      // The font still changes when browser storage is unavailable.
    }
    closeAndFocusTrigger();
  }

  return (
    <div
      ref={wrapper}
      className="relative shrink-0"
      onBlur={(event) => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
          setOpen(false);
        }
      }}
      onKeyDown={(event) => {
        if (open && event.key === 'Escape') {
          event.stopPropagation();
          closeAndFocusTrigger();
        }
      }}
    >
      <button
        ref={trigger}
        type="button"
        aria-label={`${t('fontSelect')} · ${font.label}`}
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => setOpen((previous) => !previous)}
        className="flex h-8 min-w-8 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-chrome-line bg-chrome-panel text-chrome-text hover:bg-chrome-hover focus-visible:ring-2 focus-visible:ring-chrome-muted sm:px-2"
      >
        <span className="font-sans text-base leading-none font-bold" aria-hidden="true">T</span>
        <span className="hidden whitespace-nowrap text-xs font-medium sm:inline" aria-hidden="true">
          {font.label}
        </span>
      </button>

      <div
        id={menuId}
        role="group"
        aria-label={t('fontSelect')}
        hidden={!open}
        className="absolute right-0 top-full z-40 mt-1.5 w-36 rounded-lg border border-chrome-line bg-chrome-panel p-1 shadow-lg"
      >
        {FONTS.map((option) => (
          <button
            key={option.id}
            type="button"
            data-font={option.id}
            aria-pressed={font.id === option.id}
            onClick={() => chooseFont(option)}
            className="app-font flex min-h-9 w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-base text-chrome-text hover:bg-chrome-hover focus-visible:ring-2 focus-visible:ring-chrome-muted aria-pressed:bg-chrome-hover pointer-coarse:min-h-11"
          >
            {option.label}
            {font.id === option.id && <Check className="size-4 shrink-0" aria-hidden="true" />}
          </button>
        ))}
      </div>
    </div>
  );
}
