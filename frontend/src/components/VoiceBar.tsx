import { KeyboardEvent, useId, useMemo, useRef, useState } from "react";
import { moveFocus, useModal } from "../a11y";
import { Avatar, Icon } from "../ui";

export interface VoiceOption { value: string; name: string; group: string; note?: string; image?: string | null }

const GROUPS = ["My voices", "Shared with you", "Presets"];

// The voice of the editor: one button showing the current voice, opening a searchable list grouped by where the voice comes from.
// `label` names the button; with `compact` it is only read out, not shown, so the picker fits in a row of a script.
export default function VoiceBar({ options, value, onChange, label = "Voice", compact = false }:
  { options: VoiceOption[]; value: string; onChange: (v: string) => void; label?: string; compact?: boolean }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const opener = useRef<HTMLButtonElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const current = options.find((o) => o.value === value);

  const close = () => { setOpen(false); setQ(""); };
  const choose = (v: string) => { onChange(v); close(); };
  useModal(sheet, close, open);

  const needle = q.trim().toLowerCase();
  const rows = useMemo(() => options.filter((o) => !needle || o.name.toLowerCase().includes(needle)), [options, needle]);

  // Up and down move between the search box and the voices; Enter in the search box takes the first match.
  function onKeyDown(e: KeyboardEvent) {
    const search = sheet.current!.querySelector<HTMLInputElement>("input[type=search]")!;
    const picks = [...sheet.current!.querySelectorAll<HTMLButtonElement>(".vpick")];
    const typing = e.target === search;
    if (typing && e.key === "Enter") { e.preventDefault(); picks[0]?.click(); }
    else if (e.key === "ArrowDown" || e.key === "ArrowUp" || (!typing && (e.key === "Home" || e.key === "End"))) moveFocus(e, [search, ...picks]);
  }

  return (
    <>
      <div className={compact ? "sr-only" : "eyebrow"} id={`${id}-label`}>{label}</div>
      <button ref={opener} type="button" className={`vselect${compact ? " compact" : ""}`} aria-haspopup="dialog" aria-expanded={open} aria-labelledby={`${id}-label ${id}-current`} onClick={() => setOpen(true)}>
        <Avatar name={current?.name ?? "?"} size={compact ? 26 : 34} src={current?.image} />
        <span className="vselect-name" id={`${id}-current`}>{current?.name ?? "Choose a voice"}{current?.note && !compact && <small>{current.note}</small>}</span>
        <Icon name="chevron" size={16} />
      </button>
      {open && <div className="vscrim" aria-hidden="true" onClick={close} />}
      {open && (
        <div className="vsheet" role="dialog" aria-modal="true" aria-label="Choose a voice" ref={sheet} onKeyDown={onKeyDown}>
          <div className="vsheet-top"><h3>Choose a voice</h3><button type="button" className="icon-btn" aria-label="Close" onClick={close}><Icon name="x" /></button></div>
          <input data-autofocus className="vsearch" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${options.length} voices…`} aria-label="Search voices" />
          <div className="vrows">
            {GROUPS.map((g) => {
              const r = rows.filter((o) => o.group === g);
              if (!r.length) return null;
              return (
                <div key={g} role="group" aria-label={g}>
                  <div className="vgroup">{g}</div>
                  {r.map((o) => (
                    <div key={o.value} className={`vrow${o.value === value ? " sel" : ""}`}>
                      <button type="button" className="vpick" aria-pressed={o.value === value} onClick={() => choose(o.value)}>
                        <Avatar name={o.name} size={30} src={o.image} /><span className="vlabel">{o.name}{o.note && <small>{o.note}</small>}</span>
                        {o.value === value && <Icon name="check" size={16} />}
                      </button>
                    </div>
                  ))}
                </div>
              );
            })}
            {rows.length === 0 && <p className="vhint">No voices match.</p>}
          </div>
        </div>
      )}
    </>
  );
}
