import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

export default defineConfig({
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
  },
  watch: {
    ignored: ["**/src-tauri/**"],
  },
  build: {
    rolldownOptions: {
      // The viewer, and the assistant window that src-tauri/src/menu.rs opens beside it.
      input: {
        main: fileURLToPath(new URL("./index.html", import.meta.url)),
        popout: fileURLToPath(new URL("./popout.html", import.meta.url)),
      },
    },
  },
});
