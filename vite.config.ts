import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 1421,
    strictPort: true,
    // the Rust build writes thousands of locked files there: Vite must not watch them
    watch: { ignored: ["**/src-tauri/**", "**/dev-log.txt"] },
  },
  build: { target: "es2021", outDir: "dist" },
});
