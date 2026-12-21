import { ReactNode, useEffect, useState } from "react";
import { Icon } from "../ui";

// A side panel that slides shut on a wide screen (remembered per `key`) and is a bottom sheet on a narrow one.
export function useDrawer(key: string, defaultHidden = false) {
  const [hidden, setHidden] = useState(() => { try { const v = localStorage.getItem(key); return v === null ? defaultHidden : v === "1"; } catch { return defaultHidden; } });
  const [sheet, setSheet] = useState(false);   // the bottom sheet, which always starts closed
  useEffect(() => { try { localStorage.setItem(key, hidden ? "1" : "0"); } catch { /* storage unavailable */ } }, [key, hidden]);
  return { hidden, sheet, show: () => { setHidden(false); setSheet(true); }, hide: () => { setHidden(true); setSheet(false); } };
}
export type DrawerState = ReturnType<typeof useDrawer>;

export default function Drawer({ drawer, label, children }: { drawer: DrawerState; label: string; children: ReactNode }) {
  const { hidden, sheet, show, hide } = drawer;
  return (
    <>
      <aside className="inspector drawer" data-open={sheet} data-hidden={hidden} aria-label={label}>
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
