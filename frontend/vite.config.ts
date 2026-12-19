import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

// In dev, /api goes to the backend and /auth to the auth-service (same paths nginx uses in the container).
const backend = process.env.DEV_BACKEND ?? "http://localhost:8000";
const auth = process.env.DEV_AUTH ?? "http://localhost:8080";

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      "/api": backend,
      "/auth": { target: auth, changeOrigin: true, rewrite: (p) => p.replace(/^\/auth/, "/api") },
    },
  },
  test: { environment: "jsdom", globals: true, setupFiles: ["src/setupTests.ts"] },
});
