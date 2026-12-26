import { TONE_PRESETS } from "../tonePresets";
import { Icon } from "../ui";
import PickMenu from "./PickMenu";

const OPTIONS = TONE_PRESETS.map((t) => ({ value: t.instruct, label: t.name }));

/** Fills the tone field next to it, inside a `.tonefield`, with a ready-made instruction. */
export default function TonePicker({ label = "Tone presets", value, onChange }: { label?: string; value: string; onChange: (instruct: string) => void }) {
  return (
    <PickMenu className="tonepick" label={label} menuLabel={label} value={value} options={OPTIONS} onChange={onChange} buttonClass="icon-btn">
      <Icon name="chevron" size={14} />
    </PickMenu>
  );
}
