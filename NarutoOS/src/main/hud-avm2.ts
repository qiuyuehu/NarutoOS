import { createHash } from 'crypto';
import { parseHudSwf, ParsedSwf, serializeHudSwf, SwfTag, writeU30 } from './hud-swf';

const HUD_CLASS_ID = JSON.stringify(['qname', 0x07, 0x16, null, 'com.tencent.morefun.naruto.plugin.hud.view.functionBar', 'FunctionBarView']);
const HUD_SUPERCLASS_ID = JSON.stringify(['qname', 0x07, 0x16, null, 'flash.display', 'Sprite']);
const DAILY_ASSISTANT_ID = JSON.stringify(['qname', 0x07, 0x16, null, 'narutoos.daily', 'DailyAssistant']);
const DAILY_PORTRAIT_ID = JSON.stringify(['qname', 0x07, 0x16, null, 'narutoos.daily', 'DailyEntryPortrait']);
const MAX_ABC_BYTES = 8 * 1024 * 1024;
const MAX_POOL = 500_000;

class Reader {
  offset = 0;
  constructor(readonly bytes: Buffer) {}
  need(length: number) { if (!Number.isSafeInteger(length) || length < 0 || length > this.bytes.length - this.offset) throw new Error('Truncated HUD ABC'); }
  u8() { this.need(1); return this.bytes[this.offset++]; }
  u16() { this.need(2); const value = this.bytes.readUInt16LE(this.offset); this.offset += 2; return value; }
  u30() {
    let value = 0;
    for (let i = 0; i < 5; i++) {
      const byte = this.u8();
      value |= (byte & 0x7f) << (7 * i);
      if (!(byte & 0x80)) {
        if (i === 4 && byte > 3) throw new Error(`Invalid HUD ABC U30 at ${this.offset - 1} (${byte})`);
        return value >>> 0;
      }
    }
    throw new Error(`Invalid HUD ABC U30 at ${this.offset}`);
  }
  raw(length: number) { this.need(length); const value = this.bytes.subarray(this.offset, this.offset + length); this.offset += length; return value; }
  span(read: () => void) { const start = this.offset; read(); return this.bytes.subarray(start, this.offset); }
}

type Namespace = { kind: number; name: number };
type Multiname = { kind: number; a?: number; b?: number; params?: number[] };
type Pool = { ints: number[]; uints: number[]; doubles: number[]; strings: Array<string | undefined>;
  namespaces: Array<Namespace | undefined>; namespaceSets: Array<number[] | undefined>; multinames: Array<Multiname | undefined>;
  encoded: { ints: Buffer[]; uints: Buffer[]; doubles: Buffer[]; strings: Buffer[]; namespaces: Buffer[]; namespaceSets: Buffer[]; multinames: Buffer[] };
  counts: Record<string, number> };

function readU32Var(reader: Reader) {
  let value = 0, shift = 0;
  for (let i = 0; i < 5; i++) {
    const byte = reader.u8();
    if (i === 4 && byte > 0x0f) throw new Error('Invalid HUD ABC U32');
    value |= (byte & 0x7f) << shift; shift += 7;
    if (!(byte & 0x80)) return value >>> 0;
  }
  throw new Error('Invalid HUD ABC U32');
}
function readS32(reader: Reader) { return readU32Var(reader) | 0; }

function readPool(reader: Reader): Pool {
  const counts: Record<string, number> = {};
  const encoded = { ints: [] as Buffer[], uints: [] as Buffer[], doubles: [] as Buffer[], strings: [] as Buffer[],
    namespaces: [] as Buffer[], namespaceSets: [] as Buffer[], multinames: [] as Buffer[] };
  const ints: number[] = [0], uints: number[] = [0], doubles: number[] = [0];
  const strings: Array<string | undefined> = [undefined], namespaces: Array<Namespace | undefined> = [undefined];
  const namespaceSets: Array<number[] | undefined> = [undefined], multinames: Array<Multiname | undefined> = [undefined];
  const count = (pool: keyof typeof encoded) => {
    const n = reader.u30();
    if (n > MAX_POOL) throw new Error('HUD ABC constant pool limit exceeded');
    counts[pool] = n;
    return n;
  };
  let n = count('ints');
  for (let i = 1; i < n; i++) { let value = 0; const raw = reader.span(() => { value = readS32(reader); }); encoded.ints.push(raw); ints.push(value); }
  n = count('uints');
  for (let i = 1; i < n; i++) { let value = 0; const raw = reader.span(() => { value = readU32Var(reader); }); encoded.uints.push(raw); uints.push(value); }
  n = count('doubles');
  for (let i = 1; i < n; i++) { const raw = reader.raw(8); encoded.doubles.push(raw); doubles.push(raw.readDoubleLE(0)); }
  n = count('strings');
  for (let i = 1; i < n; i++) {
    const raw = reader.span(() => reader.raw(reader.u30()));
    encoded.strings.push(raw);
    const r = new Reader(raw); strings.push(r.raw(r.u30()).toString('utf8'));
  }
  n = count('namespaces');
  for (let i = 1; i < n; i++) {
    let kind = 0, name = 0;
    const raw = reader.span(() => { kind = reader.u8(); name = reader.u30(); });
    encoded.namespaces.push(raw); namespaces.push({ kind, name });
  }
  n = count('namespaceSets');
  for (let i = 1; i < n; i++) {
    let values: number[] = [];
    const raw = reader.span(() => { const c = reader.u30(); if (c > MAX_POOL) throw new Error('HUD ABC namespace set limit exceeded'); values = Array.from({ length: c }, () => reader.u30()); });
    encoded.namespaceSets.push(raw); namespaceSets.push(values);
  }
  n = count('multinames');
  for (let i = 1; i < n; i++) {
    let kind = 0, a: number | undefined, b: number | undefined, params: number[] | undefined;
    const raw = reader.span(() => {
      kind = reader.u8();
      switch (kind) {
        case 0x07: case 0x0d: a = reader.u30(); b = reader.u30(); break;
        case 0x0f: case 0x10: case 0x1b: case 0x1c: a = reader.u30(); break;
        case 0x11: case 0x12: break;
        case 0x09: case 0x0e: a = reader.u30(); b = reader.u30(); break;
        case 0x1d: a = reader.u30(); { const c = reader.u30(); params = Array.from({ length: c }, () => reader.u30()); } break;
        default: throw new Error(`Unsupported HUD ABC multiname kind ${kind}`);
      }
    });
    encoded.multinames.push(raw); multinames.push({ kind, a, b, params });
  }
  return { ints, uints, doubles, strings, namespaces, namespaceSets, multinames, encoded, counts };
}

