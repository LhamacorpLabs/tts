import { ReactNode, useEffect, useRef, useState } from "react";
import { Icon } from "../ui";

export interface MenuItem { label: string; icon: ReactNode; onSelect: () => void; danger?: boolean }

// A "more actions" button with a small menu. Escape or a click elsewhere closes it; the arrow keys move between items.
export default function MoreMenu({ label, items }: { label: string; items: MenuItem[] }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    root.current?.querySelector<HTMLButtonElement>("[role=menuitem]")?.focus();
    const onDown = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { setOpen(false); button.current?.focus(); }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        const all = [...(root.current?.querySelectorAll<HTMLButtonElement>("[role=menuitem]") ?? [])];
        const at = all.indexOf(document.activeElement as HTMLButtonElement);
        all[(at + (e.key === "ArrowDown" ? 1 : -1) + all.length) % all.length]?.focus();
        e.preventDefault();
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  }, [open]);

  return (
    <div className="moremenu" ref={root}>
      <button ref={button} type="button" className={`icon-btn ${open ? "on" : ""}`} aria-label={label} aria-haspopup="menu" aria-expanded={open}
        onClick={() => setOpen((v) => !v)}><Icon name="more" size={20} /></button>
      {open && (
        <div className="menu" role="menu" aria-label={label}>
          {items.map((it, i) => (
            <span key={it.label}>
              {it.danger && i > 0 && <hr />}
              <button type="button" role="menuitem" className={it.danger ? "danger" : ""} onClick={() => { setOpen(false); it.onSelect(); }}>{it.icon}{it.label}</button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
