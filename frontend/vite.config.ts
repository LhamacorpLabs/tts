import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import type { Plugin } from "vite";

// In dev, /api goes to the backend (the same path nginx uses in the container).
const backend = process.env.DEV_BACKEND ?? "http://localhost:8000";

// Identifies this build. The page compares its own copy with /version.json on the server to notice a newer deploy.
const appVersion = process.env.APP_VERSION || String(Date.now());

const versionFile = (): Plugin => ({
  name: "version-file",
  generateBundle() {
    this.emitFile({ type: "asset", fileName: "version.json", source: JSON.stringify({ version: appVersion }) });
  },
});

export default defineConfig({
  plugins: [react(), versionFile()],
  define: { __APP_VERSION__: JSON.stringify(process.env.NODE_ENV === "production" ? appVersion : "dev") },
  server: {
    proxy: { "/api": backend },
  },
  test: { environment: "jsdom", globals: true, setupFiles: ["src/setupTests.ts"] },
});
