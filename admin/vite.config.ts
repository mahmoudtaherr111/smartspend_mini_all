import path from "node:path";
import zlib from "node:zlib";
import react from "@vitejs/plugin-react";
import tailwindcss from "tailwindcss";
import autoprefixer from "autoprefixer";
import { defineConfig, loadEnv } from "vite";
import { compression, defineAlgorithm } from "vite-plugin-compression2";

const __dirname = import.meta.dirname;
const repoRoot = path.resolve(__dirname, "..");

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, repoRoot, "");
  const rawBase = env.VITE_ADMIN_BASE || "/";
  const base = rawBase.endsWith("/") ? rawBase : `${rawBase}/`;
  const apiTarget = env.VITE_API_URL || "http://localhost:3000";

  return {
    root: __dirname,
    base,
    publicDir: false,
    envDir: repoRoot,
    plugins: [
      react(),
      compression({
        algorithms: [
          defineAlgorithm("gzip", { level: 9 }),
          defineAlgorithm("brotliCompress", {
            params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 },
          }),
        ],
        threshold: 1024,
        deleteOriginalAssets: false,
        skipIfLargerOrEqual: true,
        exclude: [/\.(png|jpg|jpeg|gif|webp|ico|woff|woff2|zip|gz|br|zst)$/],
      }),
    ],
    css: {
      postcss: {
        plugins: [
          tailwindcss(path.resolve(__dirname, "tailwind.config.js")),
          autoprefixer(),
        ],
      },
    },
    server: {
      host: true,
      port: 5174,
      proxy: {
        "/api": {
          target: apiTarget,
          changeOrigin: true,
          secure: false,
        },
      },
    },
    resolve: {
      alias: {
        "@admin": path.resolve(__dirname, "src"),
        "@contracts": path.resolve(repoRoot, "contracts"),
        "@db": path.resolve(repoRoot, "db"),
        db: path.resolve(repoRoot, "db"),
      },
    },
    build: {
      outDir: path.resolve(repoRoot, "dist/admin"),
      emptyOutDir: true,
    },
  };
});
