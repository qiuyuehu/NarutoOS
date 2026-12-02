import { TextDecoder } from "util";

export const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

type Value = undefined | null | boolean | number | string;
type StringVisitor = (start: number, end: number, value: string) => void;
type RowTargets = ReadonlyMap<string, ReadonlyMap<string, unknown>>;

interface Trait {
  className: string;
  names: string[];
  dynamic: boolean;
}

interface Field {
  value: Value;
  offset: number;
}

interface Row {
  id?: Value;
  objectIndex: number;
  fields: Map<string, Field>;
  targets: ReadonlyMap<string, unknown> | undefined;
}

// The file is one anonymous dynamic AMF3 object. Its property names are the
// row keys, and its envelope already occupies object and trait index 0.
class ConfigReader {
  private offset = 3;
  private readonly strings: string[] = [];
  private readonly objects = [10];
  private readonly traits: Trait[] = [{ className: "", names: [], dynamic: true }];
  readonly referencedObjects = new Set<number>();

  constructor(private readonly raw: Buffer, private readonly onString: StringVisitor) {}

  private take(length: number): number {
    const start = this.offset;
    if (length > this.raw.length - start) throw new Error("Truncated AMF3 table");
    this.offset += length;
    return start;
  }

  private byte(): number {
    return this.raw[this.take(1)];
  }

  private u29(): number {
    let value = 0;
    for (let index = 0; index < 3; index++) {
      const part = this.byte();
      value = (value << 7) | (part & 0x7f);
      if (part < 0x80) return value;
    }
    return (value << 8) | this.byte();
  }

  private string(): string {
    const start = this.offset;
    const header = this.u29();
    let value: string;
    if (header & 1) {
      const length = header >>> 1;
      const content = this.take(length);
      value = length ? utf8.decode(this.raw.subarray(content, this.offset)) : "";
      if (length) this.strings.push(value);
    } else {
      const index = header >>> 1;
      if (index >= this.strings.length) throw new Error("Invalid AMF3 string reference");
      value = this.strings[index];
    }
    this.onString(start, this.offset, value);
    return value;
  }

  private checkCount(count: number, minimumBytes = 1): void {
    if (count > (this.raw.length - this.offset) / minimumBytes) {
      throw new Error("Truncated AMF3 collection or trait");
    }
  }

  private readTrait(header: number): Trait {
    if (!(header & 2)) {
      const trait = this.traits[header >>> 2];
      if (!trait) throw new Error("Invalid AMF3 trait reference");
      return trait;
    }
    const className = this.string();
    if (header & 4) throw new Error(`Unsupported externalizable AMF3 object: ${className}`);
    const count = header >>> 4;
    this.checkCount(count);
    const names = new Set<string>();
    for (let index = 0; index < count; index++) {
      const name = this.string();
      if (!name || names.has(name)) throw new Error("Invalid or duplicate AMF3 sealed property");
      names.add(name);
    }
    const trait = { className, names: [...names], dynamic: Boolean(header & 8) };
    this.traits.push(trait);
    return trait;
  }

  private dynamicProperties(readProperty: (name: string) => void, sealed: readonly string[] = []): void {
    const names = new Set<string>(sealed);
    for (let name = this.string(); name; name = this.string()) {
      if (names.has(name)) throw new Error(`Duplicate AMF3 property: ${name}`);
      names.add(name);
      readProperty(name);
    }
  }

  private readObject(trait: Trait, depth: number, row?: Row): void {
    const readProperty = (name: string) => {
      const offset = this.offset;
      const value = this.value(depth);
      if (!row) return;
      if (name === "id") row.id = value;
      if (row.targets?.has(name)) row.fields.set(name, { value, offset: offset + 1 });
    };
    for (const name of trait.names) readProperty(name);
    if (trait.dynamic) this.dynamicProperties(readProperty, trait.names);
  }

  private readArray(count: number, depth: number): void {
    let name = this.string();
    if (name) {
      const names = new Set<string>();
      do {
        if (names.has(name)) throw new Error(`Duplicate AMF3 array property: ${name}`);
        names.add(name);
        this.value(depth);
        name = this.string();
      } while (name);
    }
    this.checkCount(count);
    for (let index = 0; index < count; index++) this.value(depth);
  }

  private readDictionary(count: number, depth: number): void {
    if (this.byte() > 1) throw new Error("Invalid AMF3 dictionary weak-keys flag");
    this.checkCount(count, 2);
    for (let index = 0; index < count; index++) {
      this.value(depth);
      this.value(depth);
    }
  }

