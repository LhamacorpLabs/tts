export type Theme = "dark" | "light";
const KEY = "tts.theme";
const QUERY = "(prefers-color-scheme: light)";

const systemTheme = (): Theme => (typeof window.matchMedia === "function" && window.matchMedia(QUERY).matches ? "light" : "dark");

/** What the person picked in the account menu, or null while they have not (then the system setting decides). */
export function chosenTheme(): Theme | null {
  try { const v = localStorage.getItem(KEY); return v === "light" || v === "dark" ? v : null; } catch { return null; }
}

export const loadTheme = (): Theme => chosenTheme() ?? systemTheme();

/** Show a theme on the page. `remember` keeps it as the person's own choice; without it the system setting stays in charge. */
export function applyTheme(theme: Theme, remember = true) {
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "light" ? "#F5F6F2" : "#0B0C0E");
  if (remember) { try { localStorage.setItem(KEY, theme); } catch { /* storage unavailable */ } }
}

/** Apply the starting theme and, until the person picks one, follow the system as it changes. */
export function startTheme() {
  applyTheme(loadTheme(), false);
  if (typeof window.matchMedia !== "function") return;
  window.matchMedia(QUERY).addEventListener("change", () => { if (!chosenTheme()) applyTheme(systemTheme(), false); });
}
