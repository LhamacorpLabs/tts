import { Icon } from "../ui";
import PickMenu from "./PickMenu";

export default function LanguagePicker({ value, options, onChange }: { value: string; options: string[]; onChange: (language: string) => void }) {
  return (
    <PickMenu label={`Language: ${value}`} menuLabel="Language" value={value} options={options.map((l) => ({ value: l, label: l }))} onChange={onChange} buttonClass="chip">
      <Icon name="globe" size={15} />{value}<Icon name="chevron" size={14} />
    </PickMenu>
  );
}