function stringAt(pool: Pool, index: number) { return index === 0 ? '' : pool.strings[index] ?? (() => { throw new Error('HUD ABC string index invalid'); })(); }
function namespaceAt(pool: Pool, index: number) { if (!pool.namespaces[index]) throw new Error('HUD ABC namespace index invalid'); return pool.namespaces[index]!; }
function multinameAt(pool: Pool, index: number) { if (!pool.multinames[index]) throw new Error('HUD ABC multiname index invalid'); return pool.multinames[index]!; }
function nameAt(pool: Pool, index: number, depth = 0): string {
  if (depth > 8) throw new Error('HUD ABC TypeName nesting limit');
  const value = multinameAt(pool, index);
  switch (value.kind) {
    case 0x07: case 0x0d: {
      const ns = namespaceAt(pool, value.a!);
      const local = stringAt(pool, value.b!);
      const pkg = stringAt(pool, ns.name);
      const namespaceIdentity = ns.kind === 0x05 || ns.kind === 0x18 || ns.kind === 0x1a ? value.a : null;
      return JSON.stringify(['qname', value.kind, ns.kind, namespaceIdentity, pkg, local]);
    }
    case 0x09: case 0x0e: {
      const nsSet = pool.namespaceSets[value.b!];
      if (!nsSet) throw new Error('HUD ABC namespace set index invalid');
      const namespaces = nsSet.map(index => { const ns = namespaceAt(pool, index); const identity = ns.kind === 0x05 || ns.kind === 0x18 || ns.kind === 0x1a ? index + ':' : ''; return `${ns.kind}:${identity}${stringAt(pool, ns.name)}`; }).sort();
      return `multi:${value.kind}:${stringAt(pool, value.a!)}:${namespaces.join('|')}`;
    }
    case 0x0f: case 0x10: return `rtq:${value.kind}:${stringAt(pool, value.a!)}`;
    case 0x11: case 0x12: return `rtql:${value.kind}`;
    case 0x1b: case 0x1c: {
      const nsSet = pool.namespaceSets[value.a!];
      const namespaces = (nsSet ?? []).map(item => { const ns = namespaceAt(pool, item); const identity = ns.kind === 0x05 || ns.kind === 0x18 || ns.kind === 0x1a ? item + ':' : ''; return `${ns.kind}:${identity}${stringAt(pool, ns.name)}`; }).sort();
      return `multinamel:${value.kind}:${namespaces.join('|')}`;
    }
    case 0x1d: return `${nameAt(pool, value.a!, depth + 1)}<${(value.params ?? []).map(i => nameAt(pool, i, depth + 1)).join(',')}>`;
    default: return `kind${value.kind}:${value.a ?? ''}:${value.b ?? ''}`;
  }
}

function traitLocalName(pool: Pool, index: number): string {
  const value = multinameAt(pool, index);
  if (value.kind === 0x07 || value.kind === 0x0d) return stringAt(pool, value.b!);
  if (value.kind === 0x09 || value.kind === 0x0e) return stringAt(pool, value.a!);
  if (value.kind === 0x0f || value.kind === 0x10) return stringAt(pool, value.a!);
  return '';
}

function pushString(pool: Pool, value: string) {
  const existing = pool.strings.findIndex((item, index) => index > 0 && item === value);
  if (existing > 0) return existing;
  const bytes = Buffer.from(value, 'utf8');
  const raw = Buffer.concat([writeU30(bytes.length), bytes]);
  pool.encoded.strings.push(raw); pool.strings.push(value); pool.counts.strings++;
  return pool.strings.length - 1;
}
function pushNamespace(pool: Pool, kind: number, name: number) {
  const existing = pool.namespaces.findIndex((item, index) => index > 0 && item?.kind === kind && item.name === name);
  if (existing > 0) return existing;
  pool.encoded.namespaces.push(Buffer.concat([Buffer.from([kind]), writeU30(name)]));
  pool.namespaces.push({ kind, name }); pool.counts.namespaces++;
  return pool.namespaces.length - 1;
}
function pushQName(pool: Pool, pkg: string, local: string) {
  const name = pushString(pool, local), namespaceName = pushString(pool, pkg);
  const namespace = pushNamespace(pool, 0x16, namespaceName);
  const existing = pool.multinames.findIndex((item, index) => index > 0 && item?.kind === 0x07 && item.a === namespace && item.b === name);
  if (existing > 0) return existing;
  pool.encoded.multinames.push(Buffer.concat([Buffer.from([0x07]), writeU30(namespace), writeU30(name)]));
  pool.multinames.push({ kind: 0x07, a: namespace, b: name }); pool.counts.multinames++;
  return pool.multinames.length - 1;
}

function poolBytes(pool: Pool) {
  const pools = ['ints', 'uints', 'doubles', 'strings', 'namespaces', 'namespaceSets', 'multinames'] as const;
  const chunks: Buffer[] = [];
  for (const key of pools) chunks.push(writeU30(pool.counts[key]), ...pool.encoded[key]);
  return Buffer.concat(chunks);
}

