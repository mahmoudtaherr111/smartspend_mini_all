import { describe, expect, it } from "vitest";
import adminViteConfig from "../../admin/vite.config";

describe("admin/API development server configuration", () => {
  it("binds IPv4 loopback so the Android emulator (10.0.2.2) and 127.0.0.1 connect on Windows", () => {
    const config = typeof adminViteConfig === "function"
      ? adminViteConfig({ command: "serve", mode: "development" })
      : adminViteConfig;
    expect(config.server?.host).toBe("127.0.0.1");
    expect(config.server?.port).toBe(3000);
  });
});