  private value(depth: number): Value {
    if (depth > 100) throw new Error("AMF3 table nesting is too deep");
    const kind = this.byte();
    switch (kind) {
      case 0: return undefined;
      case 1: return null;
      case 2: return false;
      case 3: return true;
      case 4: {
        const number = this.u29();
        return number & 0x10000000 ? number - 0x20000000 : number;
      }
      case 5: return this.raw.readDoubleBE(this.take(8));
      case 6: return this.string();
      case 9:
      case 10:
      case 17: {
        const header = this.u29();
        if (!(header & 1)) {
          const index = header >>> 1;
          if (this.objects[index] !== kind) throw new Error("Invalid AMF3 object reference");
          this.referencedObjects.add(index);
          return undefined;
        }
        this.objects.push(kind);
        if (kind === 9) this.readArray(header >>> 1, depth + 1);
        else if (kind === 10) this.readObject(this.readTrait(header), depth + 1);
        else this.readDictionary(header >>> 1, depth + 1);
        return undefined;
      }
      default: throw new Error(`Unsupported AMF3 value marker: ${kind}`);
    }
  }

  readRows(className: string, targets?: RowTargets): Map<string, Row> {
    if (this.raw[0] !== 10 || this.raw[1] !== 11 || this.raw[2] !== 1) {
      throw new Error("Unexpected AMF3 config envelope");
    }
    const keys = new Set<string>();
    const rows = new Map<string, Row>();
    for (let key = this.string(); key; key = this.string()) {
      if (keys.has(key)) throw new Error(`Duplicate AMF3 row key: ${key}`);
      keys.add(key);
      if (this.byte() !== 10) throw new Error(`Invalid AMF3 row object: ${key}`);
      const header = this.u29();
      if (!(header & 1)) throw new Error(`Referenced AMF3 row object: ${key}`);
      const trait = this.readTrait(header);
      if (trait.className !== className) throw new Error(`Unexpected AMF3 row class: ${key}`);
      const row = { objectIndex: this.objects.length, fields: new Map<string, Field>(), targets: targets?.get(key) };
      this.objects.push(10);
      this.readObject(trait, 1, row);
      const id = (row as Row).id;
      if ((typeof id !== "number" && typeof id !== "string") || String(id) !== key) {
        throw new Error(`AMF3 row ID mismatch: ${key}`);
      }
      if (row.targets) rows.set(key, row);
    }
    if (this.offset !== this.raw.length) throw new Error("Trailing AMF3 table data");
    return rows;
  }
}

interface StringSpan {
  start: number;
  end: number;
  value: string;
}

export function scanConfig(raw: Buffer, className: string, targets: RowTargets) {
  const spans: StringSpan[] = [];
  const reader = new ConfigReader(raw, (start, end, value) => spans.push({ start, end, value }));
  return { rows: reader.readRows(className, targets), spans, referencedObjects: reader.referencedObjects };
}

function u29Bytes(value: number): Buffer {
  if (value < 0x80) return Buffer.from([value]);
  if (value < 0x4000) return Buffer.from([(value >>> 7) | 0x80, value & 0x7f]);
  if (value < 0x200000) return Buffer.from([(value >>> 14) | 0x80, ((value >>> 7) & 0x7f) | 0x80, value & 0x7f]);
  if (value > 0x1fffffff) throw new Error("AMF3 U29 value exceeds its encoding");
  return Buffer.from([(value >>> 22) | 0x80, ((value >>> 15) & 0x7f) | 0x80, ((value >>> 8) & 0x7f) | 0x80, value & 0xff]);
}

export function rewriteConfig(raw: Buffer, spans: readonly StringSpan[], replacements: ReadonlyMap<number, string>): Buffer {
  const references = new Map<string, Buffer>();
  const empty = u29Bytes(1);
  let length = raw.length;
  const encoded = spans.map(({ start, end, value }) => {
    const text = replacements.get(start) ?? value;
    let bytes = text ? references.get(text) : empty;
    if (!bytes) {
      references.set(text, u29Bytes(references.size * 2));
      const data = Buffer.from(text, "utf8");
      bytes = Buffer.concat([u29Bytes(data.length * 2 + 1), data]);
    }
    length += bytes.length - (end - start);
    return bytes;
  });
  const patched = Buffer.allocUnsafe(length);
  let original = 0;
  let output = 0;
  for (const [index, { start, end }] of spans.entries()) {
    output += raw.copy(patched, output, original, start);
    output += encoded[index].copy(patched, output);
    original = end;
  }
  raw.copy(patched, output, original);
  return patched;
}

export function verifyConfig(
  original: Buffer,
  actual: Buffer,
  className: string,
  spans: readonly StringSpan[],
  replacements: ReadonlyMap<number, string>,
): void {
  // Decode the entire output again. Every string must have its expected value,
  // and the bytes between strings retain all other AMF3 values and references.
  let index = 0;
  let originalOffset = 0;
  let actualOffset = 0;
  const reader = new ConfigReader(actual, (start, end, value) => {
    const span = spans[index++];
    if (!span || value !== (replacements.get(span.start) ?? span.value) ||
        original.compare(actual, actualOffset, start, originalOffset, span.start) !== 0) {
      throw new Error("Full AMF3 table verification failed");
    }
    originalOffset = span.end;
    actualOffset = end;
  });
  reader.readRows(className);
  if (index !== spans.length ||
      original.compare(actual, actualOffset, actual.length, originalOffset, original.length) !== 0) {
    throw new Error("Full AMF3 table verification failed");
  }
}