type MethodInfo = { params: number[]; returns: number; name: number; flags: number; optional: Array<{ value: number; kind: number }>; paramNames: number[] };
type MethodBody = { method: number; maxStack: number; localCount: number; initScope: number; maxScope: number; code: Buffer;
  codeOffset: number; exceptions: Array<{ from: number; to: number; target: number; type: number; name: number }>;
  exceptionBytes: Buffer; traitBytes: Buffer };
type Abc = { pool: Pool; methodInfos: MethodInfo[]; methodNames: Map<number, string>; bodies: MethodBody[]; bodyByMethod: Map<number, MethodBody>;
  versionBytes: Buffer; sourceTail: Buffer; classes: Set<string>; definedClasses: Set<string>;
  targetClassIndex: number; methods: Map<string, number>; targetTraitKinds: Map<string, number>; targetTraitNames: Map<string, string> };

function readTraits(reader: Reader, pool: Pool, methodNames?: Map<number, string>, classNames?: Set<string>,
  methodKinds?: Map<number, number>, methodTraitNames?: Map<number, string>, duplicateMethodNames?: Set<string>) {
  const count = reader.u30();
  if (count > MAX_POOL) throw new Error('HUD ABC traits limit exceeded');
  for (let i = 0; i < count; i++) {
    const nameIndex = reader.u30();
    const attributes = reader.u8();
    const kind = attributes & 0x0f;
    if (kind === 0 || kind === 6) {
      reader.u30(); const typeName = reader.u30();
      const valueIndex = reader.u30(); if (valueIndex) reader.u8();
      if (classNames && typeName) classNames.add(nameAt(pool, typeName));
    } else if (kind === 1 || kind === 2 || kind === 3 || kind === 5) {
      reader.u30(); const method = reader.u30();
      if (methodNames) {
        const local = traitLocalName(pool, nameIndex);
        if (!local) throw new Error('Unsupported HUD method trait name');
        if (Array.from(methodNames.values()).includes(local)) duplicateMethodNames?.add(local);
        methodNames.set(method, local);
      }
      methodKinds?.set(method, kind);
      methodTraitNames?.set(method, nameAt(pool, nameIndex));
    } else if (kind === 4) {
      reader.u30(); const classIndex = reader.u30();
      if (classNames) classNames.add(`class-index:${classIndex}`);
    } else throw new Error('Unsupported HUD ABC trait kind');
    if (attributes & 0x40) {
      const metadata = reader.u30(); if (metadata > MAX_POOL) throw new Error('HUD ABC metadata limit exceeded');
      for (let j = 0; j < metadata; j++) reader.u30();
    }
  }
}

