import { KeyboardEvent, ReactNode, useLayoutEffect, useRef, useState } from "react";
import { useMenu } from "../a11y";
import { Icon } from "../ui";

export interface PickOption { value: string; label: string }

/** A button that opens a menu to pick one of the options, upwards when there is more room there. */
export default function PickMenu({ label, menuLabel, value, options, onChange, className = "", buttonClass, children }: {
  label: string; menuLabel: string; value: string; options: PickOption[]; onChange: (value: string) => void
  className?: string; buttonClass: string; children: ReactNode
}) {
  const [open, setOpen] = useState(false);
  const [fit, setFit] = useState({ up: false, height: 410 });
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!open || !menu.current || !button.current) return;
    const at = button.current.getBoundingClientRect(), needed = menu.current.scrollHeight + 8;
    const below = window.innerHeight - at.bottom, up = needed > below && at.top > below;
    setFit({ up, height: Math.max(120, Math.min(410, (up ? at.top : below) - 14)) });
  }, [open]);
  useMenu(open, setOpen, root, button);

  const close = () => { setOpen(false); button.current?.focus(); };
  // Kept from the document listeners, so Escape does not also minimize the expanded editor.
  const onKeyDown = (e: KeyboardEvent) => {
    if (open && e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }
    else if (!open && e.key === "ArrowDown") { e.preventDefault(); setOpen(true); }
  };

  return (
    <div className={`langpick ${className}`} ref={root} onKeyDown={onKeyDown}>
      <button ref={button} type="button" className={`${buttonClass} ${open ? "on" : ""}`} aria-label={label} aria-haspopup="menu" aria-expanded={open}
        onClick={() => setOpen((v) => !v)}>{children}</button>
      {open && (
        <div ref={menu} className={`menu ${fit.up ? "up" : ""}`} style={{ maxHeight: fit.height }} role="menu" aria-label={menuLabel}>
          {options.map((o) => (
            <button key={o.value} type="button" role="menuitemradio" aria-checked={o.value === value} onClick={() => { onChange(o.value); close(); }}>
              {o.label}{o.value === value && <Icon name="check" size={15} />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
