import { createHash, createHmac } from "node:crypto";
import { createLogger } from "../../lib/log";
import { StorageDriver, StorageUploadOptions } from "./types";

const log = createLogger("storage:s3");
const S3_REQUEST_TIMEOUT_MS = 30_000;

export interface S3Config {
  bucket: string;
  endpoint?: string;
  region?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  publicUrl?: string;
}

function sha256Hex(payload: Uint8Array | string): string {
  return createHash("sha256").update(payload).digest("hex");
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return createHmac("sha256", key).update(data, "utf8").digest();
}

function encodeRfc3986Segment(segment: string): string {
  return encodeURIComponent(segment).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function encodeS3Key(cleanKey: string): string {
  return cleanKey.split("/").map(encodeRfc3986Segment).join("/");
}

/**
 * S3-compatible storage driver (Cloudflare R2 / AWS S3) signed with AWS Signature Version 4.
 * Fails closed when credentials are missing or when remote operations fail.
 */
export class S3StorageDriver implements StorageDriver {
  private config: S3Config;

  constructor(config?: Partial<S3Config>) {
    this.config = {
      bucket: config?.bucket ?? process.env.R2_BUCKET_NAME ?? process.env.S3_BUCKET ?? "smartspend-assets",
      endpoint: config?.endpoint ?? process.env.R2_ENDPOINT ?? process.env.S3_ENDPOINT,
      region: config?.region ?? process.env.R2_REGION ?? process.env.AWS_REGION ?? "auto",
      accessKeyId: config?.accessKeyId ?? process.env.R2_ACCESS_KEY_ID ?? process.env.AWS_ACCESS_KEY_ID,
      secretAccessKey: config?.secretAccessKey ?? process.env.R2_SECRET_ACCESS_KEY ?? process.env.AWS_SECRET_ACCESS_KEY,
      publicUrl: config?.publicUrl ?? process.env.R2_PUBLIC_URL ?? process.env.STORAGE_PUBLIC_URL ?? "https://assets.smartspend.ai",
    };
  }

  private assertConfigured(): {
    endpoint: string;
    region: string;
    accessKeyId: string;
    secretAccessKey: string;
  } {
    if (!this.config.endpoint || !this.config.accessKeyId || !this.config.secretAccessKey) {
      throw new Error(
        "S3StorageDriver is not configured: endpoint, accessKeyId, and secretAccessKey are required",
      );
    }
    return {
      endpoint: this.config.endpoint.replace(/\/+$/, ""),
      region: this.config.region || "auto",
      accessKeyId: this.config.accessKeyId,
      secretAccessKey: this.config.secretAccessKey,
    };
  }

  private cleanKey(key: string): string {
    const clean = key.replace(/\\/g, "/").replace(/^\/+/, "");
    if (
      !clean ||
      clean.includes("\0") ||
      clean.split("/").some((s) => s === "." || s === ".." || s.includes("..") || /^\.+$/.test(s))
    ) {
      throw new Error("Invalid S3 object key");
    }
    return clean;
  }

  private signedHeaders(
    method: "PUT" | "GET" | "DELETE" | "HEAD",
    url: URL,
    canonicalPath: string,
    payload: Uint8Array | string,
    extraHeaders: Record<string, string> = {},
  ): Record<string, string> {
    const { region, accessKeyId, secretAccessKey } = this.assertConfigured();
    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
    const dateStamp = amzDate.slice(0, 8);
    const payloadHash = sha256Hex(payload);

    const headersLower: Record<string, string> = {
      host: url.host,
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDate,
    };
    for (const [k, v] of Object.entries(extraHeaders)) {
      headersLower[k.toLowerCase()] = v.trim().replace(/\s+/g, " ");
    }

    const sortedKeys = Object.keys(headersLower).sort();
    const canonicalHeaders = sortedKeys.map((k) => `${k}:${headersLower[k]}\n`).join("");
    const signedHeaderList = sortedKeys.join(";");
    const canonicalRequest = [
      method,
      canonicalPath,
      "",
      canonicalHeaders,
      signedHeaderList,
      payloadHash,
    ].join("\n");

    const credentialScope = `${dateStamp}/${region}/s3/aws4_request`;
    const stringToSign = [
      "AWS4-HMAC-SHA256",
      amzDate,
      credentialScope,
      sha256Hex(canonicalRequest),
    ].join("\n");

    const kDate = hmacSha256(`AWS4${secretAccessKey}`, dateStamp);
    const kRegion = hmacSha256(kDate, region);
    const kService = hmacSha256(kRegion, "s3");
    const kSigning = hmacSha256(kService, "aws4_request");
    const signature = createHmac("sha256", kSigning).update(stringToSign, "utf8").digest("hex");

    return {
      ...extraHeaders,
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDate,
      Authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaderList}, Signature=${signature}`,
    };
  }

  private objectTarget(key: string): { url: URL; canonicalPath: string } {
    const { endpoint } = this.assertConfigured();
    const baseUrl = new URL(endpoint);
    const basePath = baseUrl.pathname.replace(/\/+$/, "");
    const encodedBucket = encodeRfc3986Segment(this.config.bucket);
    const encodedKey = encodeS3Key(this.cleanKey(key));
    const canonicalPath = `${basePath}/${encodedBucket}/${encodedKey}`;
    return {
      url: new URL(`${baseUrl.origin}${canonicalPath}`),
      canonicalPath,
    };
  }

  async upload(
    key: string,
    data: Buffer | Uint8Array,
    options?: StorageUploadOptions,
  ): Promise<string> {
    if (options?.maxSizeBytes && data.length > options.maxSizeBytes) {
      throw new Error(
        `Payload size (${data.length} bytes) exceeds allowed maximum (${options.maxSizeBytes} bytes)`,
      );
    }

    const { url, canonicalPath } = this.objectTarget(key);
    const body = new Uint8Array(data);
    const headers = this.signedHeaders("PUT", url, canonicalPath, body, {
      "Content-Type": options?.contentType || "application/octet-stream",
      "Content-Length": String(body.length),
    });

    const response = await fetch(url, {
      method: "PUT",
      headers,
      body,
      redirect: "error",
      signal: AbortSignal.timeout(S3_REQUEST_TIMEOUT_MS),
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => "");
      log.error({ event: "s3.upload.failed", status: response.status, key }, "S3 upload failed");
      throw new Error(`S3 upload failed with status ${response.status}: ${errText.slice(0, 300)}`);
    }

    return this.getUrl(key);
  }

  async download(key: string): Promise<Buffer | null> {
    const { url, canonicalPath } = this.objectTarget(key);
    const headers = this.signedHeaders("GET", url, canonicalPath, "");
    const response = await fetch(url, {
      method: "GET",
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(S3_REQUEST_TIMEOUT_MS),
    });
    if (response.status === 404) return null;
    if (!response.ok) {
      throw new Error(`S3 download failed with status ${response.status}`);
    }
    const arrayBuffer = await response.arrayBuffer();
    return Buffer.from(arrayBuffer);
  }

  async delete(key: string): Promise<void> {
    const { url, canonicalPath } = this.objectTarget(key);
    const headers = this.signedHeaders("DELETE", url, canonicalPath, "");
    const response = await fetch(url, {
      method: "DELETE",
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(S3_REQUEST_TIMEOUT_MS),
    });
    if (!response.ok && response.status !== 404) {
      log.error({ event: "s3.delete.failed", status: response.status, key }, "S3 delete failed");
      throw new Error(`S3 delete failed with status ${response.status}`);
    }
  }

  getUrl(key: string): string {
    const encodedKey = encodeS3Key(this.cleanKey(key));
    return `${this.config.publicUrl?.replace(/\/+$/, "")}/${encodedKey}`;
  }

  async exists(key: string): Promise<boolean> {
    const { url, canonicalPath } = this.objectTarget(key);
    const headers = this.signedHeaders("HEAD", url, canonicalPath, "");
    const response = await fetch(url, {
      method: "HEAD",
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(S3_REQUEST_TIMEOUT_MS),
    });
    if (response.status === 404) return false;
    if (!response.ok) {
      throw new Error(`S3 exists check failed with status ${response.status}`);
    }
    return true;
  }
}
