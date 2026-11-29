import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../api/boot";
import { seoRouter } from "../api/seo-router";
import { db } from "../api/queries/connection";

const ROOT = path.resolve(__dirname, "..");

function listFiles(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) listFiles(full, out);
    else out.push(full);
  }
  return out;
}

describe("R3 separation: Standalone Admin, Isolated PWA, and Pure Backend API", () => {
  it("admin/ has zero imports or runtime coupling to src/, PWA, service worker, or Capacitor", () => {
    const adminFiles = listFiles(path.join(ROOT, "admin")).filter((file) =>
      /\.(ts|tsx|js|html)$/.test(file),
    );
    expect(adminFiles.length).toBeGreaterThan(20);

    const forbidden = [
      /from\s+["']@\//,
      /from\s+["'](?:\.\.\/)+src\//,
      /vite-plugin-pwa/,
      /workbox-/,
      /@capacitor\//,
      /registerAppServiceWorker/,
      /PersistQueryClientProvider/,
      /SEOMeta/,
      /smartspend_offline_identity_v1/,
      /BroadcastChannel\(["']smartspend_auth["']\)/,
      /\/photos\/white_mode_logo/,
    ];

    const violations: string[] = [];
    for (const file of adminFiles) {
      const text = fs.readFileSync(file, "utf8");
      for (const pattern of forbidden) {
        if (pattern.test(text)) {
          violations.push(`${path.relative(ROOT, file)} matched ${pattern}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("admin/index.html is marked noindex, nofollow and excludes PWA manifest and iOS splashes", () => {
    const html = fs.readFileSync(path.join(ROOT, "admin/index.html"), "utf8");
    expect(html).toContain('<meta name="robots" content="noindex, nofollow" />');
    expect(html).not.toContain("manifest.webmanifest");
    expect(html).not.toContain("apple-touch-startup-image");
    expect(html).not.toContain("apple-mobile-web-app-capable");
  });

  it("src/ consumer PWA has zero /admin routes, links, or admin components", () => {
    expect(fs.existsSync(path.join(ROOT, "src/pages/Admin.tsx"))).toBe(false);
    expect(fs.existsSync(path.join(ROOT, "src/hooks/useAdmin.ts"))).toBe(false);
    expect(fs.existsSync(path.join(ROOT, "src/components/admin"))).toBe(false);

    const srcFiles = listFiles(path.join(ROOT, "src")).filter((file) =>
      /\.(ts|tsx)$/.test(file),
    );
    const forbidden = [
      /from\s+["'](?:\.\.\/)+admin\//,
      /from\s+["']@admin\//,
      /pages\/Admin/,
      /AdminRoute/,
      /to=["']\/admin["']/,
      /href=["']\/admin["']/,
      /path=["']\/admin["']/,
    ];

    const violations: string[] = [];
    for (const file of srcFiles) {
      const text = fs.readFileSync(file, "utf8");
      for (const pattern of forbidden) {
        if (pattern.test(text)) {
          violations.push(`${path.relative(ROOT, file)} matched ${pattern}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("api/server.ts constructs a pure API app without serving dist/public or hashing PWA index.html", async () => {
    const serverSource = fs.readFileSync(path.join(ROOT, "api/server.ts"), "utf8");
    expect(serverSource).toContain("createApp({ serveWebApp: false })");

    const pureApiApp = createApp({ serveWebApp: false });
    for (const pathname of ["/", "/admin", "/dashboard", "/unknown-route"]) {
      const res = await pureApiApp.request(pathname);
      expect(res.status).toBe(404);
      expect(res.headers.get("content-type")).toContain("application/json");
      expect(await res.json()).toEqual({ error: "Not Found" });
    }
  });

  it("seo.sitemap omits /admin from static routes", async () => {
    const selectSpy = vi.spyOn(db, "select").mockReturnValue({
      from: async () => [],
    } as never);
    try {
      const caller = seoRouter.createCaller({
        user: null,
        ip: "127.0.0.1",
        req: new Request("http://localhost/api/trpc/seo.sitemap"),
      } as never);
      const xml = await caller.sitemap();
      expect(xml).toContain("<loc>https://smartspend.app/</loc>");
      expect(xml).not.toContain("/admin");
    } finally {
      selectSpy.mockRestore();
    }
  });

  it("deploy/targets.json defines all 5 separated deployment targets explicitly", () => {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(ROOT, "deploy/targets.json"), "utf8"),
    );
    expect(Object.keys(manifest.targets).sort()).toEqual([
      "admin",
      "app_store",
      "backend",
      "play_store",
      "pwa",
    ]);
    expect(manifest.targets.app_store.activeProject.framework).toBe("flutter");
    expect(manifest.targets.app_store.retiredProjects[0].path).toBe("ios/");
    expect(manifest.targets.play_store.activeProject.framework).toBe("flutter");
    expect(manifest.targets.play_store.retiredProjects[0].path).toBe("android/");
    expect(manifest.targets.backend.outputDeliverable).toBe("dist/server/server.js");
    expect(manifest.targets.admin.outputDeliverable).toBe("dist/admin/");
    expect(manifest.targets.pwa.deployedByDefault).toBe(false);
    expect(manifest.targets.pwa.outputDeliverable).toBe("dist/public/");
  });

  describe.runIf(process.env.REQUIRE_BUILD === "1")("built deliverables separation", () => {
    it("dist/admin is standalone with noindex and zero PWA manifest or service worker", () => {
      const adminHtmlPath = path.join(ROOT, "dist/admin/index.html");
      expect(fs.existsSync(adminHtmlPath)).toBe(true);
      const html = fs.readFileSync(adminHtmlPath, "utf8");
      expect(html).toContain('<meta name="robots" content="noindex, nofollow" />');
      expect(fs.existsSync(path.join(ROOT, "dist/admin/manifest.webmanifest"))).toBe(false);
      expect(fs.existsSync(path.join(ROOT, "dist/admin/sw.js"))).toBe(false);
    });

    it("dist/public PWA build contains zero Admin-*.js chunks and excludes Admin from sw.js precache", () => {
      const assetsDir = path.join(ROOT, "dist/public/assets");
      expect(fs.existsSync(assetsDir)).toBe(true);
      const adminChunks = fs.readdirSync(assetsDir).filter((name) => /^Admin-.*\.js$/.test(name));
      expect(adminChunks).toEqual([]);

      const swPath = path.join(ROOT, "dist/public/sw.js");
      expect(fs.existsSync(swPath)).toBe(true);
      const swText = fs.readFileSync(swPath, "utf8");
      expect(swText).not.toMatch(/Admin-[A-Za-z0-9_-]+\.js/);
    });

    it("synced Capacitor web assets contain zero Admin-*.js chunks", () => {
      for (const assetsDir of [
        path.join(ROOT, "ios/App/App/public/assets"),
        path.join(ROOT, "android/app/src/main/assets/public/assets"),
      ]) {
        expect(fs.existsSync(assetsDir)).toBe(true);
        const adminChunks = fs.readdirSync(assetsDir).filter((name) => /^Admin-.*\.js$/.test(name));
        expect(adminChunks).toEqual([]);
      }
    });
  });
});
