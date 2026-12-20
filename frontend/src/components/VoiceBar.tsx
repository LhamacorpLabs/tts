import { useEffect, useMemo, useRef, useState } from "react";
import { Avatar, Icon } from "../ui";

export interface VoiceOption { value: string; name: string; group: string; note?: string; image?: string | null; pinByDefault?: boolean }

const KEY = "tts.voicebar.pins";
const GROUPS = ["My voices", "Shared with you", "Presets"];
const TABS = ["All", "In bar", "Hidden"] as const;

function loadPins(): string[] | null {
  try { const v = JSON.parse(localStorage.getItem(KEY) ?? "null"); return Array.isArray(v) ? v.filter((x) => typeof x === "string") : null; } catch { return null; }
}

// The voice row of the editor: only the voices you pinned, plus "All voices" for the full searchable list.
// Pins live in this browser; until you change them, your own voices and the first few presets are pinned.
export default function VoiceBar({ options, value, onChange }: { options: VoiceOption[]; value: string; onChange: (v: string) => void }) {
  const [stored, setStored] = useState<string[] | null>(loadPins);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [tab, setTab] = useState<(typeof TABS)[number]>("All");
  const opener = useRef<HTMLElement | null>(null);
  const sheet = useRef<HTMLDivElement>(null);

  const pins = useMemo(() => new Set(stored ?? options.filter((o) => o.pinByDefault).map((o) => o.value)), [stored, options]);
  const bar = options.filter((o) => pins.has(o.value) || o.value === value);
  const pinnedCount = options.filter((o) => pins.has(o.value)).length;

  function savePins(next: string[] | null) {
    setStored(next);
    try { next ? localStorage.setItem(KEY, JSON.stringify(next)) : localStorage.removeItem(KEY); } catch { /* storage unavailable */ }
  }
  const toggle = (v: string) => savePins(pins.has(v) ? [...pins].filter((x) => x !== v) : [...pins, v]);
  const show = (e: { currentTarget: HTMLElement }) => { opener.current = e.currentTarget; setOpen(true); };
  const close = () => { setOpen(false); setQ(""); setTab("All"); opener.current?.focus(); };

  useEffect(() => {
    if (!open) return;
    sheet.current?.querySelector<HTMLInputElement>("input[type=search]")?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);   // eslint-disable-line react-hooks/exhaustive-deps

  const needle = q.trim().toLowerCase();
  const rows = options.filter((o) => (!needle || o.name.toLowerCase().includes(needle)) && (tab === "All" || (tab === "In bar") === pins.has(o.value)));

  return (
    <>
      <div className="vbhead">
        <div className="eyebrow" id="voice-label">Voice</div>
        <button type="button" className="linkbtn" onClick={show}>Customize bar</button>
      </div>
      <div className="vpicker" role="group" aria-labelledby="voice-label">
        {bar.map((o) => (
          <button key={o.value} type="button" className={`vchip${pins.has(o.value) ? "" : " temp"}`} aria-pressed={value === o.value} onClick={() => onChange(o.value)}>
            <Avatar name={o.name} size={26} src={o.image} />{o.name}{o.note && <small>{o.note}</small>}
          </button>
        ))}
        <button type="button" className="vchip more" onClick={show}>All voices · {options.length}<Icon name="chevron" size={14} /></button>
      </div>
      {open && <div className="vscrim" aria-hidden="true" onClick={close} />}
      {open && (
        <div className="vsheet" role="dialog" aria-label="All voices" ref={sheet}>
          <div className="vsheet-top"><h3>All voices</h3><button type="button" className="linkbtn" onClick={() => savePins(null)}>Reset</button></div>
          <p className="vhint">Tap a voice to use it. Switch <b>In bar</b> on for the ones you want one tap away.</p>
          <input className="vsearch" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${options.length} voices…`} aria-label="Search voices" />
          <div className="vtabs" role="group" aria-label="Show">
            {TABS.map((t) => <button key={t} type="button" aria-pressed={tab === t} onClick={() => setTab(t)}>{t}</button>)}
          </div>
          <div className="vrows">
            {GROUPS.map((g) => {
              const r = rows.filter((o) => o.group === g);
              if (!r.length) return null;
              return (
                <div key={g} role="group" aria-label={g}>
                  <div className="vgroup">{g}</div>
                  {r.map((o) => (
                    <div key={o.value} className={`vrow${o.value === value ? " sel" : ""}`}>
                      <button type="button" className="vpick" aria-pressed={o.value === value} onClick={() => onChange(o.value)}>
                        <Avatar name={o.name} size={30} src={o.image} /><span className="vlabel">{o.name}{o.note && <small>{o.note}</small>}</span>
                      </button>
                      <button type="button" role="switch" className="vsw" aria-checked={pins.has(o.value)} aria-label={`Show ${o.name} in bar`} onClick={() => toggle(o.value)}>
                        In bar<i className="vtog" />
                      </button>
                    </div>
                  ))}
                </div>
              );
            })}
            {rows.length === 0 && <p className="vhint">No voices match.</p>}
          </div>
          <div className="vfoot"><span>{pinnedCount} of {options.length} voices in bar</span><button type="button" className="btn primary" onClick={close}>Done</button></div>
        </div>
      )}
    </>
  );
}
