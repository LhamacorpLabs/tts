import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import UpdateBanner from "./components/UpdateBanner";

const serve = (version: string | null) =>
  vi.spyOn(globalThis, "fetch").mockImplementation(() =>
    Promise.resolve(version === null ? new Response("<html>", { status: 200 }) : new Response(JSON.stringify({ version }))));
afterEach(() => vi.restoreAllMocks());

test("shows nothing while the server runs the same build", async () => {
  const f = serve(__APP_VERSION__);
  render(<UpdateBanner />);
  await waitFor(() => expect(f).toHaveBeenCalled());
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
});

test("shows nothing when version.json is not JSON (dev server)", async () => {
  const f = serve(null);
  render(<UpdateBanner />);
  await waitFor(() => expect(f).toHaveBeenCalled());
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
});

test("offers a refresh when the server runs a newer build, and can be dismissed", async () => {
  serve("newer");
  render(<UpdateBanner />);
  expect(await screen.findByText("A new version is available.")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Refresh" })).toBeInTheDocument();
  await userEvent.setup().click(screen.getByRole("button", { name: "Dismiss" }));
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
});

test("a failed lazy chunk load also triggers the banner", async () => {
  serve(__APP_VERSION__);
  render(<UpdateBanner />);
  window.dispatchEvent(new Event("vite:preloadError"));
  expect(await screen.findByText("A new version is available.")).toBeInTheDocument();
});
