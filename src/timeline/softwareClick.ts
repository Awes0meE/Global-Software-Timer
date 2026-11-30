// A click on a software item of the 时间轴 page (a band pill or tile, a lane row, a ledger row) is marked by the item
// itself, so the page's click-away listener (TimelinePage.tsx), which hears the click after the items, leaves the
// spotlight to the item: another software moves it, the same one ends it.

const marked = new WeakSet<Event>();

export function markSoftwareClick(event: Event) {
  marked.add(event);
}

export function isSoftwareClick(event: Event): boolean {
  return marked.has(event);
}

/** Controls that keep the spotlight when clicked: zoom and date keys, expand keys, switches, popovers, links. */
export const CONTROL_SELECTOR =
  'button, a[href], input, select, textarea, label, [role="button"], [role="switch"], [role="checkbox"], [role="radio"], [role="tab"], [role="menuitem"], [role="dialog"]';
