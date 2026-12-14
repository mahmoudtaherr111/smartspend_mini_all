import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { LocalStorageDriver } from "../api/services/storage/local-driver";
import { S3StorageDriver } from "../api/services/storage/s3-driver";
import { storeUserAvatar } from "../api/services/storage/avatar-service";
import { setStorageDriver } from "../api/services/storage";
import path from "path";
import fs from "fs/promises";

describe("Object Storage Abstraction (P7)", () => {
  const testDir = path.resolve(process.cwd(), "storage", "test_uploads");
  let driver: LocalStorageDriver;

  beforeEach(async () => {
    driver = new LocalStorageDriver(testDir, "/test-uploads");
    setStorageDriver(driver);
    await fs.mkdir(testDir, { recursive: true });
  });

  afterEach(async () => {
    setStorageDriver(null);
    try {
      await fs.rm(testDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  it("uploads, downloads, checks existence, and deletes data locally", async () => {
    const key = "test/sample.txt";
    const content = Buffer.from("Hello SmartSpend Storage!", "utf8");

    const url = await driver.upload(key, content, { contentType: "text/plain" });
    expect(url).toBe("/test-uploads/test/sample.txt");

    const exists = await driver.exists(key);
    expect(exists).toBe(true);

    const downloaded = await driver.download(key);
    expect(downloaded).not.toBeNull();
    expect(downloaded!.toString("utf8")).toBe("Hello SmartSpend Storage!");

    await driver.delete(key);
    const existsAfterDelete = await driver.exists(key);
    expect(existsAfterDelete).toBe(false);

    const notFound = await driver.download(key);
    expect(notFound).toBeNull();
  });

  it("stores avatar ensuring size target ≤ 30 KB (P7 Gate)", async () => {
    // 5 KB avatar dummy payload
    const smallAvatar = Buffer.alloc(5 * 1024, 0x42);
    const result = await storeUserAvatar(101, "oauth", smallAvatar);

    expect(result.key).toMatch(/^avatars\/oauth_101_[a-f0-9]+\.webp$/);
    expect(result.url).toContain("avatars/oauth_101_");
    expect(result.byteSize).toBe(5 * 1024);
    expect(result.byteSize).toBeLessThanOrEqual(30 * 1024);

    // Verify file was written to disk
    const exists = await driver.exists(result.key);
    expect(exists).toBe(true);
  });

  it("rejects avatar payloads exceeding maximum size limits", async () => {
    const hugeAvatar = Buffer.alloc(3 * 1024 * 1024, 0x42);
    await expect(
      storeUserAvatar(102, "local", hugeAvatar),
    ).rejects.toThrow(/exceeds maximum upload limit/);
  });

  it("blocks path traversal keys including nested dot-dot bypasses", async () => {
    const badKeys = [
      "../outside.txt",
      "avatars/../../outside.txt",
      "....//....//etc/passwd",
      "avatars/test\0.png",
      "..",
      "",
    ];
    for (const key of badKeys) {
      await expect(driver.upload(key, Buffer.from("x"))).rejects.toThrow();
      await expect(driver.download(key)).rejects.toThrow();
      await expect(driver.delete(key)).rejects.toThrow();
    }
  });
});

describe("S3StorageDriver SigV4 & Fail-Closed Guarantees", () => {
  it("signs AWS's published SigV4 example exactly (GET Object, docs.aws.amazon.com sig-v4-header-based-auth)", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2013-05-24T00:00:00Z"));
    try {
      const driver = new S3StorageDriver({
        endpoint: "https://examplebucket.s3.amazonaws.com",
        region: "us-east-1",
        accessKeyId: "AKIAIOSFODNN7EXAMPLE",
        secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      });
      const signer = driver as unknown as {
        signedHeaders: (method: string, url: URL, path: string, payload: string, extra: Record<string, string>) => Record<string, string>;
      };
      const headers = signer.signedHeaders(
        "GET",
        new URL("https://examplebucket.s3.amazonaws.com/test.txt"),
        "/test.txt",
        "",
        { Range: "bytes=0-9" },
      );
      expect(headers.Authorization).toBe(
        "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, " +
          "SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, " +
          "Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("throws instead of returning a fake URL when credentials are missing", async () => {
    const driver = new S3StorageDriver({
      bucket: "test-bucket",
      endpoint: "",
      accessKeyId: "",
      secretAccessKey: "",
    });
    await expect(driver.upload("avatars/a.webp", Buffer.from("img"))).rejects.toThrow(
      /not configured/i,
    );
  });

  it("signs PUT requests with AWS4-HMAC-SHA256 and fails closed on non-OK status", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("", { status: 200 }))
      .mockResolvedValueOnce(new Response("AccessDenied", { status: 403 }));

    const driver = new S3StorageDriver({
      bucket: "smartspend-assets",
      endpoint: "https://acct.r2.cloudflarestorage.com",
      region: "auto",
      accessKeyId: "AKIAIOSFODNN7EXAMPLE",
      secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      publicUrl: "https://assets.smartspend.ai",
    });

    const url = await driver.upload("avatars/u1.webp", Buffer.from("hello"), {
      contentType: "image/webp",
    });
    expect(url).toBe("https://assets.smartspend.ai/avatars/u1.webp");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [, init] = fetchSpy.mock.calls[0];
    const headers = init?.headers as Record<string, string>;
    expect(headers.Authorization).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE\/\d{8}\/auto\/s3\/aws4_request, SignedHeaders=[^,]+, Signature=[0-9a-f]{64}$/,
    );
    expect(headers["x-amz-date"]).toMatch(/^\d{8}T\d{6}Z$/);
    expect(headers["x-amz-content-sha256"]).toMatch(/^[0-9a-f]{64}$/);

    await expect(
      driver.upload("avatars/u2.webp", Buffer.from("fail")),
    ).rejects.toThrow(/403/);
  });

  it("RFC 3986 encodes %, ?, #, spaces, and parentheses without URIError or key truncation", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("", { status: 200 }))
      .mockResolvedValueOnce(new Response("", { status: 200 }));

    const driver = new S3StorageDriver({
      bucket: "smartspend-assets",
      endpoint: "https://acct.r2.cloudflarestorage.com",
      region: "auto",
      accessKeyId: "AKIAIOSFODNN7EXAMPLE",
      secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      publicUrl: "https://assets.smartspend.ai",
    });

    const percentUrl = await driver.upload("receipts/100%off.png", Buffer.from("img"));
    expect(percentUrl).toBe("https://assets.smartspend.ai/receipts/100%25off.png");
    const firstCallUrl = fetchSpy.mock.calls[0][0] as URL;
    expect(firstCallUrl.pathname).toBe("/smartspend-assets/receipts/100%25off.png");
    expect(firstCallUrl.search).toBe("");

    const specialUrl = await driver.upload("receipts/invoice(1)?v=2#frag!.png", Buffer.from("img"));
    expect(specialUrl).toBe(
      "https://assets.smartspend.ai/receipts/invoice%281%29%3Fv%3D2%23frag%21.png",
    );
    const secondCallUrl = fetchSpy.mock.calls[1][0] as URL;
    expect(secondCallUrl.pathname).toBe(
      "/smartspend-assets/receipts/invoice%281%29%3Fv%3D2%23frag%21.png",
    );
    expect(secondCallUrl.search).toBe("");
    expect(secondCallUrl.hash).toBe("");
  });

  it("honors explicit empty credential overrides even when process.env R2 vars are set", async () => {
    const prevEndpoint = process.env.R2_ENDPOINT;
    const prevKey = process.env.R2_ACCESS_KEY_ID;
    const prevSecret = process.env.R2_SECRET_ACCESS_KEY;
    process.env.R2_ENDPOINT = "https://env.r2.cloudflarestorage.com";
    process.env.R2_ACCESS_KEY_ID = "ENVKEY";
    process.env.R2_SECRET_ACCESS_KEY = "ENVSECRET";
    try {
      const driver = new S3StorageDriver({
        bucket: "test-bucket",
        endpoint: "",
        accessKeyId: "",
        secretAccessKey: "",
      });
      await expect(driver.upload("avatars/a.webp", Buffer.from("img"))).rejects.toThrow(
        /not configured/i,
      );
    } finally {
      if (prevEndpoint === undefined) delete process.env.R2_ENDPOINT;
      else process.env.R2_ENDPOINT = prevEndpoint;
      if (prevKey === undefined) delete process.env.R2_ACCESS_KEY_ID;
      else process.env.R2_ACCESS_KEY_ID = prevKey;
      if (prevSecret === undefined) delete process.env.R2_SECRET_ACCESS_KEY;
      else process.env.R2_SECRET_ACCESS_KEY = prevSecret;
    }
  });
});
