import { ReactNode, useRef, useState } from "react";
import { useMenu } from "../a11y";
import { Icon } from "../ui";

export interface MenuItem { label: string; icon: ReactNode; onSelect: () => void; danger?: boolean }

// A "more actions" button with a small menu. Escape or a click elsewhere closes it; the arrow keys move between items.
export default function MoreMenu({ label, items }: { label: string; items: MenuItem[] }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useMenu(open, setOpen, root, button);

  return (
    <div className="moremenu" ref={root}>
      <button ref={button} type="button" className={`icon-btn ${open ? "on" : ""}`} aria-label={label} aria-haspopup="menu" aria-expanded={open}
        onClick={() => setOpen((v) => !v)} onKeyDown={(e) => { if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); } }}><Icon name="more" size={20} /></button>
      {open && (
        <div className="menu" role="menu" aria-label={label}>
          {items.map((it, i) => (
            <span key={it.label}>
              {it.danger && i > 0 && <hr />}
              <button type="button" role="menuitem" className={it.danger ? "danger" : ""} onClick={() => { setOpen(false); button.current?.focus(); it.onSelect(); }}>{it.icon}{it.label}</button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