function readAbc(input: Buffer): Abc {
  if (!input.length || input.length > MAX_ABC_BYTES) throw new Error('HUD ABC size invalid');
  const reader = new Reader(input);
  const minor = reader.u16(), major = reader.u16();
  if (major !== 46 || minor > 16) throw new Error('Unsupported HUD ABC version');
  const pool = readPool(reader);
  const poolEnd = reader.offset;
  const methodsCount = reader.u30();
  if (methodsCount > MAX_POOL) throw new Error('HUD ABC methods limit exceeded');
  const methodInfos: MethodInfo[] = [];
  for (let i = 0; i < methodsCount; i++) {
    const paramCount = reader.u30(); if (paramCount > 1024) throw new Error('HUD ABC parameter limit exceeded');
    const returns = reader.u30(); const params = Array.from({ length: paramCount }, () => reader.u30());
    const name = reader.u30(), flags = reader.u8();
    const optional: Array<{ value: number; kind: number }> = [];
    if (flags & 0x08) { const count = reader.u30(); if (count > paramCount) throw new Error('HUD ABC optional parameter limit'); for (let j = 0; j < count; j++) optional.push({ value: reader.u30(), kind: reader.u8() }); }
    const paramNames = flags & 0x80 ? Array.from({ length: paramCount }, () => reader.u30()) : [];
    methodInfos.push({ params, returns, name, flags, optional, paramNames });
  }
  const metadataCount = reader.u30();
  for (let i = 0; i < metadataCount; i++) {
    reader.u30(); const count = reader.u30();
    if (count > MAX_POOL) throw new Error('HUD ABC metadata item limit');
    for (let j = 0; j < count * 2; j++) reader.u30();
  }
  const classesCount = reader.u30();
  const classes = new Set<string>();
  const definedClasses = new Set<string>();
  const classMethods = new Map<number, Map<string, number>>();
  const classMethodKinds = new Map<number, Map<number, number>>();
  const classMethodTraitNames = new Map<number, Map<number, string>>();
  const classDuplicateMethodNames = new Map<number, Set<string>>();
  let targetClassIndex: number | undefined;
  for (let i = 0; i < classesCount; i++) {
    const nameIndex = reader.u30(), superclassIndex = reader.u30();
    const flags = reader.u8(); if (flags & 0x08) reader.u30();
    const interfaces = reader.u30(); if (interfaces > MAX_POOL) throw new Error('HUD ABC interface limit');
    for (let j = 0; j < interfaces; j++) reader.u30();
    reader.u30();
    const localNames = new Map<number, string>();
    const localKinds = new Map<number, number>(), localTraitNames = new Map<number, string>(), duplicateNames = new Set<string>();
    readTraits(reader, pool, localNames, classes, localKinds, localTraitNames, duplicateNames);
    const fullName = nameAt(pool, nameIndex);
    if (fullName === HUD_CLASS_ID) {
      if (targetClassIndex !== undefined) throw new Error('Duplicate FunctionBarView class definition');
      if (!superclassIndex || nameAt(pool, superclassIndex) !== HUD_SUPERCLASS_ID) {
        throw new Error('HUD FunctionBarView must extend Sprite');
      }
      targetClassIndex = i;
    }
    classes.add(fullName);
    definedClasses.add(fullName);
    const methods = new Map<string, number>();
    for (const [method, methodName] of localNames) {
      methods.set(methodName, method);
    }
    classMethods.set(i, methods);
    classMethodKinds.set(i, localKinds);
    classMethodTraitNames.set(i, localTraitNames);
    classDuplicateMethodNames.set(i, duplicateNames);
  }
  for (let i = 0; i < classesCount; i++) { reader.u30(); readTraits(reader, pool); }
  const scriptCount = reader.u30();
  for (let i = 0; i < scriptCount; i++) { reader.u30(); readTraits(reader, pool, undefined, classes); }
  const bodyCountOffset = reader.offset;
  const bodyCount = reader.u30();
  if (bodyCount > MAX_POOL) throw new Error('HUD ABC method body limit');
  const bodyByMethod = new Map<number, MethodBody>();
  const bodies: MethodBody[] = [];
  const methods = targetClassIndex === undefined ? new Map<string, number>() : classMethods.get(targetClassIndex)!;
  const targetTraitKinds = new Map<string, number>(), targetTraitNames = new Map<string, string>();
  if (targetClassIndex !== undefined) for (const [name, method] of methods) {
    targetTraitKinds.set(name, classMethodKinds.get(targetClassIndex)?.get(method) ?? -1);
    targetTraitNames.set(name, classMethodTraitNames.get(targetClassIndex)?.get(method) ?? '');
  }
  if (targetClassIndex !== undefined && classDuplicateMethodNames.get(targetClassIndex)?.size) throw new Error('Ambiguous HUD method trait names');
  for (let i = 0; i < bodyCount; i++) {
    const method = reader.u30(), maxStack = reader.u30(), localCount = reader.u30(), initScope = reader.u30(), maxScope = reader.u30();
    const codeLength = reader.u30(); const codeOffset = reader.offset; const code = Buffer.from(reader.raw(codeLength));
    const exceptionStart = reader.offset;
    const exceptionCount = reader.u30(); if (exceptionCount > MAX_POOL) throw new Error('HUD ABC exception limit');
    const exceptions: MethodBody['exceptions'] = [];
    for (let j = 0; j < exceptionCount; j++) exceptions.push({ from: reader.u30(), to: reader.u30(), target: reader.u30(), type: reader.u30(), name: reader.u30() });
    const exceptionEnd = reader.offset;
    const traitStart = reader.offset;
    readTraits(reader, pool);
    const body: MethodBody = { method, maxStack, localCount, initScope, maxScope, code, codeOffset, exceptions,
      exceptionBytes: Buffer.from(input.subarray(exceptionStart, exceptionEnd)), traitBytes: Buffer.from(input.subarray(traitStart, reader.offset)) };
    if (bodyByMethod.has(method)) throw new Error('Duplicate HUD ABC method body');
    bodyByMethod.set(method, body); bodies.push(body);
  }
  if (reader.offset !== input.length) throw new Error('Unexpected HUD ABC trailing bytes');
  const methodNames = new Map<number, string>();
  for (const methods of classMethods.values()) for (const [name, method] of methods) methodNames.set(method, name);
  // Build the unchanged ABC tail from the original method/class/script sections;
  // only the constant pool and method bodies are serialized by the adapter.
  return { pool, methodInfos, methodNames, bodies, bodyByMethod,
    versionBytes: Buffer.from(input.subarray(0, 4)), sourceTail: Buffer.from(input.subarray(poolEnd, bodyCountOffset)), classes,
    definedClasses, targetClassIndex: targetClassIndex ?? -1, methods, targetTraitKinds, targetTraitNames };
}

function abcFromDoAbc(payload: Buffer) {
  if (payload.length < 5) throw new Error('Truncated HUD DoABC tag');
  const nameEnd = payload.indexOf(0, 4);
  if (nameEnd < 0) throw new Error('HUD DoABC name missing');
  return { name: payload.subarray(4, nameEnd).toString('utf8'), flags: payload.subarray(0, 4), abc: payload.subarray(nameEnd + 1) };
}

export type DailyRuntime = { tags: SwfTag[]; portrait: SwfTag; portraitClass: string; classes: string[] };
export function extractDailyRuntime(patch: ParsedSwf): DailyRuntime {
  const helpers: SwfTag[] = [];
  const names = new Set<string>();
  const classes = new Set<string>();
  for (const tag of patch.tags) if (tag.code === 82) {
    const item = abcFromDoAbc(tag.payload);
    if (item.name.startsWith('narutoos/daily/')) {
      if (names.has(item.name)) throw new Error('Duplicate daily HUD helper tag');
      names.add(item.name); helpers.push(tag);
      for (const className of readAbc(item.abc).definedClasses) {
        if (classes.has(className)) throw new Error('Duplicate daily HUD helper class');
        classes.add(className);
      }
    }
  }
  if (!helpers.length) throw new Error('Daily HUD helper DoABC tags missing');
  if (!classes.has(DAILY_ASSISTANT_ID) || !classes.has(DAILY_PORTRAIT_ID)) throw new Error('Daily HUD helper class identity invalid');
  const symbols = patch.tags.filter(tag => tag.code === 76);
  if (symbols.length !== 1) throw new Error('Daily HUD SymbolClass tag missing or duplicated');
  const map = parseSymbolClass(symbols[0].payload);
  const portraitClass = 'narutoos.daily.DailyEntryPortrait';
  const portraitSymbol = map.find(symbol => symbol.name === portraitClass);
  if (!portraitSymbol) throw new Error('Daily HUD portrait symbol missing');
  const portraits = patch.tags.filter(tag => (tag.code === 21 || tag.code === 35) && tag.payload.length >= 2 && tag.payload.readUInt16LE(0) === portraitSymbol.id);
  if (portraits.length !== 1) throw new Error('Daily HUD portrait image missing or duplicated');
  return { tags: helpers, portrait: portraits[0], portraitClass, classes: [...classes] };
}

