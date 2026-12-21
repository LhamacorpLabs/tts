import { applyTheme, chosenTheme, loadTheme } from "./theme";

const system = (light: boolean) => { window.matchMedia = ((q: string) => ({ matches: light && q.includes("light"), addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia; };

beforeEach(() => { localStorage.clear(); delete document.documentElement.dataset.theme; system(false); });

test("without a choice the theme follows the system setting", () => {
  expect(loadTheme()).toBe("dark");
  system(true);
  expect(loadTheme()).toBe("light");
  expect(chosenTheme()).toBeNull();
});

test("a theme applied from the account menu is remembered and beats the system", () => {
  system(true);
  applyTheme("dark");
  expect(document.documentElement.dataset.theme).toBe("dark");
  expect(chosenTheme()).toBe("dark");
  expect(loadTheme()).toBe("dark");
});

test("a theme applied without remembering leaves the choice open", () => {
  applyTheme("light", false);
  expect(document.documentElement.dataset.theme).toBe("light");
  expect(chosenTheme()).toBeNull();
});
