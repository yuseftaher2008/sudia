import { useEffect, type ReactNode } from "react";

interface ModalProps {
  onClose: () => void;
  /** Blocks Escape/backdrop closing while a submit is in flight. */
  closeDisabled?: boolean;
  labelledBy: string;
  children: ReactNode;
}

/** Centered dialog with dimmed backdrop; closes on Escape or backdrop click. */
export function Modal({ onClose, closeDisabled = false, labelledBy, children }: ModalProps) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !closeDisabled) onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [onClose, closeDisabled]);

  return (
    <div
      className="modal-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !closeDisabled) onClose();
      }}
    >
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby={labelledBy}>
        {children}
      </div>
    </div>
  );
}
