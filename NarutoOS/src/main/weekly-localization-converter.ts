import { performance } from "perf_hooks";
import { deflateSync, inflateSync } from "zlib";
import { rewriteConfig, scanConfig, utf8, verifyConfig } from "./weekly-localization-amf";

export type WeeklyResourceKind = "archive" | "detail";
export interface WeeklyTranslationEntry {
  member?: string;
  rowId: string;
  field: string;
  source: string;
  translation: string;
}

export interface WeeklyTranslationReview {
  table: string;
  rowId: string;
  field: string;
  reason: "missing-row" | "missing-field" | "field-type-mismatch" | "source-mismatch";
}

export interface WeeklyConversionReport {
  matched: number;
  rewritten: number;
  unchanged: number;
  skipped: number;
  reviews: WeeklyTranslationReview[];
}

export const WEEKLY_ARCHIVE_MEMBERS = ["config/skill/SkillCFG.cfg", "config/user/NinjaInfoCFG.cfg"] as const;

const tableTypes = new Map<string | undefined, string>([
  [WEEKLY_ARCHIVE_MEMBERS[0], "SkillCFG"],
  [WEEKLY_ARCHIVE_MEMBERS[1], "NinjaInfoCFG"],
  [undefined, "SkillKeyDescCFG"],
]);

type RowRules = Map<string, Map<string, WeeklyTranslationEntry>>;
type ConversionTimings = Record<"inflate" | "rewrite" | "verify" | "deflate", number>;

interface ArchiveMember {
  name: string;
  header: Buffer;
  data: Buffer;
}

interface ResourcePatch {
  data: Buffer;
  verify: (actual: Buffer) => void;
}

