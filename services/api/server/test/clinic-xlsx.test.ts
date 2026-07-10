import { describe, expect, it } from "vitest";
import type { ClinicExportRow } from "@dp/db";
import { buildScreeningsXlsx } from "../src/clinic-xlsx.js";

// A minimal STORE-only unzip + CRC check — validates the archive we hand Excel is self-consistent
// (present parts + matching CRCs is what stands between us and Excel's "we found a problem" repair prompt),
// without pulling in a zip dependency.
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = (CRC_TABLE[(c ^ (buf[i] as number)) & 0xff] as number) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function unzipStore(buf: Buffer): Map<string, { data: Buffer; crcOk: boolean }> {
  const files = new Map<string, { data: Buffer; crcOk: boolean }>();
  let i = 0;
  while (i + 4 <= buf.length && buf.readUInt32LE(i) === 0x04034b50) {
    const crc = buf.readUInt32LE(i + 14);
    const size = buf.readUInt32LE(i + 22);
    const nameLen = buf.readUInt16LE(i + 26);
    const extraLen = buf.readUInt16LE(i + 28);
    const name = buf.toString("utf8", i + 30, i + 30 + nameLen);
    const start = i + 30 + nameLen + extraLen;
    const data = buf.subarray(start, start + size);
    files.set(name, { data, crcOk: crc32(data) === crc });
    i = start + size;
  }
  return files;
}

const PARTS = [
  "[Content_Types].xml", "_rels/.rels", "xl/workbook.xml", "xl/_rels/workbook.xml.rels",
  "xl/styles.xml", "xl/worksheets/sheet1.xml", "xl/worksheets/sheet2.xml",
];

function row(over: Partial<ClinicExportRow> & { result?: unknown; answers?: unknown } = {}): ClinicExportRow {
  return {
    id: "s1", patientId: "p1", mrn: "M1", patientLabel: "Test", patientDob: "1945-01-01",
    createdAt: "2026-01-01T00:00:00Z", completedAt: "2026-01-02T00:00:00Z", status: "completed",
    disposition: null, consentWithdrawnAt: null, answers: { memoryConcern: "none" },
    result: { zone: "rule_out", recommendation: "reassure_monitor", postTestProb: 0.05, testPositive: false, worriedWell: { isPattern: false }, insightDiscrepancy: { reducedInsight: false } },
    consent: {},
    ...over,
  } as unknown as ClinicExportRow;
}

describe("clinic .xlsx export", () => {
  it("produces a structurally valid workbook (zip magic, all parts, CRCs, well-formed XML)", () => {
    const buf = buildScreeningsXlsx([row()], "2026-07-10 12:00");
    expect(Array.from(buf.subarray(0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04]); // "PK\x03\x04"
    const files = unzipStore(buf);
    for (const part of PARTS) {
      const f = files.get(part);
      expect(f, `missing part ${part}`).toBeTruthy();
      expect(f!.crcOk, `bad CRC for ${part}`).toBe(true);
      expect(f!.data.toString("utf8").startsWith("<?xml")).toBe(true);
    }
  });

  it("computes cohort KPIs into the Summary sheet", () => {
    const rows = [
      row({ result: { zone: "rule_out", recommendation: "reassure_monitor", postTestProb: 0.04, testPositive: false, worriedWell: { isPattern: false }, insightDiscrepancy: { reducedInsight: false } } }),
      row({ result: { zone: "rule_out", recommendation: "reassure_monitor", postTestProb: 0.06, testPositive: false, worriedWell: { isPattern: true }, insightDiscrepancy: { reducedInsight: false } } }),
      row({ result: { zone: "rule_in", recommendation: "clinical_review", postTestProb: 0.7, testPositive: true, worriedWell: { isPattern: false }, insightDiscrepancy: { reducedInsight: true } } }),
    ];
    const summary = unzipStore(buildScreeningsXlsx(rows, "t")).get("xl/worksheets/sheet1.xml")!.data.toString("utf8");
    expect(summary).toContain("Cohort Summary");
    expect(summary).toContain("Total screenings");
    expect(summary).toContain("67%"); // 2 of 3 completed screenings cleared (rule_out)
    expect(summary).toContain("Refer to clinician (rule-in)");
  });

  it("strips XML-illegal control characters from patient free-text (prevents Excel repair)", () => {
    // Real typed/transcribed answers can carry control chars; XML 1.0 forbids them even escaped, which
    // makes Excel repair the sheet. They must be removed from the output.
    const dirty = "dog" + String.fromCharCode(1) + "cat" + String.fromCharCode(31) + "bird";
    const sheet2 = unzipStore(buildScreeningsXlsx([row({ answers: { fluencyAnswer: dirty } })], "t")).get("xl/worksheets/sheet2.xml")!.data;
    const illegal = Array.from(sheet2).filter((b) => b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d);
    expect(illegal).toEqual([]); // no forbidden control bytes reach the file
    expect(sheet2.toString("utf8")).toContain("dogcatbird"); // the real text survives, only controls dropped
  });

  it("includes the full data matrix on the Data sheet (same columns as the CSV) with an autofilter", () => {
    const data = unzipStore(buildScreeningsXlsx([row()], "t")).get("xl/worksheets/sheet2.xml")!.data.toString("utf8");
    expect(data).toContain("patient_id");
    expect(data).toContain("answer_memoryConcern");
    expect(data).toContain("<autoFilter");
  });

  it("embeds native charts on the Summary sheet, wired to the data ranges", () => {
    const rows = [
      row({ result: { zone: "rule_out", recommendation: "reassure_monitor", postTestProb: 0.04, testPositive: false, worriedWell: { isPattern: false }, insightDiscrepancy: { reducedInsight: false } } }),
      row({ result: { zone: "rule_in", recommendation: "clinical_review", postTestProb: 0.72, testPositive: true, worriedWell: { isPattern: false }, insightDiscrepancy: { reducedInsight: true } } }),
    ];
    const files = unzipStore(buildScreeningsXlsx(rows, "t"));
    for (const part of ["xl/drawings/drawing1.xml", "xl/drawings/_rels/drawing1.xml.rels", "xl/charts/chart1.xml", "xl/charts/chart2.xml", "xl/charts/chart3.xml", "xl/worksheets/_rels/sheet1.xml.rels"]) {
      expect(files.get(part), `missing ${part}`).toBeTruthy();
      expect(files.get(part)!.crcOk, `bad CRC ${part}`).toBe(true);
    }
    const ct = files.get("[Content_Types].xml")!.data.toString("utf8");
    expect(ct).toContain("drawingml.chart+xml");
    expect(ct).toContain("/xl/drawings/drawing1.xml");
    expect(files.get("xl/worksheets/sheet1.xml")!.data.toString("utf8")).toContain("<drawing r:id=");
    const c1 = files.get("xl/charts/chart1.xml")!.data.toString("utf8");
    expect(c1).toContain("Summary!$A$"); // categories reference the Summary sheet
    expect(c1).toContain("barChart");
    expect(files.get("xl/charts/chart3.xml")!.data.toString("utf8")).toContain("lineChart"); // trend
  });

  it("omits chart parts entirely when there are no completed screenings (no invalid empty charts)", () => {
    const files = unzipStore(buildScreeningsXlsx([], "t"));
    expect(files.has("xl/drawings/drawing1.xml")).toBe(false);
    expect(files.has("xl/charts/chart1.xml")).toBe(false);
    expect(files.get("xl/worksheets/sheet1.xml")!.crcOk).toBe(true); // base workbook still valid
    expect(files.get("xl/worksheets/sheet1.xml")!.data.toString("utf8")).not.toContain("<drawing");
  });
});
