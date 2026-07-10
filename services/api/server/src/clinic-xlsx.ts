// Minimal, dependency-free .xlsx (OOXML) writer for the clinic data export. Built in-process so a
// "beautiful, pre-organized" spreadsheet download NEVER depends on another service being up (unlike a
// Python/xlsxwriter round-trip through analytics). PHI — the SAME org-scoped data as the CSV; the
// endpoint audits it. Piece 1: a formatted Summary sheet (KPIs + organized breakdown tables) plus a
// Data sheet (the full CSV matrix, frozen header + autofilter). Native CHARTS are added in Piece 2 once
// Excel-validity of this base workbook is confirmed. All numbers here are counts of real screenings.
import type { ClinicExportRow } from "@dp/db";
import { buildExportMatrix } from "./clinic-export.js";

// ---------------------------------------------------------------------------------------------------
// Tiny ZIP writer (STORE / no compression — an .xlsx is just a ZIP of XML parts). Store method keeps
// this dependency-free and avoids any deflate edge cases; the files are small text.
// ---------------------------------------------------------------------------------------------------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    const byte = buf[i] as number;
    c = (CRC_TABLE[(c ^ byte) & 0xff] as number) ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}
interface ZipEntry { name: string; data: Buffer; }
function zipStore(entries: ZipEntry[]): Buffer {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  const DOS_DATE = 0x21; // 1980-01-01, a fixed valid timestamp (keeps output deterministic)
  for (const e of entries) {
    const name = Buffer.from(e.name, "utf8");
    const crc = crc32(e.data);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); // local file header signature
    h.writeUInt16LE(20, 4); // version needed
    h.writeUInt16LE(0, 6); // flags
    h.writeUInt16LE(0, 8); // method 0 = store
    h.writeUInt16LE(0, 10); // mod time
    h.writeUInt16LE(DOS_DATE, 12); // mod date
    h.writeUInt32LE(crc, 14);
    h.writeUInt32LE(e.data.length, 18); // compressed size
    h.writeUInt32LE(e.data.length, 22); // uncompressed size
    h.writeUInt16LE(name.length, 26);
    h.writeUInt16LE(0, 28); // extra len
    local.push(h, name, e.data);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0); // central dir signature
    cd.writeUInt16LE(20, 4); // version made by
    cd.writeUInt16LE(20, 6); // version needed
    cd.writeUInt16LE(0, 8);
    cd.writeUInt16LE(0, 10);
    cd.writeUInt16LE(0, 12);
    cd.writeUInt16LE(DOS_DATE, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(e.data.length, 20);
    cd.writeUInt32LE(e.data.length, 24);
    cd.writeUInt16LE(name.length, 28);
    cd.writeUInt16LE(0, 30); // extra
    cd.writeUInt16LE(0, 32); // comment
    cd.writeUInt16LE(0, 34); // disk
    cd.writeUInt16LE(0, 36); // internal attrs
    cd.writeUInt32LE(0, 38); // external attrs
    cd.writeUInt32LE(offset, 42); // local header offset
    central.push(cd, name);
    offset += h.length + name.length + e.data.length;
  }
  const centralBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // end of central dir signature
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20); // comment len
  return Buffer.concat([...local, centralBuf, eocd]);
}

