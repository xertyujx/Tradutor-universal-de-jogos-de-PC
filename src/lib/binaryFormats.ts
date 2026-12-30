import {
  encodeString,
  extractPlaceholders,
  stripDiacritics,
  type ExtractedString,
  type SupportedEncoding,
} from './binEngine';

export type StructuredBinaryKind = 'cosmosdb' | 'locres' | 'msbt' | 'bmg' | 'fmg';

export interface BinaryFormatEntry extends ExtractedString {
  keyLabel: string;
  binaryMeta?: {
    entryIndex: number;
    originalTextOffset?: number;
    namespace?: string;
    key?: string;
    sourceHash?: number;
    sectionOffset?: number;
    flags?: number;
    msbtLabel?: string;
    rawPrefix?: string;
  };
}

export interface BinaryFormatParseResult {
  kind: StructuredBinaryKind;
  entries: BinaryFormatEntry[];
  rebuild: (
    originalData: Uint8Array,
    entries: BinaryFormatEntry[],
    stripAccents: boolean
  ) => Uint8Array;
}

const utf8Decoder = new TextDecoder('utf-8', { fatal: false });
const utf8Encoder = new TextEncoder();
const utf16leDecoder = new TextDecoder('utf-16le', { fatal: false });
const utf16beDecoder = new TextDecoder('utf-16be', { fatal: false });
const latin1Decoder = new TextDecoder('windows-1252', { fatal: false });

function encodeUtf16Le(text: string): Uint8Array {
  const out = new Uint8Array(text.length * 2);
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    out[i * 2] = code & 0xff;
    out[i * 2 + 1] = (code >> 8) & 0xff;
  }
  return out;
}

function encodeUtf16Be(text: string): Uint8Array {
  const out = new Uint8Array(text.length * 2);
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    out[i * 2] = (code >> 8) & 0xff;
    out[i * 2 + 1] = code & 0xff;
  }
  return out;
}

function readNullTerminatedUtf8(data: Uint8Array, start: number, maxEnd: number): string {
  let end = start;
  while (end < maxEnd && data[end] !== 0) end++;
  return utf8Decoder.decode(data.subarray(start, end));
}

function readNullTerminatedUtf16Le(data: Uint8Array, start: number, maxEnd: number): string {
  let end = start;
  while (end + 1 < maxEnd && (data[end] !== 0 || data[end + 1] !== 0)) end += 2;
  return utf16leDecoder.decode(data.subarray(start, end));
}

function readNullTerminatedUtf16Be(data: Uint8Array, start: number, maxEnd: number): string {
  let end = start;
  while (end + 1 < maxEnd && (data[end] !== 0 || data[end + 1] !== 0)) end += 2;
  return utf16beDecoder.decode(data.subarray(start, end));
}

function readAscii(data: Uint8Array, start: number, length: number): string {
  let s = '';
  for (let i = 0; i < length && start + i < data.length; i++) {
    s += String.fromCharCode(data[start + i]);
  }
  return s;
}

