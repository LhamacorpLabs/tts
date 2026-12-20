import { ReactNode, useEffect } from "react";

export default function ConfirmDialog({ title, children, confirmLabel = "Delete", onConfirm, onCancel }:
  { title: string; children: ReactNode; confirmLabel?: string; onConfirm: () => void; onCancel: () => void }) {
  useEffect(() => {
    const onEsc = (e: KeyboardEvent) => { if (e.key === "Escape") onCancel(); };
    window.addEventListener("keydown", onEsc);
    return () => window.removeEventListener("keydown", onEsc);
  }, [onCancel]);

  return (
    <div className="modal-scrim" onClick={onCancel}>
      <div className="dialog" role="alertdialog" aria-modal="true" aria-labelledby="dlg-title" aria-describedby="dlg-desc" onClick={(e) => e.stopPropagation()}>
        <div>
          <h2 id="dlg-title">{title}</h2>
          <p id="dlg-desc" className="muted">{children}</p>
        </div>
        <div className="dialog-actions">
          <button className="btn" autoFocus onClick={onCancel}>Cancel</button>
          <button className="btn destructive" onClick={onConfirm}>{confirmLabel}</button>
        </div>
      </div>
    </div>
  );
}
