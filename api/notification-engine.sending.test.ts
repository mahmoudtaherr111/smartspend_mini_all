import { beforeEach, describe, expect, it, vi } from "vitest";

// What the database was asked to do with the devices after a delivery.
const writes: Array<{ kind: "delete" | "update"; set?: Record<string, unknown> }> = [];
// Nobody in these deliveries has chosen a switch, so they stand at their defaults.
const db = {
  select: vi.fn(() => ({ from: vi.fn(() => ({ where: vi.fn(async () => []) })) })),
  delete: vi.fn(() => ({ where: vi.fn(async () => writes.push({ kind: "delete" })) })),
  update: vi.fn(() => ({
    set: vi.fn((set: Record<string, unknown>) => ({ where: vi.fn(async () => writes.push({ kind: "update", set })) })),
  })),
};
const sendEach = vi.fn();
vi.mock("./queries/connection", () => ({ db }));
vi.mock("./services/firebase", () => ({ messaging: { sendEach }, isFirebaseInitialized: true }));

const { classifyFcmError, classifyWebPushStatus, sendPushBatch } = await import("./notification-engine");

const device = (id: number, userId = id) => ({ id, userId, userType: "local", fcmToken: `token-${id}`, endpoint: null, p256dh: null, auth: null });
const push = { title: "اختبار", body: "نص", actionUrl: "/notifications", type: "service_notice", lang: "ar" };
const refused = (code: string, message = "") => ({ success: false, error: { code, message } });

beforeEach(() => {
  writes.length = 0;
  sendEach.mockReset();
});

describe("reading Firebase's refusals (Firebase: manage tokens, sending at scale)", () => {
  it("removes a device only when its token is dead or not ours", () => {
    expect(classifyFcmError("messaging/registration-token-not-registered")).toBe("remove");
    expect(classifyFcmError("messaging/invalid-argument", "The registration token is not a valid FCM registration token")).toBe("remove");
    expect(classifyFcmError("messaging/mismatched-credential", "SenderId mismatch")).toBe("remove");
  });

  it("never removes a device for a refusal of our own message or credentials", () => {
    expect(classifyFcmError("messaging/invalid-argument", "Invalid value at 'message.android.ttl'")).toBe("message");
    expect(classifyFcmError("messaging/mismatched-credential", "Permission 'cloudmessaging.messages.create' denied")).toBe("config");
    expect(classifyFcmError("messaging/third-party-auth-error")).toBe("config");
  });

  it("keeps the device when Firebase is busy or down", () => {
    expect(classifyFcmError("messaging/message-rate-exceeded")).toBe("retry");
    expect(classifyFcmError("messaging/server-unavailable")).toBe("retry");
    expect(classifyFcmError("messaging/internal-error")).toBe("retry");
    expect(classifyFcmError(undefined)).toBe("retry");
  });

  it("reads a Web Push service the same way", () => {
    expect(classifyWebPushStatus(410)).toBe("remove");
    expect(classifyWebPushStatus(404)).toBe("remove");
    expect(classifyWebPushStatus(413)).toBe("message");
    expect(classifyWebPushStatus(403)).toBe("config");
    expect(classifyWebPushStatus(503)).toBe("retry");
  });
});

describe("a delivery", () => {
  it("reports each device's answer, removes the dead one and records the rest", async () => {
    sendEach.mockResolvedValueOnce({
      responses: [{ success: true }, refused("messaging/registration-token-not-registered"), refused("messaging/server-unavailable")],
    });

    const report = await sendPushBatch([device(1), device(2), device(3)].map((sub) => ({ ...push, sub })));

    expect(report).toMatchObject({ devices: 3, sent: 1, failed: 2, removed: 1 });
    expect(report.errors).toEqual({ "messaging/registration-token-not-registered": 1, "messaging/server-unavailable": 1 });
    expect([...report.reachedUsers]).toEqual(["local:1"]);
    expect(writes.filter((write) => write.kind === "delete")).toHaveLength(1);
    expect(writes).toContainEqual({ kind: "update", set: expect.objectContaining({ lastError: null }) });
    expect(writes).toContainEqual({ kind: "update", set: { lastError: "messaging/server-unavailable" } });
  });

  it("removes nothing when Firebase refuses our message for every device", async () => {
    sendEach.mockResolvedValueOnce({ responses: [1, 2, 3].map(() => refused("messaging/invalid-argument", "Invalid JSON payload")) });

    const report = await sendPushBatch([device(1), device(2), device(3)].map((sub) => ({ ...push, sub })));

    expect(report).toMatchObject({ sent: 0, failed: 3, removed: 0 });
    expect(writes.some((write) => write.kind === "delete")).toBe(false);
  });

  it("keeps every device when the request itself fails", async () => {
    sendEach.mockRejectedValueOnce(Object.assign(new Error("socket hang up"), { code: "app/network-error" }));

    const report = await sendPushBatch([device(1), device(2)].map((sub) => ({ ...push, sub })));

    expect(report).toMatchObject({ sent: 0, failed: 2, removed: 0 });
    expect(writes.some((write) => write.kind === "delete")).toBe(false);
  });

  it("sends at most 500 messages in one request", async () => {
    vi.useFakeTimers();
    sendEach.mockImplementation(async (messages: unknown[]) => ({ responses: messages.map(() => ({ success: true })) }));
    const devices = Array.from({ length: 501 }, (_, index) => device(index + 1));

    const sending = sendPushBatch(devices.map((sub) => ({ ...push, sub })));
    await vi.runAllTimersAsync();
    const report = await sending;
    vi.useRealTimers();

    expect(sendEach).toHaveBeenCalledTimes(2);
    expect(sendEach.mock.calls[0]![0]).toHaveLength(500);
    expect(report.sent).toBe(501);
  });

  it("does nothing for nobody", async () => {
    const report = await sendPushBatch([]);
    expect(report).toMatchObject({ devices: 0, sent: 0 });
    expect(sendEach).not.toHaveBeenCalled();
  });
});
