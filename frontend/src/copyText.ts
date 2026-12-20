// Copy text to the clipboard. navigator.clipboard only exists on https (or localhost); on a plain-http intranet address
// fall back to the old select-and-copy trick so the button still works.
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; }
  } catch { /* fall through */ }
  const box = document.createElement("textarea");
  box.value = text; box.setAttribute("readonly", ""); box.style.cssText = "position:fixed;top:0;left:0;opacity:0";
  document.body.appendChild(box); box.select();
  try { return document.execCommand("copy"); } catch { return false; } finally { box.remove(); }
}
