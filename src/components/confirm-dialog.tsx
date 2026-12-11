"use client";

import { useRef } from "react";
import { buttonDanger, buttonGhost } from "@/lib/styles";
import { AlertTriangleIcon } from "./icons";
import { Modal } from "./modal";

interface ConfirmDialogProps {
  title: string;
  message: string;
  confirmLabel: string;
  onConfirm: () => void;
  onClose: () => void;
}

/** Destructive-action confirmation dialog. Focus starts on Cancel so an
 * accidental Enter can never confirm. */
export function ConfirmDialog({ title, message, confirmLabel, onConfirm, onClose }: ConfirmDialogProps) {
  const cancelRef = useRef<HTMLButtonElement>(null);

  return (
    <Modal title={title} onClose={onClose} initialFocusRef={cancelRef}>
      <div className="flex items-start gap-3">
        <span
          className="shrink-0 rounded-md bg-danger/10 p-1.5 text-danger ring-1 ring-inset ring-danger/30"
          aria-hidden="true"
        >
          <AlertTriangleIcon className="h-4 w-4" />
        </span>
        <p className="text-[12px] leading-[18px] text-tx2">{message}</p>
      </div>
      <div className="mt-5 flex justify-end gap-3">
        <button ref={cancelRef} type="button" className={buttonGhost} onClick={onClose}>
          Cancel
        </button>
        <button type="button" className={buttonDanger} onClick={onConfirm}>
          {confirmLabel}
        </button>
      </div>
    </Modal>
  );
}
