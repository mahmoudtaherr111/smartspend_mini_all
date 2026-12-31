import { crc32, createDeflateRaw } from "node:zlib";

/**
 * Writes a one-sheet Excel file a batch of rows at a time. The rows become text and go straight to zlib, which
 * compresses on its own threads, so a file of many thousand rows neither keeps its rows in memory nor holds the event
 * loop the way building a workbook object does.
 */

type Cell = string | number | null | undefined;

const encoder = new TextEncoder();
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

/** The parts of the package that never change, by the Office Open XML file layout. */
const FIXED_PARTS: Record<string, string> = {
  "[Content_Types].xml": `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
  "_rels/.rels": `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
  "xl/_rels/workbook.xml.rels": `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
  // Style 0 is a plain cell; style 1 is the header: bold white on slate, centred.
  "xl/styles.xml": `${XML}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF1E293B"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
};

const ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
/** XML has no way to write these characters, and Excel refuses a file that holds one. */
// eslint-disable-next-line no-control-regex
const NOT_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const xmlText = (value: string) => value.replace(NOT_XML, "").replace(/[&<>"]/g, (char) => ENTITIES[char]);

/** Excel takes at most this many characters in one cell. */
const CELL_TEXT_MAX = 32_767;

/** "A", "B", … "Z", "AA": the name of a column counted from 0. */
function columnName(index: number): string {
  let name = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
}

function rowXml(cells: Cell[], number: number, columns: string[], style: 0 | 1): string {
  let xml = `<row r="${number}">`;
  for (let i = 0; i < cells.length; i += 1) {
    const cell = cells[i];
    const s = ` r="${columns[i]}${number}"${style ? ' s="1"' : ""}`;
    if (cell === null || cell === undefined || cell === "") xml += `<c${s}/>`;
    else if (typeof cell === "number" && Number.isFinite(cell)) xml += `<c${s}><v>${cell}</v></c>`;
    else xml += `<c${s} t="inlineStr"><is><t xml:space="preserve">${xmlText(String(cell).slice(0, CELL_TEXT_MAX))}</t></is></c>`;
  }
  return `${xml}</row>`;
}

/** One file of the archive being compressed. */
class ZipPart {
  private readonly deflate = createDeflateRaw({ level: 6 });
  private readonly chunks: Buffer[] = [];
  private readonly done: Promise<void>;
  private crc = 0;
  private size = 0;

  constructor(readonly name: string) {
    this.deflate.on("data", (chunk: Buffer) => this.chunks.push(chunk));
    this.done = new Promise((resolve, reject) => {
      this.deflate.on("end", resolve);
      this.deflate.on("error", reject);
    });
    // Whoever writes or finishes hears of a failure; nobody waiting yet is not an unhandled one.
    this.done.catch(() => undefined);
  }

  async write(text: string): Promise<void> {
    const bytes = encoder.encode(text);
    this.crc = crc32(bytes, this.crc);
    this.size += bytes.length;
    await Promise.race([new Promise<void>((resolve) => this.deflate.write(bytes, () => resolve())), this.done]);
  }

  async finish() {
    this.deflate.end();
    await this.done;
    return { name: encoder.encode(this.name), crc: this.crc, size: this.size, data: Buffer.concat(this.chunks) };
  }
}

/** The fields the local and the central header of a zip entry share, from "version needed" to "extra field length". */
function entryFields(part: { name: Uint8Array; crc: number; size: number; data: Buffer }): Buffer {
  const fields = Buffer.alloc(26);
  fields.writeUInt16LE(20, 0);
  fields.writeUInt16LE(0x0800, 2); // names are UTF-8
  fields.writeUInt16LE(8, 4); // deflate
  fields.writeUInt16LE(0, 6);
  fields.writeUInt16LE(0x0021, 8); // 1 January 1980: the file says nothing about when
  fields.writeUInt32LE(part.crc, 10);
  fields.writeUInt32LE(part.data.length, 14);
  fields.writeUInt32LE(part.size, 18);
  fields.writeUInt16LE(part.name.length, 22);
  return fields;
}

export interface XlsxWriterOptions {
  /** Whether Excel opens the sheet right-to-left. Defaults to `true` for Arabic exports. */
  rightToLeft?: boolean;
}

export class XlsxWriter {
  private readonly sheet = new ZipPart("xl/worksheets/sheet1.xml");
  private readonly started: Promise<void>;
  private readonly columns: string[];
  private rowCount = 0;

  /** Writes a single worksheet with [headers] as its first row; defaults to right-to-left. */
  constructor(private readonly sheetName: string, headers: string[], options: XlsxWriterOptions = {}) {
    const rtl = options.rightToLeft ?? true;
    const rtlAttr = rtl ? ' rightToLeft="1"' : "";
    this.columns = headers.map((_, i) => columnName(i));
    const columns = headers.map((header, i) => `<col min="${i + 1}" max="${i + 1}" width="${Math.max(header.length * 3, 16)}" customWidth="1"/>`).join("");
    this.started = this.sheet.write(
      `${XML}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView${rtlAttr} workbookViewId="0"/></sheetViews>${columns ? `<cols>${columns}</cols>` : ""}<sheetData>${headers.length ? rowXml(headers, (this.rowCount += 1), this.columns, 1) : ""}`,
    );
  }

  async addRows(rows: Cell[][]): Promise<void> {
    await this.started;
    if (rows.length) await this.sheet.write(rows.map((row) => rowXml(row, (this.rowCount += 1), this.columns, 0)).join(""));
  }

  async finish(): Promise<Buffer> {
    await this.started;
    await this.sheet.write("</sheetData></worksheet>");
    const parts = [this.sheet];
    const workbook = `${XML}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${xmlText(this.sheetName)}" sheetId="1" r:id="rId1"/></sheets></workbook>`;
    for (const [name, xml] of Object.entries({ ...FIXED_PARTS, "xl/workbook.xml": workbook })) {
      const part = new ZipPart(name);
      await part.write(xml);
      parts.push(part);
    }

    const files: Buffer[] = [];
    const directory: Buffer[] = [];
    let offset = 0;
    for (const part of await Promise.all(parts.map((each) => each.finish()))) {
      const fields = entryFields(part);
      const local = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), fields, part.name, part.data]);
      const rest = Buffer.alloc(14); // comment, disk, attributes
      rest.writeUInt32LE(offset, 10);
      directory.push(Buffer.concat([Buffer.from([0x50, 0x4b, 0x01, 0x02, 20, 0]), fields, rest, part.name]));
      files.push(local);
      offset += local.length;
    }
    const central = Buffer.concat(directory);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(directory.length, 8);
    end.writeUInt16LE(directory.length, 10);
    end.writeUInt32LE(central.length, 12);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...files, central, end]);
  }
}
