import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { useFocusRecovery } from "./a11y";
import ConfirmDialog from "./components/ConfirmDialog";
import MoreMenu from "./components/MoreMenu";
import VoiceBar from "./components/VoiceBar";
import { Wave } from "./ui";

function Rows() {
  useFocusRecovery();
  const [rows, setRows] = useState(["one", "two", "three"]);
  const [doomed, setDoomed] = useState<string | null>(null);
  return (
    <>
      <ul>{rows.map((r) => <li key={r}><MoreMenu label={`More for ${r}`} items={[{ label: "Delete", icon: null, onSelect: () => setDoomed(r) }]} /></li>)}</ul>
      {doomed && <ConfirmDialog title="Delete?" onCancel={() => setDoomed(null)}
        onConfirm={() => { setRows((all) => all.filter((r) => r !== doomed)); setDoomed(null); }}>Gone for good.</ConfirmDialog>}
    </>
  );
}
const button = (name: string) => screen.getByRole("button", { name });

test("a dialog keeps Tab inside and gives focus back to where it came from", async () => {
  const user = userEvent.setup();
  render(<Rows />);
  button("More for one").focus();
  await user.keyboard("{Enter}{Enter}");   // open the menu, pick Delete
  expect(button("Cancel")).toHaveFocus();
  await user.tab();
  expect(button("Delete")).toHaveFocus();
  await user.tab();
  expect(button("Cancel")).toHaveFocus();
  await user.tab({ shift: true });
  expect(button("Delete")).toHaveFocus();
  await user.keyboard("{Escape}");
  expect(button("More for one")).toHaveFocus();
});

test("deleting a row moves focus to the one that takes its place", async () => {
  const user = userEvent.setup();
  render(<Rows />);
  button("More for two").focus();
  await user.keyboard("{Enter}{Enter}");
  await user.tab();
  await user.keyboard("{Enter}");
  expect(button("More for three")).toHaveFocus();
});

test("Tab and Escape leave a menu through its button", async () => {
  const user = userEvent.setup();
  render(<Rows />);
  button("More for one").focus();
  await user.keyboard("{ArrowDown}");
  expect(screen.getByRole("menuitem", { name: "Delete" })).toHaveFocus();
  await user.tab();
  expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  expect(button("More for two")).toHaveFocus();
});

test("the voice picker is walked with the arrows, and Enter in the search takes the first match", async () => {
  const user = userEvent.setup();
  const onChange = vi.fn();
  render(<VoiceBar onFavorite={vi.fn()} value="" onChange={onChange} options={["aiden", "ryan"].map((n) => ({ value: n, name: n, group: "Presets" }))} />);
  const opener = screen.getByRole("button", { name: /Choose a voice/ });
  opener.focus();
  await user.keyboard("{Enter}");
  const search = screen.getByRole("searchbox");
  expect(search).toHaveFocus();
  await user.keyboard("{ArrowDown}{ArrowDown}");
  expect(button("ryan")).toHaveFocus();
  await user.keyboard("{Home}ry");   // Home goes back to the search box
  expect(search).toHaveFocus();
  await user.keyboard("{Enter}");
  expect(onChange).toHaveBeenCalledWith("ryan");
  expect(opener).toHaveFocus();
});

test("a waveform is a slider that seeks with the keys", async () => {
  const user = userEvent.setup();
  const player = { playing: null, error: "", toggle: vi.fn(), progress: () => 0, seek: vi.fn() };
  render(<Wave seed="a" play={{ player, id: "a", path: "/a" }} />);
  await user.tab();
  const slider = screen.getByRole("slider", { name: "Playback position" });
  expect(slider).toHaveFocus();
  await user.keyboard("{ArrowRight}");
  expect(player.seek).toHaveBeenLastCalledWith("a", "/a", 0.05);
  expect(slider).toHaveAttribute("aria-valuenow", "5");
  await user.keyboard("{End} ");
  expect(player.seek).toHaveBeenLastCalledWith("a", "/a", 0.99);
  expect(player.toggle).toHaveBeenCalledWith("a", "/a");
});
