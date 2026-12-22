import { ReactNode, useRef } from "react";
import { useModal } from "../a11y";

export default function ConfirmDialog({ title, children, confirmLabel = "Delete", onConfirm, onCancel }:
  { title: string; children: ReactNode; confirmLabel?: string; onConfirm: () => void; onCancel: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useModal(box, onCancel);

  return (
    <div className="modal-scrim" onClick={onCancel}>
      <div className="dialog" role="alertdialog" ref={box} aria-modal="true" aria-labelledby="dlg-title" aria-describedby="dlg-desc" onClick={(e) => e.stopPropagation()}>
        <div>
          <h2 id="dlg-title">{title}</h2>
          <p id="dlg-desc" className="muted">{children}</p>
        </div>
        <div className="dialog-actions">
          <button className="btn" data-autofocus onClick={onCancel}>Cancel</button>
          <button className="btn destructive" onClick={onConfirm}>{confirmLabel}</button>
        </div>
      </div>
    </div>
  );
}
