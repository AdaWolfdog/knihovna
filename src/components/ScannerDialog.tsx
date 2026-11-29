import { useEffect, useId, useRef, type MouseEvent, type ReactNode } from 'react';

function isBackdrop(event: MouseEvent<HTMLDialogElement>) {
  if (event.target !== event.currentTarget) return false;
  const { left, top, right, bottom } = event.currentTarget.getBoundingClientRect();
  return event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom;
}

export function ScannerDialog({ title, onClose, children, dismissOnBackdrop = false }: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  dismissOnBackdrop?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const pointerStartedOutside = useRef(false);
  const previousFocus = useRef<HTMLElement | null>(null);
  const titleId = useId();
  useEffect(() => {
    previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog.current?.showModal();
    return () => {
      if (dialog.current?.open) dialog.current.close();
      if (dismissOnBackdrop && previousFocus.current?.isConnected) previousFocus.current.focus();
    };
  }, [dismissOnBackdrop]);

  return (
    <dialog ref={dialog} aria-labelledby={titleId}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onPointerDown={(event) => { pointerStartedOutside.current = isBackdrop(event); }}
      onPointerCancel={() => { pointerStartedOutside.current = false; }}
      onClick={(event) => {
        const clickedBackdrop = pointerStartedOutside.current && isBackdrop(event);
        pointerStartedOutside.current = false;
        if (dismissOnBackdrop && clickedBackdrop) onClose();
      }}
      className="m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-lg overflow-auto rounded-2xl border border-slate-200 bg-white p-5 text-slate-900 shadow-xl backdrop:bg-overlay/70 sm:p-6">
      <h2 id={titleId} tabIndex={-1} autoFocus className="text-lg font-bold">{title}</h2>
      {children}
    </dialog>
  );
}
