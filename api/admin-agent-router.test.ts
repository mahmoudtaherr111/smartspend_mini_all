import { describe, expect, it } from "vitest";
import { whatsappRateUsd } from "./admin-agent-router";

describe("what a WhatsApp message costs", () => {
  it("uses Egypt's rate card by category when the console sets none", () => {
    expect(whatsappRateUsd({}, "marketing")).toBe(0.0644);
    expect(whatsappRateUsd({}, "utility")).toBe(0.0036);
    expect(whatsappRateUsd({}, null)).toBe(0.0036);
  });

  it("uses the console's rate when one is set, even zero", () => {
    expect(whatsappRateUsd({ whatsapp_rate_usd_service: "0.004" }, "service")).toBe(0.004);
    expect(whatsappRateUsd({ whatsapp_rate_usd_marketing: "0" }, "marketing")).toBe(0);
  });
});
