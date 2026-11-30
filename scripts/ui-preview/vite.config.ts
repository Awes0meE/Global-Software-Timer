// Browser-only UI preview with synthetic data: `npm run preview:ui`, then open http://localhost:1421 (in a worktree use `npm run preview:ui -- --port <n> --strictPort` so it does not fight main for 1421).
// Query options: ?theme=light|dark, ?page=software|background|statistics|achievements|settings, ?format=hm, ?empty, ?dialog=add, ?dialog=restore (with ?page=settings), ?glass=off, ?tick (each poll adds 6 minutes to today's readings, to show the readout ghost),
// ?accent=<id>, ?eink=<id>, ?weekstart=sun, ?startpage=<id>, ?motion=reduce, ?textsize=large, ?motionspeed=fast|slow (stored display preferences only; ?startpage never opens a page, use ?page),
// ?restore=ok|invalid|newer|live|space|fail and ?restorestatus=restored|rolled_back (从备份恢复, mock-exports.ts),
// ?update=found|offline|beta (检查更新; by default the check finds nothing; beta finds V0.5.0-beta.2 only with 接收测试版 on, mock-exports.ts),
// ?channel=beta|stable (接收测试版 as stored; unset it follows the build's version),
// ?poster=daily|achievement&theme=dark|light[&software=<key>][&date=YYYY-MM-DD] (one poster alone, poster-route.tsx),
// ?stress (today's timeline is 5000 rows, for performance checks only; mock-timeline.ts),
// ?page=timeline&view=replay[&t=HH:MM][&playing=1] (回放 opened from the hero's key, then the dial clicked at t and 播放 pressed; tauri-core.ts),
// ?page=timeline&morphT=<0..1>[&morphDir=close] (the train between the main view and 回放 held at that progress; tauri-core.ts).
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const here = (file: string) => fileURLToPath(new URL(file, import.meta.url));

export default defineConfig({
  root: here("../.."),
  plugins: [
    react(),
    {
      // ?poster=daily|achievement&theme=dark|light&software=<key>: one poster alone at 540×720 (poster-route.tsx).
      name: "gst-preview-entry",
      transformIndexHtml: (html) => html.replace("/src/main.tsx", "/scripts/ui-preview/preview-main.tsx"),
    },
  ],
  clearScreen: false,
  // Rust build output holds locked executables that crash the file watcher.
  server: { port: 1421, strictPort: true, watch: { ignored: ["**/src-tauri/target/**"] } },
  resolve: {
    alias: [
      { find: "@tauri-apps/api/core", replacement: here("./tauri-core.ts") },
      { find: "@tauri-apps/api/window", replacement: here("./tauri-window.ts") },
      { find: "@tauri-apps/plugin-autostart", replacement: here("./autostart.ts") },
    ],
  },
});
