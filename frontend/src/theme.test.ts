import { applyTheme, loadTheme } from "./theme";

beforeEach(() => { localStorage.clear(); delete document.documentElement.dataset.theme; });

test("dark is the default, and the chosen theme is remembered and applied to the page", () => {
  expect(loadTheme()).toBe("dark");
  applyTheme("light");
  expect(document.documentElement.dataset.theme).toBe("light");
  expect(loadTheme()).toBe("light");
  applyTheme("dark");
  expect(loadTheme()).toBe("dark");
});
