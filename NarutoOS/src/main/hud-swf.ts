import { createInflate, deflateSync } from 'zlib';
import { LZMA } from 'lzma/src/lzma-d.js';

export const HUD_SWF_LIMITS = { inputBytes: 4 * 1024 * 1024, outputBytes: 4 * 1024 * 1024,
  dictionaryBytes: 8 * 1024 * 1024, tags: 20_000 } as const;

export type SwfTag = { code: number; payload: Buffer };
export type ParsedSwf = { version: number; frameHeader: Buffer; tags: SwfTag[] };

function u30(value: number): Buffer {
  if (!Number.isSafeInteger(value) || value < 0 || value > 0x3fffffff) throw new Error('HUD SWF U30 out of range');
  const out: number[] = [];
  do {
    let byte = value & 0x7f;
    value >>>= 7;
    if (value) byte |= 0x80;
    out.push(byte);
  } while (value);
  return Buffer.from(out);
}

async function inflateBounded(data: Buffer, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const stream = createInflate();
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      stream.destroy();
      reject(error);
    };
    stream.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) return fail(new Error('HUD SWF inflate limit exceeded'));
      chunks.push(chunk);
    });
    stream.once('error', fail);
    stream.once('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks, size));
    });
    stream.end(data);
  });
}

export async function inflateHudSwf(input: Buffer): Promise<Buffer> {
  if (input.length < 8 || input.length > HUD_SWF_LIMITS.inputBytes) throw new Error('HUD SWF input size invalid');
  const signature = input.subarray(0, 3).toString('latin1');
  const version = input[3];
  const declared = input.readUInt32LE(4);
  // A usable SWF needs the 8-byte envelope, RECT, frame header and End tag.
  // Reject zero-length LZMA output: LZMA-alone treats zero as unknown size.
  if (declared < 15 || declared > HUD_SWF_LIMITS.outputBytes) throw new Error('HUD SWF declared length invalid');
  if (signature === 'FWS') {
    if (input.length !== declared) throw new Error('HUD FWS length mismatch');
    return Buffer.from(input);
  }
  if (signature === 'CWS') {
    const body = await inflateBounded(input.subarray(8), declared - 8);
    if (body.length !== declared - 8) throw new Error('HUD CWS length mismatch');
    const output = Buffer.allocUnsafe(declared);
    Buffer.from('FWS', 'latin1').copy(output, 0);
    output[3] = version;
    output.writeUInt32LE(declared, 4);
    body.copy(output, 8);
    return output;
  }
  if (signature !== 'ZWS' || input.length < 17) throw new Error('Unsupported HUD SWF compression');
  if (input.readUInt32LE(8) !== input.length - 17) throw new Error('HUD ZWS compressed length mismatch');
  const expected = declared - 8;
  const properties = input.subarray(12, 17);
  const propertyByte = properties[0];
  if (propertyByte >= 9 * 5 * 5) throw new Error('HUD LZMA properties invalid');
  const dictionary = properties.readUInt32LE(1);
  if (dictionary < 1 || dictionary > HUD_SWF_LIMITS.dictionaryBytes) throw new Error('HUD LZMA dictionary limit exceeded');
  const aloneLength = Buffer.alloc(8);
  aloneLength.writeUInt32LE(expected, 0);
  const alone = Buffer.concat([properties, aloneLength, input.subarray(17)]);
  const decoded = LZMA.decompress(alone);
  const body = typeof decoded === 'string' ? Buffer.from(decoded, 'utf8') : Buffer.from(decoded);
  if (body.length !== expected) throw new Error('HUD LZMA output length mismatch');
  const output = Buffer.allocUnsafe(declared);
  Buffer.from('FWS', 'latin1').copy(output, 0);
  output[3] = version;
  output.writeUInt32LE(declared, 4);
  body.copy(output, 8);
  return output;
}

function tagBuffer(tag: SwfTag): Buffer {
  const { code, payload } = tag;
  if (!Number.isInteger(code) || code < 0 || code > 1023) throw new Error('HUD SWF tag code invalid');
  if (payload.length < 63) {
    const header = Buffer.allocUnsafe(2);
    header.writeUInt16LE((code << 6) | payload.length, 0);
    return Buffer.concat([header, payload]);
  }
  const header = Buffer.allocUnsafe(6);
  header.writeUInt16LE((code << 6) | 63, 0);
  header.writeUInt32LE(payload.length, 2);
  return Buffer.concat([header, payload]);
}

export function parseHudSwf(input: Buffer): ParsedSwf {
  if (input.length < 13 || input.subarray(0, 3).toString('latin1') !== 'FWS' || input.readUInt32LE(4) !== input.length) {
    throw new Error('Invalid HUD FWS envelope');
  }
  const rectBits = input[8] >>> 3;
  const rectBytes = Math.ceil((5 + rectBits * 4) / 8);
  const frameStart = 8 + rectBytes;
  if (frameStart + 4 > input.length) throw new Error('Truncated HUD frame header');
  const frameHeader = Buffer.from(input.subarray(8, frameStart + 4));
  const tags: SwfTag[] = [];
  let offset = frameStart + 4;
  let ended = false;
  while (offset < input.length) {
    if (tags.length >= HUD_SWF_LIMITS.tags || offset + 2 > input.length) throw new Error('HUD SWF tag limit or truncation');
    const packed = input.readUInt16LE(offset); offset += 2;
    const code = packed >>> 6;
    let length = packed & 0x3f;
    if (length === 0x3f) {
      if (offset + 4 > input.length) throw new Error('Truncated HUD SWF long tag');
      length = input.readUInt32LE(offset); offset += 4;
    }
    if (length > input.length - offset) throw new Error('Truncated HUD SWF tag payload');
    const payload = Buffer.from(input.subarray(offset, offset + length)); offset += length;
    tags.push({ code, payload });
    if (code === 0) { ended = true; break; }
  }
  if (!ended || offset !== input.length || tags[tags.length - 1].payload.length !== 0) throw new Error('HUD SWF end tag invalid');
  return { version: input[3], frameHeader, tags };
}

export function serializeHudSwf(swf: ParsedSwf): Buffer {
  const encodedTags = swf.tags.map(tagBuffer);
  const bodyLength = swf.frameHeader.length + encodedTags.reduce((total, tag) => total + tag.length, 0);
  const length = 8 + bodyLength;
  if (length > HUD_SWF_LIMITS.outputBytes) throw new Error('HUD SWF output limit exceeded');
  const header = Buffer.allocUnsafe(8);
  Buffer.from('FWS', 'latin1').copy(header, 0);
  header[3] = swf.version;
  header.writeUInt32LE(length, 4);
  return Buffer.concat([header, swf.frameHeader, ...encodedTags], length);
}

export function compressHudSwf(fws: Buffer): Buffer {
  if (fws.subarray(0, 3).toString('latin1') !== 'FWS' || fws.length < 8) throw new Error('Invalid HUD FWS output');
  const compressed = deflateSync(fws.subarray(8));
  const output = Buffer.from(fws);
  Buffer.from('CWS', 'latin1').copy(output, 0);
  compressed.copy(output, 8);
  return Buffer.concat([output.subarray(0, 8), compressed]);
}

export function writeU30(value: number) { return u30(value); }
