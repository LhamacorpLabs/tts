import { ReactNode, useEffect, useRef, useState } from "react";
import { useModal } from "../a11y";
import { Icon } from "../ui";

// A side panel that slides shut on a wide screen (remembered per `key`) and is a bottom sheet on a narrow one.
export function useDrawer(key: string, defaultHidden = false) {
  const [hidden, setHidden] = useState(() => { try { const v = localStorage.getItem(key); return v === null ? defaultHidden : v === "1"; } catch { return defaultHidden; } });
  const [sheet, setSheet] = useState(false);   // the bottom sheet, which always starts closed
  useEffect(() => { try { localStorage.setItem(key, hidden ? "1" : "0"); } catch { /* storage unavailable */ } }, [key, hidden]);
  return { hidden, sheet, show: () => { setHidden(false); setSheet(true); }, hide: () => { setHidden(true); setSheet(false); } };
}
export type DrawerState = ReturnType<typeof useDrawer>;

const SHEET = "(max-width: 900px), (max-height: 500px) and (pointer: coarse)";   // as in styles.css
const isNarrow = () => typeof window.matchMedia === "function" && window.matchMedia(SHEET).matches;

export default function Drawer({ drawer, label, children }: { drawer: DrawerState; label: string; children: ReactNode }) {
  const { hidden, sheet, show, hide } = drawer;
  const panel = useRef<HTMLElement>(null);
  const modal = sheet && isNarrow();
  useModal(panel, hide, modal);
  // Beside the page it is not modal: opening it moves focus there, and Escape or closing brings focus back.
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const root = panel.current;
    if (!sheet || isNarrow() || !root) return;
    const from = document.activeElement as HTMLElement | null;
    if (from && !root.contains(from)) { opener.current = from; root.focus({ preventScroll: true }); }
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented && root.contains(e.target as Node)) hide(); };
    root.addEventListener("keydown", onKey);
    return () => {
      root.removeEventListener("keydown", onKey);
      if (root.contains(document.activeElement) && opener.current?.isConnected) opener.current.focus();
    };
  }, [sheet]);   // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <>
      <aside ref={panel} tabIndex={-1} className="inspector drawer" data-open={sheet} data-hidden={hidden} aria-label={label} role={modal ? "dialog" : undefined} aria-modal={modal || undefined}>
        <button type="button" className="fx-edge" aria-expanded={!hidden} aria-label={`${hidden ? "Show" : "Hide"} ${label.toLowerCase()}`} onClick={hidden ? show : hide}><Icon name="chevron" /></button>
        <div className="inspector-clip"><div className="inspector-body">
          <div className="sheet-handle" aria-hidden="true" />
          {children}
        </div></div>
      </aside>
      {sheet && <div className="scrim" aria-hidden="true" onClick={hide} />}
    </>
  );
}