function concatUint8(chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

function alignTo(size: number, alignment: number): number {
  const rem = size % alignment;
  return rem === 0 ? size : size + (alignment - rem);
}

function makeBinaryEntry(
  id: string,
  index: number,
  keyLabel: string,
  original: string,
  encoding: SupportedEncoding,
  byteLength: number,
  terminatorLength: number,
  binaryMeta: BinaryFormatEntry['binaryMeta']
): BinaryFormatEntry {
  return {
    id,
    offset: index,
    byteLength,
    terminatorLength,
    nullTerminated: terminatorLength > 0,
    encoding,
    original,
    translation: '',
    placeholders: extractPlaceholders(original),
    score: 90,
    keyLabel,
    binaryMeta,
  };
}

// =========================================================================
// 1. CosmosTextDB (28-byte header, 32-byte entry table, 3 UTF-8 pools + UTF-16LE pool)
// =========================================================================
export function isCosmosTextDB(data: Uint8Array): boolean {
  if (data.length < 64) return false;
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const version = dv.getUint32(0, true);
  const count = dv.getUint32(4, true);
  const tableOff = dv.getUint32(8, true);
  const p0 = dv.getUint32(12, true);
  const p1 = dv.getUint32(16, true);
  const p2 = dv.getUint32(20, true);
  const p3 = dv.getUint32(24, true);

  if (version !== 1 || tableOff !== 28) return false;
  if (count === 0 || count > 200000) return false;
  if (p0 !== tableOff + count * 32) return false;
  if (!(p0 < p1 && p1 <= p2 && p2 <= p3 && p3 < data.length)) return false;

  // Validate first few entries fit inside pools
  const check = Math.min(count, 8);
  for (let i = 0; i < check; i++) {
    const base = tableOff + i * 32;
    const o0 = dv.getUint32(base, true);
    const o1 = dv.getUint32(base + 4, true);
    const o2 = dv.getUint32(base + 8, true);
    const o3 = dv.getUint32(base + 12, true);
    if (p0 + o0 >= p1 || p1 + o1 >= p2 || p2 + o2 >= p3 || p3 + o3 + 2 > data.length) {
      return false;
    }
  }
  return true;
}

function parseCosmosTextDB(data: Uint8Array): BinaryFormatParseResult {
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const count = dv.getUint32(4, true);
  const tableOff = dv.getUint32(8, true);
  const p0 = dv.getUint32(12, true);
  const p1 = dv.getUint32(16, true);
  const p2 = dv.getUint32(20, true);
  const p3 = dv.getUint32(24, true);

  const entries: BinaryFormatEntry[] = [];
  for (let i = 0; i < count; i++) {
    const base = tableOff + i * 32;
    const keyOff = dv.getUint32(base, true);
    const voiceOff = dv.getUint32(base + 4, true);
    const charOff = dv.getUint32(base + 8, true);
    const textOff = dv.getUint32(base + 12, true);

    const key = readNullTerminatedUtf8(data, p0 + keyOff, p1);
    const voice = readNullTerminatedUtf8(data, p1 + voiceOff, p2);
    const speaker = readNullTerminatedUtf8(data, p2 + charOff, p3);
    const text = readNullTerminatedUtf16Le(data, p3 + textOff, data.length);

    if (!text.trim()) continue;

    const labelParts = [key || `#${i + 1}`];
    if (speaker) labelParts.push(`[${speaker}]`);
    else if (voice) labelParts.push(`[${voice}]`);

    entries.push(
      makeBinaryEntry(
        `cosmos:${i}`,
        i,
        labelParts.join(' '),
        text,
        'utf16le',
        text.length * 2,
        2,
        {
          entryIndex: i,
          originalTextOffset: textOff,
          key,
          namespace: speaker || voice || undefined,
        }
      )
    );
  }

  return {
    kind: 'cosmosdb',
    entries,
    rebuild: (orig, editedEntries, stripAccents) => {
      const origDv = new DataView(orig.buffer, orig.byteOffset, orig.byteLength);
      const totalCount = origDv.getUint32(4, true);
      const origTableOff = origDv.getUint32(8, true);
      const origP3 = origDv.getUint32(24, true);

      // Map entry index -> replacement string
      const replacements = new Map<number, string>();
      for (const e of editedEntries) {
        if (e.translation && e.translation !== e.original && e.binaryMeta) {
          const val = stripAccents ? stripDiacritics(e.translation) : e.translation;
          replacements.set(e.binaryMeta.entryIndex, val);
        }
      }

      if (replacements.size === 0) {
        const copy = new Uint8Array(orig.length);
        copy.set(orig);
        return copy;
      }

      // Copy header + table + pools p0/p1/p2 untouched
      const prefix = new Uint8Array(origP3);
      prefix.set(orig.subarray(0, origP3));
      const prefixDv = new DataView(prefix.buffer, prefix.byteOffset, prefix.byteLength);

      // Rebuild p3 with UTF-16LE deduplication
      const stringToOff = new Map<string, number>();
      const chunks: Uint8Array[] = [];
      let cursor = 0;

      const addString = (str: string): number => {
        const existing = stringToOff.get(str);
        if (existing !== undefined) return existing;
        const off = cursor;
        stringToOff.set(str, off);
        const encoded = encodeUtf16Le(str);
        chunks.push(encoded);
        chunks.push(new Uint8Array(2)); // UTF-16LE null terminator
        cursor += encoded.length + 2;
        return off;
      };

      for (let i = 0; i < totalCount; i++) {
        const base = origTableOff + i * 32;
        const oldTextOff = origDv.getUint32(base + 12, true);
        const finalStr = replacements.has(i)
          ? replacements.get(i)!
          : readNullTerminatedUtf16Le(orig, origP3 + oldTextOff, orig.length);
        const newOff = addString(finalStr);
        prefixDv.setUint32(base + 12, newOff, true);
      }

      const pool3 = concatUint8(chunks);
      return concatUint8([prefix, pool3]);
    },
  };
}

// =========================================================================
// 2. Unreal Engine .locres (Legacy / Compact / Optimized / CityHash64 UTF-16)
// =========================================================================
const LOCRES_MAGIC = new Uint8Array([
  0x0e, 0x14, 0x74, 0x75, 0x67, 0x4a, 0x03, 0xfc,
  0x4a, 0x15, 0x90, 0x9d, 0xc3, 0x37, 0x7f, 0x1b,
]);

export function isUnrealLocres(data: Uint8Array): boolean {
  if (data.length < 25) return false;
  for (let i = 0; i < 16; i++) {
    if (data[i] !== LOCRES_MAGIC[i]) return false;
  }
  return true;
}

class BinReader {
  view: DataView;
  bytes: Uint8Array;
  pos = 0;

  constructor(data: Uint8Array, pos = 0) {
    this.bytes = data;
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    this.pos = pos;
  }

  readU8(): number {
    return this.bytes[this.pos++];
  }
  readU32(): number {
    const v = this.view.getUint32(this.pos, true);
    this.pos += 4;
    return v;
  }
  readI32(): number {
    const v = this.view.getInt32(this.pos, true);
    this.pos += 4;
    return v;
  }
  readFString(): { text: string; isUtf16: boolean } {
    if (this.pos + 4 > this.bytes.length) throw new Error('LocRes FString out of bounds');
    const len = this.readI32();
    if (len === 0) return { text: '', isUtf16: false };
    if (len > 0) {
      if (len > 1000000 || this.pos + len > this.bytes.length) {
        throw new Error('LocRes UTF-8 FString out of bounds');
      }
      const slice = this.bytes.subarray(this.pos, this.pos + len);
      this.pos += len;
      const trimmed = len > 0 && slice[len - 1] === 0 ? slice.subarray(0, len - 1) : slice;
      return { text: utf8Decoder.decode(trimmed), isUtf16: false };
    } else {
      const charCount = -len;
      const byteLen = charCount * 2;
      if (charCount > 500000 || this.pos + byteLen > this.bytes.length) {
        throw new Error('LocRes UTF-16 FString out of bounds');
      }
      const slice = this.bytes.subarray(this.pos, this.pos + byteLen);
      this.pos += byteLen;
      const trimmed = charCount > 0 ? slice.subarray(0, (charCount - 1) * 2) : slice;
      return { text: utf16leDecoder.decode(trimmed), isUtf16: true };
    }
  }
}

function writeFString(text: string): Uint8Array {
  if (text.length === 0) {
    const b = new Uint8Array(4);
    return b;
  }
  // Check if pure ASCII (fits compactly with positive length)
  let asciiOnly = true;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) > 0x7f) {
      asciiOnly = false;
      break;
    }
  }
  if (asciiOnly) {
    const strBytes = utf8Encoder.encode(text);
    const out = new Uint8Array(4 + strBytes.length + 1);
    new DataView(out.buffer).setInt32(0, strBytes.length + 1, true);
    out.set(strBytes, 4);
    return out;
  }
  const strBytes = encodeUtf16Le(text);
  const charCount = text.length + 1;
  const out = new Uint8Array(4 + strBytes.length + 2);
  new DataView(out.buffer).setInt32(0, -charCount, true);
  out.set(strBytes, 4);
  return out;
}

