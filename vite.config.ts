import { defineConfig } from "vite";
import { resolve } from "node:path";

export default defineConfig({
  base: "./",
  worker: { format: "es" },
  build: {
    target: "es2022",
    outDir: "dist",
    chunkSizeWarningLimit: 2000,
    rollupOptions: {
      // the full app, Puyo Lab (sim.html), and Tetris Lab (tlab.html)
      input: {
        main: resolve(__dirname, "index.html"),
        sim: resolve(__dirname, "sim.html"),
        tlab: resolve(__dirname, "tlab.html"),
      },
    },
  },
});
