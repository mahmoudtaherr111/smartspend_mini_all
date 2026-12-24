import { describe, expect, it } from "vitest";
import { issueLinkCode, linkCodeOfStranger, linkRequestIn, takeLinkCode } from "./link-code";

const owner = { userId: 5, userType: "local" as const };

describe("reading a link code from a WhatsApp message", () => {
  it("reads our own phrase with a code, whatever the code is", async () => {
    expect(await linkRequestIn("اربط حسابي: ABC234")).toBe("ABC234");
    expect(await linkRequestIn("اربط حسابي ABC234")).toBe("ABC234");
    expect(await linkRequestIn("link: abc234")).toBe("ABC234");
  });

  it("reads a code sent alone while the app shows it, and once", async () => {
    const { code } = await issueLinkCode(owner);
    expect(await linkRequestIn(code)).toBe(code);
    expect(await linkRequestIn(` ${code.toLowerCase()} `)).toBe(code);
    expect(await takeLinkCode(code)).toEqual(owner);
    expect(await linkRequestIn(code)).toBeNull();
  });

  it.each(["thanks", "Budget", "Uber55", "COFFEE", "دفعت 200 في AMAZON", "قهوة 50"])("leaves «%s» to the assistant", async (text) => {
    expect(await linkRequestIn(text)).toBeNull();
  });

  it("finds a stranger's code inside a sentence, and one that is wrong so they can be told", async () => {
    expect(await linkCodeOfStranger("الكود هو ABC234")).toBe("ABC234");
    expect(await linkCodeOfStranger("ABC234")).toBe("ABC234");
    expect(await linkCodeOfStranger("thanks")).toBeNull();
    expect(await linkCodeOfStranger("مرحبا")).toBeNull();
  });
});