function parseUnrealLocres(data: Uint8Array): BinaryFormatParseResult | null {
  try {
    const reader = new BinReader(data, 16);
    const version = reader.readU8();
    if (version > 3) return null;

    const strArrayOffsetLo = reader.readU32();
    const strArrayOffsetHi = reader.readU32();
    if (strArrayOffsetHi !== 0) return null; // >4GB not supported in browser
    const strArrayOffset = strArrayOffsetLo;
    if (strArrayOffset >= data.length) return null;

    // Parse localized string array
    const strReader = new BinReader(data, strArrayOffset);
    const strCount = strReader.readU32();
    if (strCount > 500000) return null;
    const stringTable: Array<{ text: string; isUtf16: boolean; refCount?: number }> = [];
    for (let i = 0; i < strCount; i++) {
      const fstr = strReader.readFString();
      let refCount: number | undefined;
      if (version >= 2) {
        refCount = strReader.readU32();
      }
      stringTable.push({ ...fstr, refCount });
    }

    // Map stringIndex -> best label from namespace/key table (best-effort so odd headers never break stringTable)
    const indexLabels = new Map<number, string>();
    try {
      if (version >= 2 && reader.pos + 4 <= strArrayOffset) {
        reader.readU32(); // entriesCount
      }
      if (reader.pos + 4 <= strArrayOffset) {
        const nsCount = reader.readU32();
        for (let n = 0; n < nsCount && reader.pos + 4 <= strArrayOffset; n++) {
          if (version >= 2) reader.readU32(); // namespace hash
          const nsName = reader.readFString().text;
          if (reader.pos + 4 > strArrayOffset) break;
          const keyCount = reader.readU32();
          for (let k = 0; k < keyCount && reader.pos + 12 <= strArrayOffset; k++) {
            if (version >= 2) reader.readU32(); // key hash
            const keyName = reader.readFString().text;
            if (reader.pos + 8 > strArrayOffset) break;
            reader.readU32(); // sourceStringHash
            const strIndex = reader.readI32();
            if (strIndex >= 0 && strIndex < strCount && !indexLabels.has(strIndex)) {
              indexLabels.set(strIndex, nsName ? `${nsName}::${keyName}` : keyName);
            }
          }
        }
      }
    } catch {
      // Keep parsed stringTable intact with fallback String # labels
    }

    const entries: BinaryFormatEntry[] = [];
    for (let i = 0; i < stringTable.length; i++) {
      const item = stringTable[i];
      if (!item.text.trim()) continue;
      const label = indexLabels.get(i) || `String #${i + 1}`;
      entries.push(
        makeBinaryEntry(
          `locres:${i}`,
          i,
          label,
          item.text,
          item.isUtf16 ? 'utf16le' : 'utf8',
          item.isUtf16 ? item.text.length * 2 : utf8Encoder.encode(item.text).length,
          item.isUtf16 ? 2 : 1,
          { entryIndex: i, key: label }
        )
      );
    }

    return {
      kind: 'locres',
      entries,
      rebuild: (orig, editedEntries, stripAccents) => {
        const replacements = new Map<number, string>();
        for (const e of editedEntries) {
          if (e.translation && e.translation !== e.original && e.binaryMeta) {
            replacements.set(
              e.binaryMeta.entryIndex,
              stripAccents ? stripDiacritics(e.translation) : e.translation
            );
          }
        }
        if (replacements.size === 0) {
          const copy = new Uint8Array(orig.length);
          copy.set(orig);
          return copy;
        }

        // Header + namespace/key lookup section stay identical byte-for-byte
        // because strArrayOffset doesn't change!
        const prefix = new Uint8Array(strArrayOffset);
        prefix.set(orig.subarray(0, strArrayOffset));

        const chunks: Uint8Array[] = [];
        const countBuf = new Uint8Array(4);
        new DataView(countBuf.buffer).setUint32(0, stringTable.length, true);
        chunks.push(countBuf);

        for (let i = 0; i < stringTable.length; i++) {
          const text = replacements.has(i) ? replacements.get(i)! : stringTable[i].text;
          chunks.push(writeFString(text));
          if (version >= 2) {
            const rc = new Uint8Array(4);
            new DataView(rc.buffer).setUint32(0, stringTable[i].refCount ?? 1, true);
            chunks.push(rc);
          }
        }

        return concatUint8([prefix, ...chunks]);
      },
    };
  } catch {
    return null;
  }
}

