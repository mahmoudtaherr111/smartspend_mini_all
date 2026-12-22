import { describe, expect, it } from "vitest";
import { faultFromReason } from "./voice-faults";

describe("the kind of a call's failure", () => {
  it.each([
    ["provider_quota", "quota_other"],
    ["provider_key", "key"],
    ["voice_engine_no_key", "no_key"],
    ["setup_timeout", "timeout"],
    ["timeout", "timeout"],
    ["transport_error", "network"],
    ["connection_closed", "network"],
    ["closed_before_setup_1006", "network"],
    ["http_503", "provider_down"],
    ["closed_before_setup_1011", "provider_down"],
    ["http_400", "rejected"],
    ["closed_before_setup_1008", "rejected"],
    ["provider_error", "rejected"],
    ["unknown", "other"],
  ])("%s is %s", (reason, code) => expect(faultFromReason(reason)).toBe(code));
});