export function prepareDailyRuntime(helperPatch: Buffer) {
  return extractDailyRuntime(parseHudSwf(helperPatch));
}

function parseSymbolClass(payload: Buffer) {
  const r = new Reader(payload);
  const count = r.u16(); if (count > 20_000) throw new Error('HUD SymbolClass entry limit');
  const result: Array<{ id: number; name: string }> = [];
  for (let i = 0; i < count; i++) {
    const id = r.u16(); const start = r.offset;
    while (r.u8() !== 0) { if (r.offset - start > 4096) throw new Error('HUD SymbolClass name limit'); }
    result.push({ id, name: payload.subarray(start, r.offset - 1).toString('utf8') });
  }
  if (r.offset !== payload.length) throw new Error('HUD SymbolClass trailing bytes');
  return result;
}

type Instruction = { offset: number; next: number; opcode: number; args: unknown[]; branches?: number[] };
const NO_OPERAND_OPS = new Set([0x01, 0x02, 0x03, 0x07, 0x09, 0x1c, 0x1d, 0x1e, 0x1f, 0x20, 0x21,
  0x23, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x2b, 0x30, 0x47, 0x48, 0x57, 0x64, 0x70, 0x71, 0x72,
  0x73, 0x74, 0x75, 0x76, 0x77, 0x81, 0x82, 0x83, 0x84, 0x85, 0x87, 0x88, 0x90, 0x91,
  0x93, 0x95, 0x96, 0x97, 0xa0, 0xa1, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9,
  0xaa, 0xab, 0xac, 0xad, 0xae, 0xaf, 0xb0, 0xb1, 0xb3, 0xb4, 0xc0, 0xc1, 0xc4, 0xc5,
  0xc6, 0xc7, 0xd0, 0xd1, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xf3]);
const MULTINAME_OPS = new Set([0x04, 0x05, 0x45, 0x46, 0x4a, 0x4e, 0x4f, 0x59, 0x5d, 0x5e, 0x5f,
  0x60, 0x61, 0x66, 0x68, 0x6a, 0x80, 0x86, 0xb2]);
const BRANCH_OPS = new Set(Array.from({ length: 15 }, (_, i) => 0x0c + i));

function readS24(reader: Reader) {
  const a = reader.u8(), b = reader.u8(), c = reader.u8();
  let value = a | (b << 8) | (c << 16);
  if (value & 0x800000) value |= 0xff000000;
  return value;
}
function poolConstant(pool: Pool, kind: string, index: number): unknown {
  if (kind === 'string') return stringAt(pool, index);
  if (kind === 'int') { if (index >= pool.ints.length) throw new Error('HUD ABC int index invalid'); return pool.ints[index]; }
  if (kind === 'uint') { if (index >= pool.uints.length) throw new Error('HUD ABC uint index invalid'); return pool.uints[index]; }
  if (kind === 'double') {
    if (index >= pool.doubles.length) throw new Error('HUD ABC double index invalid');
    const value = pool.doubles[index];
    return Object.is(value, -0) ? '-0' : String(value);
  }
  if (kind === 'namespace') { const ns = namespaceAt(pool, index); return [ns.kind,
    ns.kind === 0x05 || ns.kind === 0x18 || ns.kind === 0x1a ? index : null, stringAt(pool, ns.name)]; }
  if (kind === 'multiname') return nameAt(pool, index);
  return index;
}