// =========================================================================
// 3. Nintendo MSBT (MsgStdBn — Switch / 3DS / Wii U)
// =========================================================================
export function isNintendoMsbt(data: Uint8Array): boolean {
  if (data.length < 32) return false;
  return readAscii(data, 0, 8) === 'MsgStdBn';
}

function parseNintendoMsbt(data: Uint8Array): BinaryFormatParseResult | null {
  try {
    const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const bom = dv.getUint16(8, true);
    const le = bom === 0xfeff;
    const encodingByte = data[12]; // 0 = UTF-8, 1 = UTF-16
    const isUtf16 = encodingByte !== 0;
    const sectionCount = dv.getUint16(14, le);
    const labels = new Map<number, string>();

    interface MsbtSection {
      magic: string;
      headerOff: number;
      dataOff: number;
      dataSize: number;
      nextOff: number;
    }

    const sections: MsbtSection[] = [];
    let pos = 32;
    for (let s = 0; s < sectionCount && pos + 16 <= data.length; s++) {
      const magic = readAscii(data, pos, 4);
      const dataSize = dv.getUint32(pos + 4, le);
      const dataOff = pos + 16;
      const nextOff = alignTo(dataOff + dataSize, 16);
      sections.push({ magic, headerOff: pos, dataOff, dataSize, nextOff });
      pos = nextOff;
    }

    // Parse LBL1 labels if present (bounds-checked)
    const lblSec = sections.find((s) => s.magic === 'LBL1');
    if (lblSec && lblSec.dataOff + 4 <= data.length) {
      const lblEnd = Math.min(data.length, lblSec.dataOff + lblSec.dataSize);
      const groupCount = dv.getUint32(lblSec.dataOff, le);
      for (let g = 0; g < groupCount; g++) {
        const gOff = lblSec.dataOff + 4 + g * 8;
        if (gOff + 8 > lblEnd) break;
        const numLabels = dv.getUint32(gOff, le);
        let cur = lblSec.dataOff + dv.getUint32(gOff + 4, le);
        for (let i = 0; i < numLabels && cur < lblEnd; i++) {
          const nameLen = data[cur++];
          if (cur + nameLen + 4 > lblEnd) break;
          const name = utf8Decoder.decode(data.subarray(cur, cur + nameLen));
          cur += nameLen;
          const idx = dv.getUint32(cur, le);
          cur += 4;
          labels.set(idx, name);
        }
      }
    }

    const txtSec = sections.find((s) => s.magic === 'TXT2');
    if (!txtSec || txtSec.dataOff + 4 > data.length) return null;

    const msgCount = dv.getUint32(txtSec.dataOff, le);
    const offsets: number[] = [];
    for (let i = 0; i < msgCount; i++) {
      const offPos = txtSec.dataOff + 4 + i * 4;
      if (offPos + 4 > data.length) return null;
      offsets.push(dv.getUint32(offPos, le));
    }

    const rawMessages: Uint8Array[] = [];
    const entries: BinaryFormatEntry[] = [];
    for (let i = 0; i < msgCount; i++) {
      const start = txtSec.dataOff + offsets[i];
      const end =
        i + 1 < msgCount
          ? txtSec.dataOff + offsets[i + 1]
          : txtSec.dataOff + txtSec.dataSize;
      if (start >= data.length || end > data.length || end < start) {
        rawMessages.push(new Uint8Array(0));
        continue;
      }
      const slice = data.subarray(start, end);
      rawMessages.push(slice);

      const text = isUtf16
        ? (le ? readNullTerminatedUtf16Le : readNullTerminatedUtf16Be)(data, start, end)
        : readNullTerminatedUtf8(data, start, end);

      // Skip empty or control-code-heavy strings cleanly
      if (!text.trim()) continue;
      const hasControlCodes = /[\x00-\x08\x0e-\x1f]/.test(text);
      const displayText = hasControlCodes ? text.replace(/[\x00-\x08\x0e-\x1f]/g, '') : text;
      if (!displayText.trim()) continue;

      entries.push(
        makeBinaryEntry(
          `msbt:${i}`,
          i,
          labels.get(i) || `MSG_${i + 1}`,
          displayText,
          isUtf16 ? (le ? 'utf16le' : 'utf16be') : 'utf8',
          slice.length,
          isUtf16 ? 2 : 1,
          { entryIndex: i, msbtLabel: labels.get(i) }
        )
      );
    }

    return {
      kind: 'msbt',
      entries,
      rebuild: (orig, editedEntries, stripAccents) => {
        const replacements = new Map<number, string>();
        for (const e of editedEntries) {
          if (e.translation && e.translation !== e.original && e.binaryMeta) {
            replacements.set(
              e.binaryMeta.entryIndex,
              stripAccents ? stripDiacritics(e.translation) : e.translation
            );
          }
        }
        if (replacements.size === 0) {
          const copy = new Uint8Array(orig.length);
          copy.set(orig);
          return copy;
        }

        // Rebuild sections in order, replacing TXT2
        const outSections: Uint8Array[] = [];
        for (const sec of sections) {
          if (sec.magic !== 'TXT2') {
            outSections.push(orig.subarray(sec.headerOff, Math.min(orig.length, sec.nextOff)));
            continue;
          }

          const newMsgChunks: Uint8Array[] = [];
          const newOffsets: number[] = [];
          let dataCursor = 4 + msgCount * 4;
          for (let i = 0; i < msgCount; i++) {
            newOffsets.push(dataCursor);
            let msgBytes: Uint8Array;
            if (replacements.has(i)) {
              const t = replacements.get(i)!;
              if (isUtf16) {
                const enc = le ? encodeUtf16Le(t) : encodeUtf16Be(t);
                msgBytes = concatUint8([enc, new Uint8Array(2)]);
              } else {
                const enc = utf8Encoder.encode(t);
                msgBytes = concatUint8([enc, new Uint8Array(1)]);
              }
            } else {
              msgBytes = rawMessages[i];
            }
            newMsgChunks.push(msgBytes);
            dataCursor += msgBytes.length;
          }

          const header16 = new Uint8Array(16);
          header16.set(orig.subarray(sec.headerOff, sec.headerOff + 16));
          new DataView(header16.buffer).setUint32(4, dataCursor, le);

          const tbl = new Uint8Array(4 + msgCount * 4);
          const tblDv = new DataView(tbl.buffer);
          tblDv.setUint32(0, msgCount, le);
          for (let i = 0; i < msgCount; i++) {
            tblDv.setUint32(4 + i * 4, newOffsets[i], le);
          }

          const rawBody = concatUint8([tbl, ...newMsgChunks]);
          const paddedSize = alignTo(rawBody.length, 16);
          const pad = new Uint8Array(paddedSize - rawBody.length);
          pad.fill(0xab); // Nintendo MSBT standard section padding byte
          outSections.push(concatUint8([header16, rawBody, pad]));
        }

        const fileHeader = new Uint8Array(32);
        fileHeader.set(orig.subarray(0, 32));
        const body = concatUint8(outSections);
        const totalSize = 32 + body.length;
        new DataView(fileHeader.buffer).setUint32(18, totalSize, le);
        return concatUint8([fileHeader, body]);
      },
    };
  } catch {
    return null;
  }
}

