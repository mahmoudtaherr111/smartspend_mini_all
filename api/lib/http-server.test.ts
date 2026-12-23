import { createServer, type Server } from "node:http";
import net, { type AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { drainOnSignal, exitWhenNotListening, routeUpgrades, upgradePath } from "./http-server";

let server: Server;

function listen(handler: Parameters<typeof createServer>[1] = (_req, res) => void res.end("ok")): Promise<number> {
  server = createServer(handler);
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)));
}

function upgrade(port: number, target: string): Promise<string> {
  return new Promise((resolve) => {
    let answer = "";
    const socket = net.connect(port, "127.0.0.1", () =>
      socket.write(`GET ${target} HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`),
    );
    socket.on("data", (chunk) => (answer += chunk));
    socket.on("error", () => resolve(answer));
    socket.on("close", () => resolve(answer));
  });
}

afterEach(() => {
  server?.closeAllConnections();
  server?.close();
  process.removeAllListeners("SIGTERM");
  process.removeAllListeners("SIGINT");
});

describe("call requests", () => {
  it("reads a path and never throws on a target that is none", () => {
    expect(upgradePath("/api/voice/v2?ticket=1")).toBe("/api/voice/v2");
    expect(upgradePath("//[/../api/voice/v2")).toBeNull();
    expect(upgradePath(undefined)).toBe("/");
  });

  it("refuses a malformed target and every other path, and goes on answering", async () => {
    const port = await listen();
    const voice = vi.fn();
    routeUpgrades(server, voice);
    expect(await upgrade(port, "//[/../api/voice/v2")).toContain("400");
    expect(await upgrade(port, "/somewhere")).toContain("404");
    expect(voice).not.toHaveBeenCalled();
    expect((await fetch(`http://127.0.0.1:${port}/`)).status).toBe(200);
  });

  it("answers 500 when the call handler throws", async () => {
    const port = await listen();
    routeUpgrades(server, () => {
      throw new Error("broken");
    });
    expect(await upgrade(port, "/api/voice/v2")).toContain("500");
  });
});

describe("stopping", () => {
  it("finishes the request in hand before it ends", async () => {
    let finish = () => {};
    const port = await listen((_req, res) => {
      finish = () => res.end("saved");
    });
    const exit = vi.fn();
    drainOnSignal(server, { exit });
    const answer = fetch(`http://127.0.0.1:${port}/`).then((r) => r.text());
    await vi.waitFor(() => expect(finish.toString()).toContain("saved"));
    process.emit("SIGTERM");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(exit).not.toHaveBeenCalled();
    finish();
    expect(await answer).toBe("saved");
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0), { timeout: 7_000 });
  });

  it("lets a running job end first", async () => {
    await listen();
    let jobEnded = () => {};
    const exit = vi.fn();
    drainOnSignal(server, { exit, finishJobs: () => new Promise((resolve) => (jobEnded = resolve)) });
    process.emit("SIGTERM");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(exit).not.toHaveBeenCalled();
    jobEnded();
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));
  });

  it("cuts a live call instead of waiting for it", async () => {
    const port = await listen();
    const exit = vi.fn();
    let onCall = () => {};
    const started = new Promise<void>((resolve) => (onCall = resolve));
    routeUpgrades(server, () => onCall());
    drainOnSignal(server, { exit });
    const call = upgrade(port, "/api/voice/v2");
    await started;
    process.emit("SIGTERM");
    await call;
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0), { timeout: 3_000 });
  });

  it("ends when its port is taken", async () => {
    const port = await listen();
    const second = createServer();
    const exit = vi.fn();
    exitWhenNotListening(second, exit);
    second.listen(port, "127.0.0.1");
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1));
  });

  it("does not wait for ever", async () => {
    const port = await listen(() => {});
    const exit = vi.fn();
    drainOnSignal(server, { exit, drainMs: 100 });
    void fetch(`http://127.0.0.1:${port}/`).catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 100));
    process.emit("SIGTERM");
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));
  });
});