function optionalConstant(pool: Pool, { value, kind }: MethodInfo['optional'][number]) {
  switch (kind) {
    case 0x00: case 0x0a: case 0x0b: case 0x0c: return [kind];
    case 0x01: return [kind, poolConstant(pool, 'string', value)];
    case 0x03: return [kind, poolConstant(pool, 'int', value)];
    case 0x04: return [kind, poolConstant(pool, 'uint', value)];
    case 0x06: return [kind, poolConstant(pool, 'double', value)];
    case 0x05: case 0x08: case 0x16: case 0x17: case 0x18: case 0x19: case 0x1a:
      if (namespaceAt(pool, value).kind !== kind) throw new Error('HUD ABC optional namespace kind mismatch');
      return [kind, poolConstant(pool, 'namespace', value)];
    default: throw new Error(`Unsupported HUD ABC optional constant kind ${kind}`);
  }
}
function decodeInstructions(code: Buffer): Instruction[] {
  const r = new Reader(code), result: Instruction[] = [];
  const u30One = new Set([0x06, 0x08, 0x25, 0x2c, 0x2d, 0x2e, 0x2f, 0x31, 0x40, 0x42, 0x49,
    0x53, 0x55, 0x56, 0x58, 0x5a, 0x62, 0x63, 0x6c, 0x6d, 0x6e, 0x6f, 0x92, 0x94, 0xc2, 0xc3, 0xf0, 0xf1, 0xf2]);
  const u30Two = new Set([0x32, 0x43, 0x44, 0x4c]);
  const multiAndCount = new Set([0x45, 0x46, 0x4a, 0x4e, 0x4f]);
  const singleMulti = new Set([0x04, 0x05, 0x59, 0x5d, 0x5e, 0x5f, 0x60, 0x61, 0x66, 0x68, 0x6a, 0x80, 0x86, 0xb2]);
  const argcOnly = new Set([0x41]);
  while (r.offset < code.length) {
    const offset = r.offset, opcode = r.u8();
    const args: number[] = []; let branches: number[] | undefined;
    try {
    if (BRANCH_OPS.has(opcode)) branches = [offset + 4 + readS24(r)];
    else if (opcode === 0x1b) {
      const defaultOffset = readS24(r), cases = r.u30();
      if (cases > 4096) throw new Error('HUD AVM2 switch case limit');
      branches = [offset + defaultOffset];
      for (let i = 0; i <= cases; i++) branches.push(offset + readS24(r));
    } else if (opcode === 0x24) args.push((r.u8() << 24) >> 24);
    else if (opcode === 0x25) { const value = readU32Var(r); args.push((value << 16) >> 16); }
    else if (opcode === 0x65) args.push(r.u8());
    else if (opcode === 0xef) args.push(r.u8(), r.u30(), r.u8(), r.u30());
    else if (MULTINAME_OPS.has(opcode) && multiAndCount.has(opcode)) args.push(r.u30(), r.u30());
    else if (singleMulti.has(opcode)) args.push(r.u30());
    else if (u30Two.has(opcode)) args.push(r.u30(), r.u30());
    else if ((u30One.has(opcode) && opcode !== 0x25) || argcOnly.has(opcode)) args.push(r.u30());
    else if (!NO_OPERAND_OPS.has(opcode)) throw new Error(`Unsupported HUD AVM2 opcode 0x${opcode.toString(16)}`);
    } catch (error) {
      throw new Error(`HUD AVM2 decode failed at ${offset} opcode 0x${opcode.toString(16)}: ${error instanceof Error ? error.message : String(error)}`);
    }
    result.push({ offset, next: r.offset, opcode, args, branches });
  }
  return result;
}
export function canonicalAvm2Instructions(code: Buffer, pool: Pool) {
  const instructions = decodeInstructions(code);
  const indexAt = new Map(instructions.map((item, index) => [item.offset, index]));
  const canonicalArg = (instruction: Instruction, argIndex: number, raw: number): unknown => {
    const op = instruction.opcode;
    if (MULTINAME_OPS.has(op) && (argIndex === 0)) return poolConstant(pool, 'multiname', raw);
    if (op === 0x06 || op === 0xf1) return poolConstant(pool, 'string', raw);
    if (op === 0x2c) return poolConstant(pool, 'string', raw);
    if (op === 0x2d) return poolConstant(pool, 'int', raw);
    if (op === 0x2e) return poolConstant(pool, 'uint', raw);
    if (op === 0x2f) return poolConstant(pool, 'double', raw);
    if (op === 0x31) return poolConstant(pool, 'namespace', raw);
    return raw;
  };
  return instructions.map(instruction => {
    const branches = instruction.branches?.map(target => {
      const index = indexAt.get(target);
      if (index === undefined) throw new Error('HUD AVM2 branch target is not an instruction');
      return index;
    });
    let args: unknown[] = instruction.args.map((arg, index) => canonicalArg(instruction, index, arg as number));
    if (instruction.opcode === 0x32) args = instruction.args.slice(); // local register indexes, not pool indexes.
    if (instruction.opcode === 0x1b) args = [];
    return [instruction.opcode, args, branches ?? []];
  });
}
function canonicalExceptions(exceptions: MethodBody['exceptions'], code: Buffer, pool: Pool) {
  const instructions = decodeInstructions(code);
  const indexAt = new Map(instructions.map((item, index) => [item.offset, index]));
  const at = (offset: number) => {
    if (offset === code.length) return instructions.length;
    const index = indexAt.get(offset); if (index === undefined) throw new Error('HUD ABC exception target is not an instruction'); return index;
  };
  return exceptions.map(item => [at(item.from), at(item.to), at(item.target), item.type ? nameAt(pool, item.type) : '', item.name ? nameAt(pool, item.name) : '']);
}

export function hudMethodFingerprint(code: Buffer, info: MethodInfo, body: MethodBody, pool: Pool,
  trait: { kind: number; name: string }) {
  const signature = JSON.stringify({ params: info.params.map(index => index ? nameAt(pool, index) : '*'),
    returns: info.returns ? nameAt(pool, info.returns) : '*', flags: info.flags,
    traitKind: trait.kind, traitName: trait.name,
    localCount: body.localCount, initScope: body.initScope, maxScope: body.maxScope, maxStack: body.maxStack,
    optional: info.optional.map(item => optionalConstant(pool, item)),
    paramNames: info.paramNames.map(index => stringAt(pool, index)),
    instructions: canonicalAvm2Instructions(code, pool), exceptions: canonicalExceptions(body.exceptions, code, pool) });
  return createHash('sha256').update(signature).digest('hex');
}

export function inspectHudAbc(payload: Buffer) {
  const item = abcFromDoAbc(payload);
  const parsed = readAbc(item.abc);
  const bodyFingerprints: Record<string, string> = {};
  for (const name of ['updateIcons', 'hideMenu']) {
    const index = parsed.methods.get(name);
    if (index === undefined) throw new Error(`HUD FunctionBarView.${name} missing`);
    const info = parsed.methodInfos[index], body = parsed.bodyByMethod.get(index);
    if (!info || !body) throw new Error(`HUD FunctionBarView.${name} method body missing`);
    const traitKind = parsed.targetTraitKinds.get(name), traitName = parsed.targetTraitNames.get(name);
    if (traitKind !== 1 || !traitName || !traitName.startsWith('["qname",')) throw new Error(`HUD FunctionBarView.${name} is not a QName method trait`);
    bodyFingerprints[name] = hudMethodFingerprint(body.code, info, body, parsed.pool, { kind: traitKind, name: traitName });
  }
  return { item, parsed, bodyFingerprints };
}