// =========================================================================
// 4. Nintendo BMG (MESGbmg1 — GameCube / Wii / DS / Fire Emblem / Mario)
// =========================================================================
export function isNintendoBmg(data: Uint8Array): boolean {
  if (data.length < 32) return false;
  return readAscii(data, 0, 8) === 'MESGbmg1';
}

function parseNintendoBmg(data: Uint8Array): BinaryFormatParseResult | null {
  try {
    const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
    // Detect endianness from section count & header size
    const sizeBE = dv.getUint32(8, false);
    const sizeLE = dv.getUint32(8, true);
    const le = Math.abs(sizeLE - data.length) < Math.abs(sizeBE - data.length);
    const secCount = dv.getUint32(12, le);
    const encCode = data[16]; // 1 = CP1252, 2 = UTF-16, 3 = Shift-JIS, 4 = UTF-8
    const isUtf16 = encCode === 2;
    const isUtf8 = encCode === 4;
    const bmgEntryEncoding: SupportedEncoding = isUtf16
      ? le
        ? 'utf16le'
        : 'utf16be'
      : isUtf8
        ? 'utf8'
        : 'win1252';

    interface BmgSection {
      magic: string;
      headerOff: number;
      size: number;
      nextOff: number;
    }
    const sections: BmgSection[] = [];
    let pos = 32;
    for (let s = 0; s < secCount && pos + 8 <= data.length; s++) {
      const magic = readAscii(data, pos, 4);
      const size = dv.getUint32(pos + 4, le);
      if (size < 8 || pos + size > data.length) break;
      sections.push({ magic, headerOff: pos, size, nextOff: pos + size });
      pos += size;
    }

    const inf = sections.find((s) => s.magic === 'INF1');
    const dat = sections.find((s) => s.magic === 'DAT1');
    if (!inf || !dat) return null;

    const msgCount = dv.getUint16(inf.headerOff + 8, le);
    const infEntrySize = dv.getUint16(inf.headerOff + 10, le);
    const datStart = dat.headerOff + 8;

    const entries: BinaryFormatEntry[] = [];
    const origOffsets: number[] = [];
    for (let i = 0; i < msgCount; i++) {
      const entryOff = inf.headerOff + 16 + i * infEntrySize;
      if (entryOff + 4 > inf.nextOff) break;
      const strOff = dv.getUint32(entryOff, le);
      origOffsets.push(strOff);
      const absStart = datStart + strOff;
      if (absStart >= dat.nextOff) continue;

      let text: string;
      if (isUtf16) {
        text = (le ? readNullTerminatedUtf16Le : readNullTerminatedUtf16Be)(
          data,
          absStart,
          dat.nextOff
        );
      } else if (isUtf8) {
        text = readNullTerminatedUtf8(data, absStart, dat.nextOff);
      } else {
        let end = absStart;
        while (end < dat.nextOff && data[end] !== 0) end++;
        text = latin1Decoder.decode(data.subarray(absStart, end));
      }
      const clean = text.replace(/[\x00-\x08\x0e-\x1f]/g, '');
      if (!clean.trim()) continue;

      entries.push(
        makeBinaryEntry(
          `bmg:${i}`,
          i,
          `BMG_${String(i).padStart(4, '0')}`,
          clean,
          bmgEntryEncoding,
          isUtf16
            ? clean.length * 2
            : isUtf8
              ? utf8Encoder.encode(clean).length
              : clean.length,
          isUtf16 ? 2 : 1,
          { entryIndex: i }
        )
      );
    }

    return {
      kind: 'bmg',
      entries,
      rebuild: (orig, editedEntries, stripAccents) => {
        const replacements = new Map<number, string>();
        for (const e of editedEntries) {
          if (e.translation && e.translation !== e.original && e.binaryMeta) {
            replacements.set(
              e.binaryMeta.entryIndex,
              stripAccents ? stripDiacritics(e.translation) : e.translation
            );
          }
        }
        if (replacements.size === 0) {
          const copy = new Uint8Array(orig.length);
          copy.set(orig);
          return copy;
        }

        // Rebuild DAT1 and update INF1 offsets
        const infCopy = new Uint8Array(inf.size);
        infCopy.set(orig.subarray(inf.headerOff, inf.nextOff));
        const infDv = new DataView(infCopy.buffer);

        const datChunks: Uint8Array[] = [new Uint8Array(isUtf16 ? 2 : 1)]; // leading null
        let datCursor = isUtf16 ? 2 : 1;

        for (let i = 0; i < msgCount; i++) {
          const entryOff = 16 + i * infEntrySize;
          if (entryOff + 4 > infCopy.length) break;
          infDv.setUint32(entryOff, datCursor, le);

          if (replacements.has(i)) {
            const t = replacements.get(i)!;
            const enc = isUtf16
              ? le
                ? encodeUtf16Le(t)
                : encodeUtf16Be(t)
              : isUtf8
                ? utf8Encoder.encode(t)
                : encodeString(t, 'win1252', false).bytes;
            datChunks.push(enc, new Uint8Array(isUtf16 ? 2 : 1));
            datCursor += enc.length + (isUtf16 ? 2 : 1);
          } else {
            const oldOff = origOffsets[i] ?? 0;
            const absStart = datStart + oldOff;
            let absEnd = absStart;
            if (isUtf16) {
              while (absEnd + 1 < dat.nextOff && (orig[absEnd] !== 0 || orig[absEnd + 1] !== 0)) {
                absEnd += 2;
              }
              absEnd = Math.min(dat.nextOff, absEnd + 2);
            } else {
              while (absEnd < dat.nextOff && orig[absEnd] !== 0) absEnd++;
              absEnd = Math.min(dat.nextOff, absEnd + 1);
            }
            const slice = orig.subarray(absStart, absEnd);
            datChunks.push(slice);
            datCursor += slice.length;
          }
        }

        const rawDat = concatUint8(datChunks);
        const datTotalSize = alignTo(8 + rawDat.length, 32);
        const datBuf = new Uint8Array(datTotalSize);
        datBuf.set(orig.subarray(dat.headerOff, dat.headerOff + 4), 0);
        new DataView(datBuf.buffer).setUint32(4, datTotalSize, le);
        datBuf.set(rawDat, 8);

        const outSections: Uint8Array[] = [];
        for (const sec of sections) {
          if (sec.magic === 'INF1') outSections.push(infCopy);
          else if (sec.magic === 'DAT1') outSections.push(datBuf);
          else outSections.push(orig.subarray(sec.headerOff, sec.nextOff));
        }
        const body = concatUint8(outSections);
        const header = new Uint8Array(32);
        header.set(orig.subarray(0, 32));
        new DataView(header.buffer).setUint32(8, 32 + body.length, le);
        return concatUint8([header, body]);
      },
    };
  } catch {
    return null;
  }
}

