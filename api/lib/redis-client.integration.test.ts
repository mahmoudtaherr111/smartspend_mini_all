type RedisClientModule = typeof import("./redis-client");

const redisUrl = process.env.REDIS_URL;
const runIntegration = process.env.RUN_REDIS_INTEGRATION === "1" && Boolean(redisUrl);
const describeRedisIntegration = runIntegration ? describe : describe.skip;

async function loadRedisClientForIntegration(): Promise<RedisClientModule> {
  vi.resetModules();
  vi.doMock("./env", () => ({
    env: {
      NODE_ENV: "production",
      REDIS_URL: redisUrl,
      AI_ALLOW_MEMORY_CACHE_IN_PRODUCTION: undefined,
    },
  }));
  vi.doUnmock("redis");
  return import("./redis-client");
}

describeRedisIntegration("redis-client real Redis integration", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
    vi.doUnmock("./env");
    vi.doUnmock("redis");
  });

  it("uses Redis for production cache hits, invalidation, and runtime status", async () => {
    const { deleteCacheByPattern, getCacheRuntimeStatus, getRedisClient, withCacheStatus } =
      await loadRedisClientForIntegration();
    const client = await getRedisClient();
    if (!client) {
      throw new Error(
        `Redis integration requires a running Redis server at REDIS_URL=${redisUrl}. Start Redis, then rerun npm run test:redis.`,
      );
    }

    const keyPrefix = `smartspend:test:${Date.now()}:${Math.random().toString(36).slice(2)}`;
    const key = `${keyPrefix}:summary`;
    const compute = vi.fn(async () => ({ total: 123, source: "redis_integration" }));

    try {
      await client!.del(key);

      const miss = await withCacheStatus(key, 30, compute);
      const hit = await withCacheStatus(key, 30, compute);

      expect(miss).toMatchObject({
        key,
        value: { total: 123, source: "redis_integration" },
        hit: false,
        backend: "redis",
      });
      expect(hit).toMatchObject({
        key,
        value: { total: 123, source: "redis_integration" },
        hit: true,
        backend: "redis",
      });
      expect(compute).toHaveBeenCalledTimes(1);
      expect(getCacheRuntimeStatus()).toMatchObject({
        backend: "redis",
        memoryFallbackAllowed: false,
        redisConfigured: true,
        redisConnected: true,
      });

      const deleted = await deleteCacheByPattern(`${keyPrefix}:*`);
      expect(deleted).toBeGreaterThanOrEqual(1);

      const afterInvalidation = await withCacheStatus(key, 30, compute);
      expect(afterInvalidation).toMatchObject({
        hit: false,
        backend: "redis",
      });
      expect(compute).toHaveBeenCalledTimes(2);
    } finally {
      await client!.del(key).catch(() => undefined);
      if ("destroy" in client! && typeof client!.destroy === "function") {
        client!.destroy();
      } else {
        await client!.disconnect().catch(() => undefined);
      }
    }
  });

  it("deletes every match even when SCAN pages hold none of them", async () => {
    const module = await loadRedisClientForIntegration();
    const client = await module.getRedisClient();
    if (!client) throw new Error(`Redis integration requires a running Redis server at REDIS_URL=${redisUrl}.`);
    const run = `smartspend:test:scan:${Date.now()}:${Math.random().toString(36).slice(2)}`;
    // Many other keys and few matches: most SCAN pages of 100 come back with no match, as on a busy server.
    const others = Array.from({ length: 2000 }, (_, i) => `${run}:other:${i}`);
    const matches = Array.from({ length: 3 }, (_, i) => `${run}:match:${i}`);
    try {
      await client.mSet([...others, ...matches].map((key) => [key, "1"] as [string, string]));
      expect(await module.deleteCacheByPattern(`${run}:match:*`)).toBe(3);
      expect(await client.exists(matches)).toBe(0);
      expect(await client.exists(others)).toBe(others.length);
    } finally {
      for (let i = 0; i < others.length; i += 500) await client.del(others.slice(i, i + 500)).catch(() => undefined);
      await client.del(matches).catch(() => undefined);
      if ("destroy" in client && typeof client.destroy === "function") client.destroy();
    }
  });

  it("shares a one-time value between two processes and hands it out once", async () => {
    const closeClient = async (module: RedisClientModule) => {
      const client = await module.getRedisClient();
      if (client && "destroy" in client && typeof client.destroy === "function") client.destroy();
    };
    const key = `smartspend:test:state:${Date.now()}:${Math.random().toString(36).slice(2)}`;
    const writer = await loadRedisClientForIntegration();
    await writer.stateSet(key, 30, "owner");
    // A second module instance stands in for another replica: nothing is shared but Redis.
    const reader = await loadRedisClientForIntegration();
    try {
      expect(await reader.stateTake(key)).toBe("owner");
      expect(await writer.stateTake(key)).toBeNull();
    } finally {
      await closeClient(writer);
      await closeClient(reader);
    }
  });

  it("renews a lock while its holder runs and never frees another's", async () => {
    const key = `smartspend:test:lease:${Date.now()}:${Math.random().toString(36).slice(2)}`;
    const first = await loadRedisClientForIntegration();
    const second = await loadRedisClientForIntegration();
    const client = await first.getRedisClient();
    const other = await second.getRedisClient();
    try {
      const held = await first.stateLease(key, 1);
      expect(held).not.toBeNull();
      await new Promise((resolve) => setTimeout(resolve, 1_600));
      expect(await second.stateLease(key, 1)).toBeNull();
      await held!.release();
      const next = await second.stateLease(key, 30);
      expect(next).not.toBeNull();
      await held!.release();
      expect(await client!.get(key)).not.toBeNull();
      await next!.release();
      expect(await client!.get(key)).toBeNull();
    } finally {
      await client?.del(key).catch(() => undefined);
      client?.destroy();
      other?.destroy();
    }
  });

  it("lets only the first of two processes claim a one-time value", async () => {
    const closeClient = async (module: RedisClientModule) => {
      const client = await module.getRedisClient();
      if (client && "destroy" in client && typeof client.destroy === "function") client.destroy();
    };
    const key = `smartspend:test:claim:${Date.now()}:${Math.random().toString(36).slice(2)}`;
    const first = await loadRedisClientForIntegration();
    const second = await loadRedisClientForIntegration();
    try {
      const claims = await Promise.all([first.stateClaim(key, 30), second.stateClaim(key, 30)]);
      expect(claims.filter(Boolean)).toHaveLength(1);
      expect(await first.stateClaim(key, 30)).toBe(false);
    } finally {
      const client = await first.getRedisClient();
      await client?.del(key).catch(() => undefined);
      await closeClient(first);
      await closeClient(second);
    }
  });
});
