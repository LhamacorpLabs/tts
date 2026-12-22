import { KeyboardEvent as ReactKeyboardEvent, RefObject, useEffect, useLayoutEffect, useRef } from "react";

// Keyboard behaviour shared by the dialogs, menus and waveforms.

const FOCUSABLE = "a[href], button, input, select, textarea, audio[controls], [tabindex]";

/** The elements Tab can reach inside `root`, in order. */
export function tabbable(root: ParentNode): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) =>
    el.tabIndex >= 0 && !el.matches(":disabled") && !el.closest("[hidden]") && (el.checkVisibility?.({ visibilityProperty: true }) ?? true));
}

const stack: object[] = [];   // open modals, the top one last: only it answers the keyboard

/**
 * A modal surface: focus moves in (to `[data-autofocus]`, else the first control), Tab stays in, Escape closes, and
 * focus goes back to where it came from. Give the initial control `data-autofocus` rather than `autoFocus`, which would
 * run before the hook has noted where focus was.
 */
export function useModal(ref: RefObject<HTMLElement>, onClose: () => void, active = true) {
  const close = useRef(onClose);
  close.current = onClose;
  useLayoutEffect(() => {
    const root = ref.current;
    if (!active || !root) return;
    const me = {};
    stack.push(me);
    const opener = document.activeElement as HTMLElement | null;
    (root.querySelector<HTMLElement>("[data-autofocus]") ?? tabbable(root)[0])?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (stack[stack.length - 1] !== me) return;
      if (e.key === "Escape") { e.preventDefault(); close.current(); return; }
      if (e.key !== "Tab") return;
      const all = tabbable(root);
      const first = all[0], last = all[all.length - 1], at = document.activeElement;
      const outside = !root.contains(at);
      if (e.shiftKey && (outside || at === first)) { e.preventDefault(); last?.focus(); }
      else if (!e.shiftKey && (outside || at === last)) { e.preventDefault(); first?.focus(); }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      stack.splice(stack.indexOf(me), 1);
      if (!opener?.isConnected || opener === document.body) return;
      opener.focus();
      // A surface that stays on the page (the sheet) gets its focus restored by React as the commit ends; take it back.
      queueMicrotask(() => { if (root.contains(document.activeElement)) opener.focus(); });
    };
  }, [active, ref]);
}

/** Arrow keys, Home and End over a list of items; returns whether the key was one of them. */
export function moveFocus(e: KeyboardEvent | ReactKeyboardEvent, items: HTMLElement[]): boolean {
  const at = items.indexOf(document.activeElement as HTMLElement);
  const to = e.key === "ArrowDown" ? (at + 1) % items.length
    : e.key === "ArrowUp" ? (at <= 0 ? items.length - 1 : at - 1)
    : e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : null;
  if (to === null || !items.length) return false;
  e.preventDefault();
  items[to].focus();
  return true;
}

const ITEMS = "[role=menuitem], [role=menuitemradio]";

/** A dropdown menu inside `root`, opened by `trigger`. */
export function useMenu(open: boolean, setOpen: (open: boolean) => void, root: RefObject<HTMLElement>, trigger: RefObject<HTMLElement>) {
  useEffect(() => {
    if (!open) return;
    const items = () => [...(root.current?.querySelectorAll<HTMLElement>(ITEMS) ?? [])];
    (items().find((i) => i.getAttribute("aria-checked") === "true") ?? items()[0])?.focus();
    const onDown = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { setOpen(false); trigger.current?.focus(); }
      // Tab is left to carry on from the trigger, as if the menu had never been there.
      else if (e.key === "Tab") { setOpen(false); trigger.current?.focus(); }
      else moveFocus(e, items());
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  }, [open, setOpen, root, trigger]);
}

/** Props that turn a waveform into a slider: arrows step, Home and End jump, Space or Enter plays and pauses. */
export function seekSlider(label: string, progress: number, seek: (fraction: number) => void, toggle: () => void) {
  const percent = Math.round(progress * 100);
  return {
    role: "slider", tabIndex: 0, "aria-label": label, "aria-valuemin": 0, "aria-valuemax": 100,
    "aria-valuenow": percent, "aria-valuetext": `${percent}% played`,
    onKeyDown: (e: ReactKeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const to = e.key === "ArrowRight" || e.key === "ArrowUp" ? progress + 0.05
        : e.key === "ArrowLeft" || e.key === "ArrowDown" ? progress - 0.05
        : e.key === "PageUp" ? progress + 0.2 : e.key === "PageDown" ? progress - 0.2
        : e.key === "Home" ? 0 : e.key === "End" ? 0.99 : null;
      if (to !== null) { e.preventDefault(); seek(Math.min(0.99, Math.max(0, to))); }
      else if (e.key === " " || e.key === "Enter") { e.preventDefault(); toggle(); }
    },
  };
}

const CONTROLS = "button, a[href], [tabindex]:not([tabindex='-1'])";

/**
 * When the focused control disappears (a deleted row, a button replaced by another), the browser drops focus to the top
 * of the page. Move it to whatever took that place instead.
 */
export function useFocusRecovery() {
  useEffect(() => {
    let last: HTMLElement | null = null;
    let trail: { parent: Element; index: number }[] = [];   // where it was, from the nearest parent outwards
    const note = (el: HTMLElement) => {
      last = el; trail = [];
      for (let n: Element = el; n.parentElement && n !== document.body; n = n.parentElement)
        trail.push({ parent: n.parentElement, index: [...n.parentElement.children].indexOf(n) });
    };
    const pick = (el: Element | undefined) => {
      if (!el) return null;
      return el.matches(CONTROLS) && !el.matches(":disabled") ? (el as HTMLElement) : tabbable(el).find((c) => c.matches(CONTROLS)) ?? null;
    };
    const recover = () => {
      if (!last || last.isConnected) return;
      const lost = trail;
      last = null;
      if (document.activeElement && document.activeElement !== document.body) return;
      for (const { parent, index } of lost) {
        if (!parent.isConnected || parent === document.body) continue;
        const after = [...parent.children].slice(index), before = [...parent.children].slice(0, index).reverse();
        const next = [...after, ...before].map(pick).find(Boolean);
        if (next) { next.focus({ preventScroll: true }); return; }
      }
    };
    const onIn = (e: FocusEvent) => note(e.target as HTMLElement);
    // Leaving a control that stays on the page is deliberate, so there is nothing to recover later.
    const onOut = (e: FocusEvent) => { const el = e.target; queueMicrotask(() => { if (last === el && last?.isConnected) last = null; }); };
    const observer = new MutationObserver(recover);
    observer.observe(document.body, { childList: true, subtree: true });
    document.addEventListener("focusin", onIn);
    document.addEventListener("focusout", onOut);
    return () => { observer.disconnect(); document.removeEventListener("focusin", onIn); document.removeEventListener("focusout", onOut); };
  }, []);
}