function serializeBody(body: MethodBody) {
  return Buffer.concat([writeU30(body.method), writeU30(body.maxStack), writeU30(body.localCount),
    writeU30(body.initScope), writeU30(body.maxScope), writeU30(body.code.length), body.code,
    body.exceptionBytes, body.traitBytes]);
}
function serializeAbc(abc: Abc) {
  if (abc.bodies.length > MAX_POOL) throw new Error('HUD ABC method body limit exceeded');
  return Buffer.concat([abc.versionBytes, poolBytes(abc.pool), abc.sourceTail, writeU30(abc.bodies.length), ...abc.bodies.map(serializeBody)]);
}

function replaceAbc(payload: Buffer, abc: Abc) {
  const info = abcFromDoAbc(payload);
  return Buffer.concat([info.flags, Buffer.from(info.name, 'utf8'), Buffer.from([0]), serializeAbc(abc)]);
}

export type HudRegion = 'br' | 'cn';
// BR 9.43 and CN 11.17 originals verified against the shipped assist manifest.
const BASELINE_METHOD_FINGERPRINTS: Record<HudRegion, Record<string, string>> = {
  br: {
    updateIcons: 'abce2f8adf365495bb63b8eb6ca4adc3e1ceecbfd03f9128d48b4a9626cf23ed',
    hideMenu: 'dd98200976ef6126e44b783e9ac382547da37e32515c2f06200d1b5c238240c6'
  },
  cn: {
    updateIcons: 'e49dfbb981b0c8d1204bea511d762343ffd17f210cee446a551408e581c5bc37',
    hideMenu: '03562d15aa2dcacdc0a698a53dc2b08dc809664b02a69a43b2b015d4f8f9afd9'
  }
};

function symbolFingerprint(symbols: Array<{ id: number; name: string }>) {
  const canonical = [...symbols].sort((left, right) => left.id - right.id || left.name.localeCompare(right.name));
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}
const BASELINE_SYMBOL_FINGERPRINTS: Record<HudRegion, string> = {
  br: '525faaddebdffb4440a236e87c76387c8c4323140714f3cd6737fce45966682f',
  cn: 'd8d0467f26bbe15c57f12c80724a1673fc076fb4a7e3b2aae7e28340c7543708'
};

function injectHudMethods(payload: Buffer, region: HudRegion) {
  const { item, parsed, bodyFingerprints } = inspectHudAbc(payload);
  if (parsed.targetClassIndex < 0) throw new Error('FunctionBarView class missing');
  for (const name of ['updateIcons', 'hideMenu']) {
    if (bodyFingerprints[name] !== BASELINE_METHOD_FINGERPRINTS[region][name]) throw new Error(`HUD compatibility signature mismatch: ${name} (${bodyFingerprints[name]})`);
  }
  const assistantQName = pushQName(parsed.pool, 'narutoos.daily', 'DailyAssistant');
  const entryMethodQName = pushQName(parsed.pool, '', region === 'br' ? 'installBR' : 'install');
  const hideMethodQName = pushQName(parsed.pool, '', 'hide');
  for (const name of ['updateIcons', 'hideMenu']) {
    const methodIndex = parsed.methods.get(name);
    if (methodIndex === undefined) throw new Error(`FunctionBarView.${name} method missing`);
    const info = parsed.methodInfos[methodIndex], body = parsed.bodyByMethod.get(methodIndex);
    if (!info || !body) throw new Error(`FunctionBarView.${name} body missing`);
    if (body.exceptions.length || body.code[body.code.length - 1] !== 0x47 || body.localCount < (name === 'updateIcons' ? 12 : 1)) {
      throw new Error(`FunctionBarView.${name} structure unsupported`);
    }
    const suffix = name === 'updateIcons'
      ? Buffer.concat([Buffer.from([0x60]), writeU30(assistantQName), Buffer.from([0xd0, 0x62, 0x0a, 0x62, 0x0b, 0x4f]), writeU30(entryMethodQName), writeU30(3)])
      : Buffer.concat([Buffer.from([0x60]), writeU30(assistantQName), Buffer.from([0xd0, 0x4f]), writeU30(hideMethodQName), writeU30(1)]);
    body.code = Buffer.concat([body.code.subarray(0, body.code.length - 1), suffix, body.code.subarray(body.code.length - 1)]);
    body.maxStack = Math.max(body.maxStack, name === 'updateIcons' ? 4 : 2);
  }
  return replaceAbc(payload, parsed);
}

const CHARACTER_TAG_CODES = new Set([2, 6, 7, 10, 11, 13, 14, 20, 21, 22, 32, 33, 34, 35, 36, 37, 39, 46,
  48, 55, 56, 60, 62, 73, 75, 78, 83, 84, 87, 90, 91, 93, 94, 95]);
function swfSymbolClass(tags: SwfTag[]) { return tags.filter(tag => tag.code === 76); }
function nextCharacterId(tags: SwfTag[]) {
  const occupied = new Set<number>();
  for (const tag of tags) if (CHARACTER_TAG_CODES.has(tag.code) && tag.payload.length >= 2) occupied.add(tag.payload.readUInt16LE(0));
  let id = 1;
  while (occupied.has(id) && id < 0xffff) id++;
  if (id >= 0xffff) throw new Error('HUD character ID space exhausted');
  return id;
}
function serializeSymbolClass(entries: Array<{ id: number; name: string }>) {
  if (entries.length > 0xffff) throw new Error('HUD SymbolClass entry limit');
  const names = new Set<string>(), ids = new Set<number>();
  const chunks: Buffer[] = [];
  for (const item of entries) {
    if (!Number.isInteger(item.id) || item.id < 0 || item.id > 0xffff || !item.name || item.name.includes('\0') || names.has(item.name) || ids.has(item.id)) {
      throw new Error('HUD SymbolClass duplicate or invalid entry');
    }
    names.add(item.name); ids.add(item.id);
    const id = Buffer.allocUnsafe(2); id.writeUInt16LE(item.id);
    chunks.push(id, Buffer.from(item.name, 'utf8'), Buffer.from([0]));
  }
  const count = Buffer.allocUnsafe(2); count.writeUInt16LE(entries.length);
  return Buffer.concat([count, ...chunks]);
}

