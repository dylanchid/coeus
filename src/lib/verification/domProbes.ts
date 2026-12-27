import type { Diagnostic } from "./types.ts";
/** Serializable page.evaluate callback; keep all helpers inside the function. */
export function probeDocument(): Diagnostic[] {
  const events: Diagnostic[] = [];
  if (document.documentElement.scrollWidth > window.innerWidth) events.push({ kind: 'layout_overflow', message: `Page width ${document.documentElement.scrollWidth}px exceeds ${window.innerWidth}px`, selector: 'html' });
  for (const element of document.querySelectorAll('button,[role="button"],[role="tab"],input:not([type="hidden"]),select,textarea,header a, [role="toolbar"] a')) {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    if (rect.width <= 0 || rect.height <= 0 || style.visibility === "hidden" || style.display === "none") continue;
    const selector = element.id ? `#${CSS.escape(element.id)}` : `${element.tagName.toLowerCase()}${element.getAttribute('aria-label') ? `[aria-label=${JSON.stringify(element.getAttribute('aria-label'))}]` : `:nth-child(${Array.from(element.parentElement?.children ?? []).indexOf(element) + 1})`}`;
    const minTarget = window.innerWidth <= 768 ? 44 : 24;
    if (rect.width < minTarget || rect.height < minTarget) events.push({ kind: 'a11y_target_size', selector, message: `Target is ${Math.round(rect.width)}×${Math.round(rect.height)}px; minimum ${minTarget}×${minTarget}px` });
    const labelledBy = (element.getAttribute('aria-labelledby') ?? '').split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? '').join(' ').trim();
    const labels = 'labels' in element ? Array.from((element as HTMLInputElement).labels ?? []).map((label) => label.textContent).join(' ').trim() : '';
    const text = element.textContent?.trim();
    const alternative = element.querySelector('img[alt]')?.getAttribute('alt');
    const nativeName = element instanceof HTMLInputElement && ['submit','reset','button'].includes(element.type) ? element.value : '';
    if (!(element.getAttribute('aria-label')?.trim() || labelledBy || labels || text || alternative || nativeName || element.getAttribute('title')?.trim())) events.push({ kind: 'a11y_unnamed_control', selector, message: 'Visible control has no accessible name' });
  }
  return events;
}
