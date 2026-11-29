import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The browser preview's ?page=timeline&view=replay (scripts/ui-preview/tauri-core.ts) clicks the hero's 回放 key and
// jumps over the train with Esc. In the task 7 screenshots a slow page showed the key after the Esc watch had given
// up on its own clock, and 回放 came seconds late. Here the page is a stand-in: a key that starts an opening.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"] });
  vi.resetModules();
  window.history.replaceState(null, "", "/?page=timeline&view=replay");
  document.body.innerHTML = '<main class="timeline-page" data-stage="track"></main>';
});

afterEach(() => {
  vi.useRealTimers();
  window.history.replaceState(null, "", "/");
  document.body.innerHTML = "";
});

describe("preview ?view=replay", () => {
  it("presses Esc once the opening it started is under way, however long the page took to show the key", async () => {
    const escapes: string[] = [];
    document.body.addEventListener("keydown", (event) => escapes.push((event as KeyboardEvent).key));
    await import("../../scripts/ui-preview/tauri-core");
    // The page takes 5 s to show the key.
    await vi.advanceTimersByTimeAsync(5000);
    const page = document.querySelector<HTMLElement>(".timeline-page")!;
    const key = document.createElement("button");
    key.className = "tl-key";
    key.addEventListener("click", () => {
      page.dataset.stage = "opening";
    });
    page.append(key);
    await vi.advanceTimersByTimeAsync(500);
    expect(escapes).toEqual(["Escape"]);
  });
});
