import { KeyboardEvent, useLayoutEffect, useRef, useState } from "react";
import { useMenu } from "../a11y";
import { Icon } from "../ui";

export default function LanguagePicker({ value, options, onChange }: { value: string; options: string[]; onChange: (language: string) => void }) {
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
    <div className="langpick" ref={root} onKeyDown={onKeyDown}>
      <button ref={button} type="button" className={`chip ${open ? "on" : ""}`} aria-label={`Language: ${value}`} aria-haspopup="menu" aria-expanded={open}
        onClick={() => setOpen((v) => !v)}><Icon name="globe" size={15} />{value}<Icon name="chevron" size={14} /></button>
      {open && (
        <div ref={menu} className={`menu ${fit.up ? "up" : ""}`} style={{ maxHeight: fit.height }} role="menu" aria-label="Language">
          {options.map((l) => (
            <button key={l} type="button" role="menuitemradio" aria-checked={l === value} onClick={() => { onChange(l); close(); }}>
              {l}{l === value && <Icon name="check" size={15} />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