function measure<T>(timings: ConversionTimings, phase: keyof ConversionTimings, operation: () => T): T {
  const started = performance.now();
  try {
    return operation();
  } catch (error) {
    throw new Error(`${phase}: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    timings[phase] = performance.now() - started;
  }
}

function inflateComplete(input: Buffer, expectedSize?: number): Buffer {
  // For our own deflate output the exact size is known. One extra byte lets
  // zlib finish without allocating another chunk and concatenating the result.
  const chunkSize = expectedSize && expectedSize >= 16384 && expectedSize < 16 * 1024 * 1024
    ? expectedSize + 1 : undefined;
  const result = inflateSync(input, { info: true, chunkSize }) as unknown as {
    buffer: Buffer;
    engine: { bytesWritten: number };
  };
  if (result.engine.bytesWritten !== input.length) throw new Error("Trailing zlib data");
  return result.buffer;
}

function groupRules(kind: WeeklyResourceKind, entries: readonly WeeklyTranslationEntry[]) {
  const tables = new Map<string | undefined, RowRules>();
  for (const entry of entries) {
    if (kind === "archive" ? entry.member === undefined || !tableTypes.has(entry.member) : entry.member !== undefined) {
      throw new Error("Rule belongs to an unexpected table");
    }
    if (!entry.rowId || !entry.field || typeof entry.source !== "string" || typeof entry.translation !== "string") {
      throw new Error("Invalid translation rule");
    }
    let rows = tables.get(entry.member);
    if (!rows) tables.set(entry.member, rows = new Map());
    let fields = rows.get(entry.rowId);
    if (!fields) rows.set(entry.rowId, fields = new Map());
    if (fields.has(entry.field)) throw new Error(`Duplicate translation rule: ${entry.rowId} ${entry.field}`);
    fields.set(entry.field, entry);
  }
  return tables;
}

function verifyUnchanged(expected: Buffer, actual: Buffer): void {
  if (!expected.equals(actual)) throw new Error("Unchanged resource data was modified");
}

function patchTable(original: Buffer, table: string, rules: RowRules, report: WeeklyConversionReport): ResourcePatch {
  const { rows, spans, referencedObjects } = scanConfig(original, table, rules);
  const replacements = new Map<number, string>();
  for (const [rowId, entries] of rules) {
    const row = rows.get(rowId);
    for (const [field, entry] of entries) {
      const property = row?.fields.get(field);
      if (!row || !property || typeof property.value !== "string" || property.value !== entry.source) {
        const reason = !row ? "missing-row" : !property ? "missing-field" :
          typeof property.value !== "string" ? "field-type-mismatch" : "source-mismatch";
        report.reviews.push({ table, rowId, field, reason });
        continue;
      }
      if (property.value === entry.translation) {
        report.unchanged++;
        continue;
      }
      if (referencedObjects.has(0) || referencedObjects.has(row.objectIndex)) {
        throw new Error(`Translation would modify a referenced row object: ${table} ${rowId}`);
      }
      replacements.set(property.offset, entry.translation);
      report.rewritten++;
    }
  }
  if (!replacements.size) return { data: original, verify: actual => verifyUnchanged(original, actual) };
  return {
    data: rewriteConfig(original, spans, replacements),
    verify: actual => verifyConfig(original, actual, table, spans, replacements),
  };
}

function readArchive(raw: Buffer): ArchiveMember[] {
  const members: ArchiveMember[] = [];
  let offset = 0;
  while (offset < raw.length) {
    if (raw.length - offset < 2) throw new Error("Truncated archive member name length");
    const nameLength = raw.readUInt16BE(offset);
    const sizeOffset = offset + 2 + nameLength;
    if (!nameLength || raw.length - sizeOffset < 4) throw new Error("Invalid or truncated archive member header");
    const name = utf8.decode(raw.subarray(offset + 2, sizeOffset));
    const end = sizeOffset + 4 + raw.readUInt32BE(sizeOffset);
    if (end > raw.length) throw new Error(`Truncated archive member: ${name}`);
    members.push({ name, header: raw.subarray(offset, sizeOffset), data: raw.subarray(sizeOffset + 4, end) });
    offset = end;
  }
  return members;
}

function patchArchive(original: Buffer, tables: Map<string | undefined, RowRules>, report: WeeklyConversionReport): ResourcePatch {
  const members = readArchive(original);
  const patches = new Map<string, ResourcePatch>();
  for (const name of WEEKLY_ARCHIVE_MEMBERS) {
    const targets = members.filter(member => member.name === name);
    if (targets.length !== 1) throw new Error(`Expected one archive member: ${name}, found ${targets.length}`);
    patches.set(name, patchTable(targets[0].data, tableTypes.get(name)!, tables.get(name) ?? new Map(), report));
  }
  if (!report.rewritten) return { data: original, verify: actual => verifyUnchanged(original, actual) };

  const pieces: Buffer[] = [];
  for (const member of members) {
    const data = patches.get(member.name)?.data ?? member.data;
    const size = Buffer.allocUnsafe(4);
    size.writeUInt32BE(data.length);
    pieces.push(member.header, size, data);
  }
  return {
    data: Buffer.concat(pieces),
    verify: actual => {
      const extracted = readArchive(actual);
      if (extracted.length !== members.length) throw new Error("Archive member count changed");
      for (const [index, member] of members.entries()) {
        const output = extracted[index];
        verifyUnchanged(member.header, output.header);
        const patch = patches.get(member.name);
        if (patch) patch.verify(output.data);
        else verifyUnchanged(member.data, output.data);
      }
    },
  };
}

export function convertWeeklyResource(
  kind: WeeklyResourceKind,
  input: Buffer,
  entries: readonly WeeklyTranslationEntry[],
): { body: Buffer; report: WeeklyConversionReport; timings: ConversionTimings } {
  const report: WeeklyConversionReport = { matched: 0, rewritten: 0, unchanged: 0, skipped: 0, reviews: [] };
  const timings: ConversionTimings = { inflate: 0, rewrite: 0, verify: 0, deflate: 0 };
  const original = measure(timings, "inflate", () => inflateComplete(input));
  const patch = measure(timings, "rewrite", () => {
    const tables = groupRules(kind, entries);
    if (kind === "archive") return patchArchive(original, tables, report);
    if (kind === "detail") return patchTable(original, tableTypes.get(undefined)!, tables.get(undefined) ?? new Map(), report);
    throw new Error("Unsupported weekly resource kind");
  });
  report.matched = report.rewritten + report.unchanged;
  report.skipped = report.reviews.length;
  if (!report.rewritten) return { body: input, report, timings };
  const body = measure(timings, "deflate", () => deflateSync(patch.data));
  measure(timings, "verify", () => patch.verify(inflateComplete(body, patch.data.length)));
  return { body, report, timings };
}
