import { createReadStream } from "node:fs";

/**
 * Stream a NACC investigator CSV (too large to hold in one V8 string) and call `onRow` with each DATA
 * record reduced to ONLY the needed columns (name-keyed). RFC4180: quoted strings with "" escapes,
 * unquoted numbers, CRLF/LF. The ~1719 unneeded columns are scanned for delimiters but never materialized
 * (chars are only accumulated for needed columns). Shared by the calibration runner and the cutoff sweep.
 *
 * Returns the data-row count and which of the needed columns were actually located in the header.
 */
export async function streamNaccCsv(
  csvPath: string,
  needed: Set<string>,
  onRow: (row: Record<string, string>) => void,
  onProgress?: (rows: number) => void,
): Promise<{ dataRows: number; foundColumns: string[] }> {
  let headerParsed = false;
  let headerFields: string[] = [];
  const neededByIndex = new Map<number, string>(); // csv column index -> needed column name

  let inQuotes = false;
  let pendingCloseQuote = false; // saw '"' inside quotes; next char decides escaped-quote vs close (chunk-safe)
  let field = "";
  let fieldIndex = 0;
  let capturing = true; // whether the current field's chars are worth accumulating
  let record: Record<string, string> = {};
  let dataRows = 0;

  const refreshCapturing = (): void => {
    capturing = !headerParsed || neededByIndex.has(fieldIndex);
  };
  const endField = (): void => {
    if (!headerParsed) headerFields.push(field);
    else {
      const name = neededByIndex.get(fieldIndex);
      if (name !== undefined) record[name] = field;
    }
    field = "";
    fieldIndex++;
    refreshCapturing();
  };
  const endRecord = (): void => {
    if (!headerParsed) {
      for (let i = 0; i < headerFields.length; i++) {
        const h = headerFields[i]!.trim();
        if (needed.has(h)) neededByIndex.set(i, h);
      }
      headerParsed = true;
      headerFields = [];
    } else {
      dataRows++;
      onRow(record);
      record = {};
      if (onProgress && dataRows % 250_000 === 0) onProgress(dataRows);
    }
    fieldIndex = 0;
    refreshCapturing();
  };
  const feed = (chunk: string): void => {
    for (let i = 0; i < chunk.length; i++) {
      const code = chunk.charCodeAt(i);
      if (pendingCloseQuote) {
        pendingCloseQuote = false;
        if (code === 34) { if (capturing) field += '"'; continue; } // "" -> escaped quote
        inQuotes = false; // real close quote; fall through to process this char unquoted
      }
      if (inQuotes) {
        if (code === 34) pendingCloseQuote = true;
        else if (capturing) field += chunk[i];
        continue;
      }
      if (code === 34) inQuotes = true; // opening quote
      else if (code === 44) endField(); // ,
      else if (code === 10) { endField(); endRecord(); } // \n
      else if (code !== 13 && capturing) field += chunk[i]; // ignore \r; accumulate otherwise
    }
  };

  const stream = createReadStream(csvPath, { encoding: "utf8", highWaterMark: 1 << 20 });
  for await (const chunk of stream) feed(chunk as string);
  if (field.length > 0 || fieldIndex > 0) { endField(); endRecord(); } // flush a final unterminated record
  return { dataRows, foundColumns: [...neededByIndex.values()] };
}

/** Parse a NACC cell to a number, or null if blank/non-numeric/missing-coded (per the given sentinels). */
export function naccNumericOrNull(raw: unknown, missingCodes: number[]): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const n = typeof raw === "number" ? raw : Number(String(raw).trim());
  if (!Number.isFinite(n)) return null;
  if (missingCodes.includes(n)) return null;
  return n;
}
