export type Theme = "dark" | "light";
const KEY = "tts.theme";

export function loadTheme(): Theme {
  try { return localStorage.getItem(KEY) === "light" ? "light" : "dark"; } catch { return "dark"; }
}

/** Apply a theme to the page and remember it in this browser. */
export function applyTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "light" ? "#F5F6F2" : "#0B0C0E");
  try { localStorage.setItem(KEY, theme); } catch { /* storage unavailable */ }
}