// =========================================================================
// 5. FromSoftware FMG (Dark Souls / Bloodborne / Elden Ring)
// =========================================================================
export function isFromSoftwareFmg(fileName: string, data: Uint8Array): boolean {
  if (!fileName.toLowerCase().endsWith('.fmg') || data.length < 32) return false;
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const version = data[1];
  const le = data[3] === 0;
  const fileSize = dv.getUint32(4, le);
  return version <= 2 && fileSize === data.length && data[0] === 0 && data[2] === 0;
}

function parseFromSoftwareFmg(data: Uint8Array): BinaryFormatParseResult | null {
  try {
    const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const version = data[1]; // 0 = DeS, 1 = DS1/2, 2 = DS3/BB/ER
    const le = data[3] === 0;
    const isWide = version >= 2;
    const groupCount = dv.getUint32(12, le);
    const stringCount = dv.getUint32(16, le);
    const offsetTableOff = isWide ? Number(dv.getBigUint64(24, le)) : dv.getUint32(20, le);
    if (stringCount === 0 || stringCount > 200000) return null;
    if (offsetTableOff >= data.length) return null;

    const groupsStart = isWide ? 40 : 28;
    const groupSize = isWide ? 16 : 12;
    const idMap = new Map<number, number>();
    for (let g = 0; g < groupCount && groupsStart + (g + 1) * groupSize <= offsetTableOff; g++) {
      const base = groupsStart + g * groupSize;
      const offsetIndex = dv.getUint32(base, le);
      const firstId = dv.getUint32(base + 4, le);
      const lastId = dv.getUint32(base + 8, le);
      for (let id = firstId; id <= lastId && id - firstId < 50000; id++) {
        idMap.set(offsetIndex + (id - firstId), id);
      }
    }

    const ptrSize = isWide ? 8 : 4;
    const offsets: number[] = [];
    const entries: BinaryFormatEntry[] = [];
    for (let i = 0; i < stringCount; i++) {
      const pOff = offsetTableOff + i * ptrSize;
      if (pOff + ptrSize > data.length) break;
      const strOff = isWide ? Number(dv.getBigUint64(pOff, le)) : dv.getUint32(pOff, le);
      offsets.push(strOff);
      if (strOff === 0 || strOff >= data.length) continue;
      const text = (le ? readNullTerminatedUtf16Le : readNullTerminatedUtf16Be)(data, strOff, data.length);
      if (!text.trim()) continue;
      const msgId = idMap.get(i);
      entries.push(
        makeBinaryEntry(
          `fmg:${i}`,
          i,
          msgId !== undefined ? `ID ${msgId}` : `FMG_${i}`,
          text,
          le ? 'utf16le' : 'utf16be',
          text.length * 2,
          2,
          { entryIndex: i }
        )
      );
    }

    return {
      kind: 'fmg',
      entries,
      rebuild: (orig, editedEntries, stripAccents) => {
        const replacements = new Map<number, string>();
        for (const e of editedEntries) {
          if (e.translation && e.translation !== e.original && e.binaryMeta) {
            replacements.set(
              e.binaryMeta.entryIndex,
              stripAccents ? stripDiacritics(e.translation) : e.translation
            );
          }
        }
        if (replacements.size === 0) {
          const copy = new Uint8Array(orig.length);
          copy.set(orig);
          return copy;
        }

        const poolStart = offsetTableOff + stringCount * ptrSize;
        const prefix = new Uint8Array(poolStart);
        prefix.set(orig.subarray(0, poolStart));
        const pDv = new DataView(prefix.buffer);

        const chunks: Uint8Array[] = [];
        let cursor = poolStart;
        for (let i = 0; i < stringCount; i++) {
          const oldOff = offsets[i] ?? 0;
          if ((oldOff === 0 || oldOff >= orig.length) && !replacements.has(i)) continue;
          const text = replacements.has(i)
            ? replacements.get(i)!
            : (le ? readNullTerminatedUtf16Le : readNullTerminatedUtf16Be)(orig, oldOff, orig.length);
          const enc = le ? encodeUtf16Le(text) : encodeUtf16Be(text);
          if (isWide) pDv.setBigUint64(offsetTableOff + i * ptrSize, BigInt(cursor), le);
          else pDv.setUint32(offsetTableOff + i * ptrSize, cursor, le);
          chunks.push(enc, new Uint8Array(2));
          cursor += enc.length + 2;
        }
        pDv.setUint32(4, cursor, le);
        return concatUint8([prefix, ...chunks]);
      },
    };
  } catch {
    return null;
  }
}

