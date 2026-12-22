import { useEffect, useRef, useState } from "react";
import { Icon } from "../ui";

// Long enough to see the mic take off before the Studio replaces the page.
const LAUNCH_MS = 300;

// The round mic on a voice card: "speak with this voice in the Studio".
export default function UseVoiceButton({ name, onUse }: { name: string; onUse: () => void }) {
  const [launching, setLaunching] = useState(false);
  const timer = useRef<number>();
  useEffect(() => () => window.clearTimeout(timer.current), []);   // leaving the page first cancels it

  function use() {
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return onUse();
    if (launching) return;
    setLaunching(true);
    timer.current = window.setTimeout(onUse, LAUNCH_MS);
  }

  return (
    <button className={`muse ${launching ? "go" : ""}`} aria-label={`Use ${name} in Studio`} title="Use in Studio" onClick={use}>
      <span><Icon name="mic" size={16} /></span>
    </button>
  );
}
