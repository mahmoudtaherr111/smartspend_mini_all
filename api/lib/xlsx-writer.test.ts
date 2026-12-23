import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { XlsxWriter } from "./xlsx-writer";

async function read(file: Buffer) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(file as unknown as ExcelJS.Buffer);
  return workbook.worksheets[0];
}

describe("an Excel file written a batch at a time", () => {
  it("opens with its headers, texts and numbers in place", async () => {
    const writer = new XlsxWriter("المصاريف & غيرها", ["التاريخ", "المبلغ", "الوصف"]);
    await writer.addRows([["2026-12-22", 150.75, "غدا <مع> \"الشلة\" & صحابي"], ["2026-12-21", -300, ""]]);
    await writer.addRows([["2026-12-20", 0, "سطر\nتاني 🍔"]]);
    const sheet = await read(await writer.finish());

    expect(sheet.name).toBe("المصاريف & غيرها");
    expect(sheet.views[0]?.rightToLeft).toBe(true);
    expect(sheet.rowCount).toBe(4);
    expect(sheet.getRow(1).values).toEqual([undefined, "التاريخ", "المبلغ", "الوصف"]);
    expect(sheet.getRow(1).getCell(1).font.bold).toBe(true);
    expect(sheet.getRow(2).getCell(2).value).toBe(150.75);
    expect(sheet.getRow(2).getCell(3).value).toBe("غدا <مع> \"الشلة\" & صحابي");
    expect(sheet.getRow(3).getCell(2).value).toBe(-300);
    expect(sheet.getRow(4).getCell(3).value).toBe("سطر\nتاني 🍔");
  });

  it("leaves out characters no Excel file can hold", async () => {
    const writer = new XlsxWriter("s", ["a"]);
    await writer.addRows([["ab\u0000c\u001f\ud800d"]]);
    expect((await read(await writer.finish())).getRow(2).getCell(1).value).toBe("abcd");
  });

  it("is a valid file with no rows", async () => {
    expect((await read(await new XlsxWriter("s", ["a"]).finish())).rowCount).toBe(1);
    expect((await read(await new XlsxWriter("s", []).finish())).rowCount).toBe(0);
  });
});
