import { describe, expect, it } from "vitest";
import { extractLinkCode, oggDurationSeconds } from "./whatsapp";

function oggPage(granule: number): Uint8Array {
  const page = new Uint8Array(27);
  page.set([0x4f, 0x67, 0x67, 0x53], 0);
  let value = granule;
  for (let b = 0; b < 8; b += 1) {
    page[6 + b] = value % 256;
    value = Math.floor(value / 256);
  }
  return page;
}

describe("a voice note's length", () => {
  it("is the last OGG page's granule position over 48 kHz, rounded up", () => {
    const bytes = new Uint8Array([...oggPage(48_000), ...new Uint8Array(100), ...oggPage(48_000 * 7 + 100)]);
    expect(oggDurationSeconds(bytes)).toBe(8);
  });

  it("is zero for bytes that are not OGG", () => {
    expect(oggDurationSeconds(new Uint8Array(200))).toBe(0);
  });
});

describe("extracting a WhatsApp link code", () => {
  it("reads explicit link commands even when an account is already matched", () => {
    expect(extractLinkCode("اربط حسابي: ABC234", true)).toBe("ABC234");
    expect(extractLinkCode("اربط حسابي ABC234", true)).toBe("ABC234");
    expect(extractLinkCode("ABC234", true)).toBe("ABC234");
    expect(extractLinkCode("link: abc234", true)).toBe("ABC234");
  });

  it("does not mistake ordinary spending messages with English words for link codes when an account is matched", () => {
    expect(extractLinkCode("دفعت 200 في AMAZON", true)).toBeNull();
    expect(extractLinkCode("قهوة 50", true)).toBeNull();
  });

  it("extracts a code anywhere in the text when the sender is unlinked", () => {
    expect(extractLinkCode("الكود هو ABC234", false)).toBe("ABC234");
  });
});
