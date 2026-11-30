// The software under the pointer on the 时间轴 page, shared by the band, the lanes and the ledger without React
// state: a hover change renders nothing. Each part frames that software's elements by their data-key, written
// straight to the DOM (`frameKeys`), and writes the frame again after its own renders.
//
// Where the hover comes from matters: a hover in the track (band, lanes) frames the track only; a hover on a
// ledger row frames that row and the software in the track.

export type HoverSource = "track" | "ledger";

export interface Hover {
  key: string | null;
  source: HoverSource | null;
}

export interface HoverStore {
  get(): Hover;
  /** The pointer is on `key` (null: on no software), from `source`. */
  set(key: string | null, source: HoverSource): void;
  /** Clears the hover only if `key` from `source` is still the hover (another part may have taken it since). */
  release(key: string, source: HoverSource): void;
  subscribe(listener: (hover: Hover, before: Hover) => void): () => void;
}

const NONE: Hover = { key: null, source: null };

export function createHoverStore(): HoverStore {
  let current = NONE;
  const listeners = new Set<(hover: Hover, before: Hover) => void>();
  const store: HoverStore = {
    get: () => current,
    set(key, source) {
      const next = key === null ? NONE : { key, source };
      if (next.key === current.key && next.source === current.source) return;
      const before = current;
      current = next;
      for (const listener of listeners) listener(current, before);
    },
    release(key, source) {
      if (current.key === key && current.source === source) store.set(null, source);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return store;
}

/** CSS.escape where the DOM has it (jsdom does). */
const escape = (value: string) => (typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(value) : value.replace(/["\\]/g, "\\$&"));

/**
 * Puts the `is-hover` frame on the elements under `host` matching `selector` whose data-key is `key`, and takes it
 * off every other one that has it. Only the elements whose frame changes are touched.
 */
export function frameKeys(host: Element | null, selector: string, key: string | null) {
  if (!host) return;
  for (const node of host.querySelectorAll<HTMLElement>(`${selector}.is-hover`)) {
    if (node.dataset.key !== key) node.classList.remove("is-hover");
  }
  if (key === null) return;
  for (const node of host.querySelectorAll<HTMLElement>(`${selector}[data-key="${escape(key)}"]`)) node.classList.add("is-hover");
}
