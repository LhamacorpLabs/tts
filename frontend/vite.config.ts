import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

// In dev, /api goes to the backend (the same path nginx uses in the container).
const backend = process.env.DEV_BACKEND ?? "http://localhost:8000";

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: { "/api": backend },
  },
  test: { environment: "jsdom", globals: true, setupFiles: ["src/setupTests.ts"] },
});
