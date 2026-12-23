import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import DownloadDialog from "./components/DownloadDialog";
import { Job } from "./api";

const job = { id: "j1", voice_label: "Anna", duration_seconds: 7, size_bytes: 1048576, text: "Hello there." } as Job;

afterEach(() => { cleanup(); localStorage.clear(); });

test("the download dialog defaults to WAV and downloads the chosen format", async () => {
  const user = userEvent.setup();
  const onPick = vi.fn();
  render(<DownloadDialog job={job} onPick={onPick} onCancel={() => {}} />);
  expect(screen.getByText(/1\.0 MB/)).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Download WAV" }));
  expect(onPick).toHaveBeenLastCalledWith("wav");
  await user.click(screen.getByRole("button", { name: "MP3" }));
  await user.click(screen.getByRole("button", { name: "Download MP3" }));
  expect(onPick).toHaveBeenLastCalledWith("mp3");
});

test("Cancel and Escape close the download dialog", async () => {
  const user = userEvent.setup();
  const onCancel = vi.fn();
  render(<DownloadDialog job={job} onPick={() => {}} onCancel={onCancel} />);
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  await user.keyboard("{Escape}");
  expect(onCancel).toHaveBeenCalledTimes(2);
});

test("the download dialog opens on the format picked last time", async () => {
  localStorage.setItem("tts.downloadFormat", "mp3");
  render(<DownloadDialog job={job} onPick={() => {}} onCancel={() => {}} />);
  expect(screen.getByRole("button", { name: "Download MP3" })).toBeInTheDocument();
});
