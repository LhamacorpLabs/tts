import { useEffect, useRef, useState } from "react";
import { Avatar, Icon } from "../ui";

export interface VoiceOption { value: string; name: string; group: string; note?: string; image?: string | null }

// One compact button that shows the current voice and opens a searchable, grouped list (a bottom sheet on a phone).
export default function VoicePicker({ options, value, onChange }: { options: VoiceOption[]; value: string; onChange: (v: string) => void }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const current = options.find((o) => o.value === value);

  useEffect(() => {
    if (!open) return;
    search.current?.focus();
    const sel = list.current?.querySelector<HTMLElement>("[aria-selected=true]");
    if (list.current && sel) list.current.scrollTop = Math.max(0, sel.offsetTop - list.current.clientHeight / 2);   // not scrollIntoView: it would also scroll the page
    const onDown = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); button.current?.focus(); } };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  }, [open]);

  const needle = q.trim().toLowerCase();
  const shown = options.filter((o) => !needle || o.name.toLowerCase().includes(needle) || (o.note ?? "").toLowerCase().includes(needle));
  const groups = [...new Set(shown.map((o) => o.group))];
  const pick = (v: string) => { onChange(v); setOpen(false); setQ(""); button.current?.focus(); };

  return (
    <div className="vpick" ref={root}>
      <button ref={button} type="button" className="vtrigger" aria-haspopup="listbox" aria-expanded={open} aria-label={`Voice: ${current?.name ?? "none"}. Change voice`}
        onClick={() => setOpen((v) => !v)}>
        {current ? <Avatar name={current.name} size={28} src={current.image} /> : <span className="avatar" style={{ width: 28, height: 28 }} aria-hidden="true" />}
        <span className="vlabel">{current?.name ?? "Choose a voice"}{current?.note && <small>{current.note}</small>}</span>
        <Icon name="chevron" size={16} />
      </button>
      {open && <div className="vscrim" aria-hidden="true" />}
      {open && (
        <div className="vpop" role="dialog" aria-label="Choose a voice">
          <div className="vsheet-handle" aria-hidden="true" />
          <input ref={search} className="vsearch" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${options.length} voices…`} aria-label="Search voices" />
          <div className="vlist" ref={list} role="listbox" aria-label="Voices">
            {groups.map((g) => (
              <div key={g} role="group" aria-label={g}>
                <div className="vgroup">{g}</div>
                {shown.filter((o) => o.group === g).map((o) => (
                  <button key={o.value} type="button" role="option" aria-selected={o.value === value} className="vopt" onClick={() => pick(o.value)}>
                    <Avatar name={o.name} size={30} src={o.image} />
                    <span className="vlabel">{o.name}{o.note && <small>{o.note}</small>}</span>
                    {o.value === value && <Icon name="check" size={16} />}
                  </button>
                ))}
              </div>
            ))}
            {shown.length === 0 && <p className="empty">No voices match.</p>}
          </div>
        </div>
      )}
    </div>
  );
}