// =========================================================================
// Main entry point
// =========================================================================
export function parseStructuredBinaryFormat(
  fileName: string,
  data: Uint8Array
): BinaryFormatParseResult | null {
  if (isCosmosTextDB(data)) return parseCosmosTextDB(data);
  if (isUnrealLocres(data)) return parseUnrealLocres(data);
  if (isNintendoMsbt(data)) return parseNintendoMsbt(data);
  if (isNintendoBmg(data)) return parseNintendoBmg(data);
  if (isFromSoftwareFmg(fileName, data)) return parseFromSoftwareFmg(data);
  return null;
}

export function detectBinaryFormatLabel(fileName: string, data: Uint8Array): string | null {
  if (isCosmosTextDB(data)) return 'CosmosTextDB (Tabela Binária UTF-16LE)';
  if (isUnrealLocres(data)) return 'Unreal Engine .locres (Localização)';
  if (isNintendoMsbt(data)) return 'Nintendo MSBT (MsgStdBn)';
  if (isNintendoBmg(data)) return 'Nintendo BMG (MESGbmg1)';
  if (isFromSoftwareFmg(fileName, data)) return 'FromSoftware FMG (Mensagens)';
  if (
    data.length >= 8 &&
    (readAscii(data, 0, 4) === 'TKEY' || readAscii(data, 4, 4) === 'TKEY')
  ) {
    return 'Rockstar GXT (GTA Text Table)';
  }
  return null;
}

// Keep reference used for latin1 fallback if needed
export { latin1Decoder };