// ---------------------------------------------------------------------------------------------------
// OOXML helpers
// ---------------------------------------------------------------------------------------------------
// XML 1.0 permits only specific characters; real patient free-text (typed / voice-transcribed) can carry
// forbidden ones (C0 control chars, lone UTF-16 surrogates, noncharacters) that make Excel repair the
// sheet (the 'String properties' error). Keep ONLY valid XML code points (iterated BY CODE POINT so valid
// surrogate PAIRS survive), cap at Excel's 32767-char cell limit, then escape the markup-significant chars.
const XLSX_CELL_MAX = 32767;
function xmlSafe(str: string): string {
  let out = "";
  for (const ch of str) {
    const cp = ch.codePointAt(0) as number;
    const ok = cp === 0x9 || cp === 0xA || cp === 0xD || (cp >= 0x20 && cp <= 0xD7FF) || (cp >= 0xE000 && cp <= 0xFFFD) || cp >= 0x10000;
    if (!ok) continue; // drop control chars, lone surrogates, noncharacters
    if (out.length + ch.length > XLSX_CELL_MAX) break;
    out += ch;
  }
  return out;
}
const xe = (s: string): string =>
  xmlSafe(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
function colLetter(n: number): string {
  let s = "";
  let x = n + 1;
  while (x > 0) { const m = (x - 1) % 26; s = String.fromCharCode(65 + m) + s; x = Math.floor((x - 1) / 26); }
  return s;
}
type Cell = { v: string; t: "s" } | { v: number; t: "n" } | { v: ""; t: "e" };
const s = (v: string): Cell => ({ v, t: "s" });
const n = (v: number): Cell => ({ v, t: "n" });
const EMPTY: Cell = { v: "", t: "e" };
// Style indexes into styles.xml cellXfs (see STYLES below): 0 default, 1 bold, 2 header (white on blue),
// 3 title, 4 subtitle/muted, 5 KPI number (big bold).
const S = { default: 0, bold: 1, header: 2, title: 3, muted: 4, kpi: 5 } as const;

function cellXml(ref: string, c: Cell, style: number): string {
  const st = style ? ` s="${style}"` : "";
  if (c.t === "n") return `<c r="${ref}"${st}><v>${c.v}</v></c>`;
  if (c.t === "e") return `<c r="${ref}"${st}/>`;
  return `<c r="${ref}"${st} t="inlineStr"><is><t xml:space="preserve">${xe(c.v)}</t></is></c>`;
}
// A row is a list of [cell, styleIndex] pairs (style 0 = default).
type Row = Array<[Cell, number]>;
function sheetXml(rows: Row[], opts: { freezeHeader?: boolean; autofilter?: boolean; cols?: string } = {}): string {
  const body = rows
    .map((cells, ri) => {
      const r = ri + 1;
      const cs = cells.map(([c, st], ci) => (c.t === "e" ? "" : cellXml(`${colLetter(ci)}${r}`, c, st))).join("");
      return `<row r="${r}">${cs}</row>`;
    })
    .join("");
  const maxCols = rows.reduce((m, r) => Math.max(m, r.length), 1);
  const lastRef = `${colLetter(maxCols - 1)}${rows.length || 1}`;
  const views = opts.freezeHeader
    ? `<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft"/></sheetView></sheetViews>`
    : `<sheetViews><sheetView workbookViewId="0"/></sheetViews>`;
  const filter = opts.autofilter ? `<autoFilter ref="A1:${lastRef}"/>` : "";
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${views}${opts.cols || ""}<sheetData>${body}</sheetData>${filter}</worksheet>`;
}

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="6">
<font><sz val="11"/><name val="Calibri"/></font>
<font><b/><sz val="11"/><name val="Calibri"/></font>
<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
<font><b/><sz val="18"/><color rgb="FF1F3A5F"/><name val="Calibri"/></font>
<font><sz val="10"/><color rgb="FF6B7280"/><name val="Calibri"/></font>
<font><b/><sz val="22"/><color rgb="FF1F3A5F"/><name val="Calibri"/></font>
</fonts>
<fills count="3">
<fill><patternFill patternType="none"/></fill>
<fill><patternFill patternType="gray125"/></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FF1F3A5F"/><bgColor indexed="64"/></patternFill></fill>
</fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="6">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="0" fontId="2" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
<xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="0" fontId="4" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="0" fontId="5" fillId="0" borderId="0" xfId="0" applyFont="1"/>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

// ---------------------------------------------------------------------------------------------------
// Aggregates for the Summary sheet (all counts of real screenings; no imputation).
// ---------------------------------------------------------------------------------------------------
const asObj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const ZONE_LABEL: Record<string, string> = { rule_out: "Cleared (rule-out)", monitor: "Monitor", rule_in: "Refer to clinician (rule-in)" };
const RECO_LABEL: Record<string, string> = {
  retest: "Re-test", reassure_monitor: "Reassure & monitor", reassure_mood: "Reassure (mood-related)",
  primary_care: "Primary-care first-line", clinical_review: "Clinical review",
};

interface Aggregates {
  total: number;
  completed: number;
  zones: Array<[string, number]>;
  recos: Array<[string, number]>;
  clearedPct: number;
  testPositivePct: number;
  worriedWell: number;
  reducedInsight: number;
  trend: Array<{ date: string; pct: number }>;
}
function aggregate(rows: ClinicExportRow[]): Aggregates {
  const completedRows = rows.filter((r) => (r as { status?: string }).status === "completed");
  const zoneCounts: Record<string, number> = {};
  const recoCounts: Record<string, number> = {};
  let testPos = 0, worried = 0, reduced = 0;
  const trend: Array<{ date: string; pct: number }> = [];
  for (const r of completedRows) {
    const res = asObj((r as { result?: unknown }).result);
    const zone = String(res.zone ?? "");
    if (zone) zoneCounts[zone] = (zoneCounts[zone] || 0) + 1;
    const reco = String(res.recommendation ?? "");
    if (reco) recoCounts[reco] = (recoCounts[reco] || 0) + 1;
    if (res.testPositive === true) testPos++;
    if (asObj(res.worriedWell).isPattern === true) worried++;
    if (asObj(res.insightDiscrepancy).reducedInsight === true) reduced++;
    const pct = typeof res.postTestProb === "number" ? Math.round((res.postTestProb as number) * 100) : null;
    const date = String((r as { completedAt?: unknown }).completedAt ?? "").slice(0, 10);
    if (pct != null && date) trend.push({ date, pct });
  }
  // Order zones/recos by a fixed clinical order, then any extras.
  const zoneOrder = ["rule_out", "monitor", "rule_in"];
  const recoOrder = ["reassure_monitor", "reassure_mood", "retest", "primary_care", "clinical_review"];
  const ordered = (counts: Record<string, number>, order: string[]): Array<[string, number]> => {
    const keys = [...new Set([...order.filter((k) => k in counts), ...Object.keys(counts)])];
    return keys.map((k) => [k, counts[k]] as [string, number]);
  };
  const completed = completedRows.length;
  trend.sort((a, b) => a.date.localeCompare(b.date));
  return {
    total: rows.length,
    completed,
    zones: ordered(zoneCounts, zoneOrder),
    recos: ordered(recoCounts, recoOrder),
    clearedPct: completed ? Math.round(((zoneCounts.rule_out || 0) / completed) * 100) : 0,
    testPositivePct: completed ? Math.round((testPos / completed) * 100) : 0,
    worriedWell: worried,
    reducedInsight: reduced,
    trend,
  };
}

// ---------------------------------------------------------------------------------------------------
// Sheet builders
// ---------------------------------------------------------------------------------------------------
function summaryRows(a: Aggregates, generatedAt: string): Row[] {
  const rows: Row[] = [];
  const line = (cells: Array<[Cell, number]>): void => { rows.push(cells); };
  const kv = (label: string, value: Cell, valStyle: number = S.default): void => line([[s(label), S.bold], [value, valStyle]]);

  line([[s("Brain-Health Screening: Cohort Summary"), S.title]]);
  line([[s(`Generated ${generatedAt}`), S.muted]]);
  line([[EMPTY, 0]]);

  line([[s("Headline numbers"), S.bold]]);
  kv("Total screenings", n(a.total));
  kv("Completed", n(a.completed));
  kv("Safely cleared", s(`${a.clearedPct}%`), S.kpi);
  kv("Objective test positive", s(`${a.testPositivePct}%`));
  kv("Worried-well pattern", n(a.worriedWell));
  kv("Informant-exceeds-patient (reduced insight)", n(a.reducedInsight));
  line([[EMPTY, 0]]);

  line([[s("Risk breakdown"), S.bold]]);
  line([[s("Outcome"), S.header], [s("Screenings"), S.header]]);
  for (const [z, c] of a.zones) line([[s(ZONE_LABEL[z] || z), 0], [n(c), 0]]);
  line([[EMPTY, 0]]);

  line([[s("Recommendations"), S.bold]]);
  line([[s("Recommendation"), S.header], [s("Screenings"), S.header]]);
  for (const [k, c] of a.recos) line([[s(RECO_LABEL[k] || k), 0], [n(c), 0]]);
  line([[EMPTY, 0]]);

  line([[s("Risk trend (post-test % by completion date)"), S.bold]]);
  line([[s("Date"), S.header], [s("Post-test %"), S.header]]);
  for (const p of a.trend) line([[s(p.date), 0], [n(p.pct), 0]]);

  return rows;
}

function dataRows(rows: ClinicExportRow[]): Row[] {
  const { header, rows: body } = buildExportMatrix(rows);
  const out: Row[] = [header.map((h) => [s(h), S.header] as [Cell, number])];
  for (const r of body) out.push(r.map((v) => [s(v), S.default] as [Cell, number]));
  return out;
}

/**
 * Build the whole workbook as .xlsx bytes. Two sheets: an at-a-glance Summary (KPIs + breakdown tables)
 * and the full Data matrix (identical columns to the CSV). Deterministic given (rows, generatedAt).
 */
export function buildScreeningsXlsx(rows: ClinicExportRow[], generatedAt: string): Buffer {
  const agg = aggregate(rows);
  const sheet1 = sheetXml(summaryRows(agg, generatedAt), { cols: `<cols><col min="1" max="1" width="46" customWidth="1"/><col min="2" max="2" width="18" customWidth="1"/></cols>` });
  const sheet2 = sheetXml(dataRows(rows), { freezeHeader: true, autofilter: true });

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`;
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;
  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets><sheet name="Summary" sheetId="1" r:id="rId1"/><sheet name="Data" sheetId="2" r:id="rId2"/></sheets>
</workbook>`;
  const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  const enc = (str: string): Buffer => Buffer.from(str, "utf8");
  return zipStore([
    { name: "[Content_Types].xml", data: enc(contentTypes) },
    { name: "_rels/.rels", data: enc(rels) },
    { name: "xl/workbook.xml", data: enc(workbook) },
    { name: "xl/_rels/workbook.xml.rels", data: enc(workbookRels) },
    { name: "xl/styles.xml", data: enc(STYLES) },
    { name: "xl/worksheets/sheet1.xml", data: enc(sheet1) },
    { name: "xl/worksheets/sheet2.xml", data: enc(sheet2) },
  ]);
}
