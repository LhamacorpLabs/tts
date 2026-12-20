import { useEffect, useRef, useState } from "react";
import { copyText } from "../copyText";
import { Icon } from "../ui";

// An icon button that copies `text`, and says so: the icon turns into a tick for a moment.
export default function CopyTextButton({ text, label, onFail, className = "" }: { text: string; label: string; onFail?: (message: string) => void; className?: string }) {
  const [done, setDone] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(timer.current), []);
  async function copy() {
    if (await copyText(text)) { setDone(true); clearTimeout(timer.current); timer.current = setTimeout(() => setDone(false), 1500); }
    else onFail?.("Could not copy. Select the text and copy it by hand.");
  }
  return (
    <button type="button" className={`icon-btn ${className} ${done ? "copied" : ""}`} aria-label={done ? "Copied" : label} title={done ? "Copied" : label} onClick={copy}>
      <Icon name={done ? "check" : "copy"} />
    </button>
  );
}
