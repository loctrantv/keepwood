import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig(({ command, mode }) => {
  const env = { ...loadEnv(mode, process.cwd(), "VITE_"), ...process.env };
  if (command === "build" && mode === "production" && !env.VITE_API_URL) {
    throw new Error("VITE_API_URL is not set. Set it to the API's HTTPS URL (Cloudflare: Settings → Build → Variables).");
  }
  return {
    plugins: [react()],
    server: { port: 5173, host: true },
    build: { target: "es2022", chunkSizeWarningLimit: 2500 },
  };
});