function modifyPortrait(tag: SwfTag, id: number) {
  if ((tag.code !== 21 && tag.code !== 35) || tag.payload.length < 2) throw new Error('Unsupported daily portrait tag');
  const payload = Buffer.from(tag.payload); payload.writeUInt16LE(id, 0); return { code: tag.code, payload };
}

export function adaptHudSwf(original: Buffer, helper: DailyRuntime, region: HudRegion) {
  if (!['br', 'cn'].includes(region)) throw new Error('HUD region invalid');
  const hud = parseHudSwf(original);
  const allClasses = new Set<string>();
  const targetTags = hud.tags.map((tag, index) => ({ tag, index })).filter(item => item.tag.code === 82)
    .filter(item => {
      const info = abcFromDoAbc(item.tag.payload);
      const parsed = readAbc(info.abc);
      for (const name of parsed.definedClasses) allClasses.add(name);
      return parsed.definedClasses.has(HUD_CLASS_ID);
    });
  if (targetTags.length !== 1) throw new Error('FunctionBarView DoABC tag missing or duplicated');
  const target = targetTags[0];
  if (allClasses.has(DAILY_ASSISTANT_ID)) throw new Error('Daily HUD assistant already installed');
  const helperClasses = new Set<string>(), helperTagNames = new Set<string>();
  for (const tag of helper.tags) {
    const info = abcFromDoAbc(tag.payload);
    if (helperTagNames.has(info.name)) throw new Error('Duplicate daily HUD helper tag name');
    helperTagNames.add(info.name);
  }
  for (const className of helper.classes) {
    if (helperClasses.has(className) || allClasses.has(className)) throw new Error(`HUD helper class collision: ${className}`);
    helperClasses.add(className);
  }
  const newImageId = nextCharacterId(hud.tags);
  if (hud.tags.some(tag => tag.code === 57 || tag.code === 71)) throw new Error('HUD import-assets tags are unsupported');
  const symbolTags = swfSymbolClass(hud.tags);
  if (symbolTags.length !== 1) throw new Error('Original HUD SymbolClass missing or duplicated');
  const symbols = parseSymbolClass(symbolTags[0].payload);
  const symbolIds = new Set<number>(), symbolNames = new Set<string>();
  const characterIds = new Set<number>();
  for (const tag of hud.tags) if (CHARACTER_TAG_CODES.has(tag.code) && tag.payload.length >= 2) characterIds.add(tag.payload.readUInt16LE(0));
  for (const symbol of symbols) {
    if (symbolIds.has(symbol.id) || symbolNames.has(symbol.name) || (symbol.id !== 0 && !characterIds.has(symbol.id))) {
      throw new Error('HUD SymbolClass mapping is invalid');
    }
    symbolIds.add(symbol.id); symbolNames.add(symbol.name);
  }
  const symbolDigest = symbolFingerprint(symbols);
  if (symbolDigest !== BASELINE_SYMBOL_FINGERPRINTS[region]) throw new Error(`HUD compatibility signature mismatch: SymbolClass (${symbolDigest})`);
  if (symbols.some(symbol => symbol.name === helper.portraitClass)) throw new Error('Daily HUD portrait symbol collision');
  const updatedSymbols = [...symbols, { id: newImageId, name: helper.portraitClass }];
  const modifiedPayload = injectHudMethods(target.tag.payload, region);
  const outputTags = [...hud.tags];
  outputTags[target.index] = { code: 82, payload: modifiedPayload };
  outputTags.splice(target.index, 0, ...helper.tags);
  const imageIndex = outputTags.findIndex(tag => tag.code === 76);
  if (imageIndex < 0) throw new Error('HUD SymbolClass output tag missing');
  outputTags.splice(imageIndex, 0, modifyPortrait(helper.portrait, newImageId));
  outputTags[imageIndex + 1] = { code: 76, payload: serializeSymbolClass(updatedSymbols) };
  const output = serializeHudSwf({ ...hud, tags: outputTags });
  const check = parseHudSwf(output);
  const outputSymbols = parseSymbolClass(swfSymbolClass(check.tags)[0].payload);
  if (JSON.stringify(outputSymbols.slice(0, -1)) !== JSON.stringify(symbols) || outputSymbols[outputSymbols.length - 1]?.id !== newImageId ||
      outputSymbols[outputSymbols.length - 1]?.name !== helper.portraitClass) throw new Error('HUD SymbolClass output verification failed');
  const helperOffset = target.index;
  const copiedHelpers = check.tags.slice(helperOffset, helperOffset + helper.tags.length);
  if (copiedHelpers.length !== helper.tags.length || copiedHelpers.some((tag, index) =>
    tag.code !== helper.tags[index].code || !tag.payload.equals(helper.tags[index].payload))) {
    throw new Error('HUD helper output bytes changed during serialization');
  }
  const outputTarget = check.tags[helperOffset + helper.tags.length];
  if (!outputTarget || outputTarget.code !== 82) throw new Error('HUD FunctionBarView output tag missing');
  const portraitSymbols = parseSymbolClass(swfSymbolClass(check.tags)[0].payload).filter(item => item.name === helper.portraitClass);
  if (portraitSymbols.length !== 1) throw new Error('HUD adapter portrait verification failed');
  const outputAbc = inspectHudAbc(outputTarget.payload).parsed;
  for (const name of ['updateIcons', 'hideMenu']) {
    const index = outputAbc.methods.get(name), body = index === undefined ? undefined : outputAbc.bodyByMethod.get(index);
    if (!body || body.code[body.code.length - 1] !== 0x47 || body.exceptions.length) throw new Error('HUD adapter method verification failed');
  }
  return output;
}
