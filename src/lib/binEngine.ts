export type SupportedEncoding =
  | 'utf8'
  | 'win1252'
  | 'utf16le'
  | 'utf16be'
  | 'shift-jis'
  | 'ascii';

export const ENCODING_LABELS: Record<SupportedEncoding, string> = {
  utf8: 'UTF-8',
  win1252: 'Windows-1252 (Latin-1)',
  utf16le: 'UTF-16 LE',
  utf16be: 'UTF-16 BE',
  'shift-jis': 'Shift-JIS',
  ascii: 'ASCII puro',
};

export interface ExtractedString {
  id: string;
  offset: number;
  byteLength: number; // usable text bytes (excluding null terminator)
  terminatorLength: number; // 0, 1, or 2 bytes
  nullTerminated: boolean;
  encoding: SupportedEncoding;
  original: string;
  translation: string;
  placeholders: string[];
  score: number;
}

export interface FileSignatureInfo {
  name: string;
  category: 'text' | 'binary' | 'archive' | 'compressed' | 'executable' | 'media' | 'engine';
  warning?: string;
  hexPreview: string;
}

export interface FileAnalysis {
  fileName: string;
  fileSize: number;
  fingerprint: string;
  signature: FileSignatureInfo;
  entropy: number;
  entropyLabel: string;
  entropyAdvice: string;
  detectedEncoding: SupportedEncoding;
  printableRatio: number;
}

export interface ExtractOptions {
  encoding: SupportedEncoding;
  minLength: number;
  filterNoise: boolean;
  onlyNullTerminated: boolean;
  maxResults?: number;
}

export interface PatchStats {
  totalTranslated: number;
  appliedExact: number;
  appliedPadded: number;
  truncatedCount: number;
  skippedOverflowCount: number;
  totalBytesChanged: number;
}

const WIN1252_EXTRA: Record<number, number> = {
  0x20ac: 0x80,
  0x201a: 0x82,
  0x0192: 0x83,
  0x201e: 0x84,
  0x2026: 0x85,
  0x2020: 0x86,
  0x2021: 0x87,
  0x02c6: 0x88,
  0x2030: 0x89,
  0x0160: 0x8a,
  0x2039: 0x8b,
  0x0152: 0x8c,
  0x017d: 0x8e,
  0x2018: 0x91,
  0x2019: 0x92,
  0x201c: 0x93,
  0x201d: 0x94,
  0x2022: 0x95,
  0x2013: 0x96,
  0x2014: 0x97,
  0x02dc: 0x98,
  0x2122: 0x99,
  0x0161: 0x9a,
  0x203a: 0x9b,
  0x0153: 0x9c,
  0x017e: 0x9e,
  0x0178: 0x9f,
};

const utf8Encoder = new TextEncoder();

export function stripDiacritics(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[–—]/g, '-')
    .replace(/…/g, '...');
}

export function encodeString(
  text: string,
  encoding: SupportedEncoding,
  removeAccents = false
): { bytes: Uint8Array; unmappable: boolean } {
  const prepared = removeAccents ? stripDiacritics(text) : text;
  let unmappable = false;

  if (encoding === 'utf8') {
    return { bytes: utf8Encoder.encode(prepared), unmappable: false };
  }

  if (encoding === 'utf16le' || encoding === 'utf16be') {
    const out = new Uint8Array(prepared.length * 2);
    const isLE = encoding === 'utf16le';
    for (let i = 0; i < prepared.length; i++) {
      const code = prepared.charCodeAt(i);
      if (isLE) {
        out[i * 2] = code & 0xff;
        out[i * 2 + 1] = (code >> 8) & 0xff;
      } else {
        out[i * 2] = (code >> 8) & 0xff;
        out[i * 2 + 1] = code & 0xff;
      }
    }
    return { bytes: out, unmappable: false };
  }

  if (encoding === 'ascii') {
    const out = new Uint8Array(prepared.length);
    for (let i = 0; i < prepared.length; i++) {
      const code = prepared.charCodeAt(i);
      if (code <= 0x7f) {
        out[i] = code;
      } else {
        out[i] = 0x3f; // '?'
        unmappable = true;
      }
    }
    return { bytes: out, unmappable };
  }

  if (encoding === 'win1252') {
    const out = new Uint8Array(prepared.length);
    for (let i = 0; i < prepared.length; i++) {
      const code = prepared.charCodeAt(i);
      if (code <= 0xff && (code < 0x80 || code > 0x9f)) {
        out[i] = code;
      } else if (WIN1252_EXTRA[code] !== undefined) {
        out[i] = WIN1252_EXTRA[code];
      } else {
        out[i] = 0x3f;
        unmappable = true;
      }
    }
    return { bytes: out, unmappable };
  }

  // Shift-JIS fallback: preserve ASCII accurately, encode non-ASCII as UTF-8 only warning user
  const bytes: number[] = [];
  for (let i = 0; i < prepared.length; i++) {
    const code = prepared.charCodeAt(i);
    if (code <= 0x7f) {
      bytes.push(code);
    } else {
      // Shift-JIS doesn't have native Portuguese accents reliably in most games
      const fallback = stripDiacritics(prepared[i]);
      const fbCode = fallback.charCodeAt(0);
      if (fbCode <= 0x7f) {
        bytes.push(fbCode);
      } else {
        bytes.push(0x3f);
      }
      unmappable = true;
    }
  }
  return { bytes: new Uint8Array(bytes), unmappable };
}

export function formatHexOffset(offset: number, pad = 8): string {
  return '0x' + offset.toString(16).toUpperCase().padStart(pad, '0');
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function extractPlaceholders(text: string): string[] {
  const regex =
    /(%(?:\d+\$)?[-+#0 ]*(?:\d+|\*)?(?:\.(?:\d+|\*))?[sdifuxXoGeEc]|\\n|\\r|\\t|\{[^{}\n]{1,24}\}|<\/?[a-zA-Z][^>\n]{0,30}>|\[\/?[a-zA-Z][^\]\n]{0,20}\])/g;
  const matches = text.match(regex);
  if (!matches) return [];
  return Array.from(new Set(matches));
}

export function findMissingPlaceholders(original: string, translation: string): string[] {
  const required = extractPlaceholders(original);
  if (required.length === 0 || !translation.trim()) return [];
  return required.filter((token) => !translation.includes(token));
}

function bytesMatch(data: Uint8Array, sig: number[], offset = 0): boolean {
  if (data.length < offset + sig.length) return false;
  for (let i = 0; i < sig.length; i++) {
    if (data[offset + i] !== sig[i]) return false;
  }
  return true;
}

export function detectFileSignature(data: Uint8Array): FileSignatureInfo {
  const previewLen = Math.min(16, data.length);
  const hexPreview = Array.from(data.slice(0, previewLen))
    .map((b) => b.toString(16).toUpperCase().padStart(2, '0'))
    .join(' ');

  if (
    bytesMatch(data, [
      0x0e, 0x14, 0x74, 0x75, 0x67, 0x4a, 0x03, 0xfc,
      0x4a, 0x15, 0x90, 0x9d, 0xc3, 0x37, 0x7f, 0x1b,
    ])
  ) {
    return {
      name: 'Unreal Engine .locres (Localização)',
      category: 'engine',
      hexPreview,
    };
  }
  if (bytesMatch(data, [0x4d, 0x73, 0x67, 0x53, 0x74, 0x64, 0x42, 0x6e])) {
    return {
      name: 'Nintendo MSBT (MsgStdBn)',
      category: 'engine',
      hexPreview,
    };
  }
  if (bytesMatch(data, [0x4d, 0x45, 0x53, 0x47, 0x62, 0x6d, 0x67, 0x31])) {
    return {
      name: 'Nintendo BMG (MESGbmg1)',
      category: 'engine',
      hexPreview,
    };
  }
  if (bytesMatch(data, [0x54, 0x4b, 0x45, 0x59]) || bytesMatch(data, [0x54, 0x4b, 0x45, 0x59], 4)) {
    return {
      name: 'Rockstar GXT (GTA Text Table)',
      category: 'engine',
      hexPreview,
    };
  }
  if (data.length >= 64) {
    const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const ver = dv.getUint32(0, true);
    const count = dv.getUint32(4, true);
    const tbl = dv.getUint32(8, true);
    const p0 = dv.getUint32(12, true);
    const p1 = dv.getUint32(16, true);
    const p2 = dv.getUint32(20, true);
    const p3 = dv.getUint32(24, true);
    if (ver === 1 && tbl === 28 && count > 0 && count <= 200000 && p0 === 28 + count * 32 && p0 < p1 && p1 <= p2 && p2 <= p3 && p3 < data.length) {
      return {
        name: `CosmosTextDB (Tabela Binária UTF-16LE · ${count.toLocaleString('pt-BR')} entradas)`,
        category: 'engine',
        hexPreview,
      };
    }
  }
  if (bytesMatch(data, [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07])) {
    return {
      name: 'Arquivo compactado RAR',
      category: 'archive',
      warning:
        'Este arquivo está no formato RAR. Extraia o arquivo .bin puro no seu PC (com WinRAR ou 7-Zip) antes de abrir aqui.',
      hexPreview,
    };
  }
  if (bytesMatch(data, [0x50, 0x4b, 0x03, 0x04]) || bytesMatch(data, [0x50, 0x4b, 0x05, 0x06])) {
    return {
      name: 'Container ZIP / PAK',
      category: 'archive',
      warning:
        'Parece um pacote ZIP. Se for um arquivo de jogo compactado, experimente abrir com 7-Zip para extrair os textos internos.',
      hexPreview,
    };
  }
  if (bytesMatch(data, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])) {
    return {
      name: 'Arquivo compactado 7-Zip',
      category: 'archive',
      warning:
        'Este arquivo é um pacote 7z. Extraia o .bin interno no seu PC antes de tentar traduzir.',
      hexPreview,
    };
  }
  if (bytesMatch(data, [0x1f, 0x8b])) {
    return {
      name: 'Fluxo comprimido GZIP',
      category: 'compressed',
      warning:
        'Os dados parecem comprimidos com GZIP. Normalmente é preciso descomprimir antes de editar o texto.',
      hexPreview,
    };
  }
  if (
    bytesMatch(data, [0x78, 0x9c]) ||
    bytesMatch(data, [0x78, 0xda]) ||
    bytesMatch(data, [0x78, 0x01])
  ) {
    return {
      name: 'Fluxo comprimido Zlib',
      category: 'compressed',
      warning:
        'Cabeçalho típico de compressão Zlib. Textos internos podem não aparecer legíveis até serem descomprimidos.',
      hexPreview,
    };
  }
  if (bytesMatch(data, [0x04, 0x22, 0x4d, 0x18])) {
    return {
      name: 'Fluxo comprimido LZ4',
      category: 'compressed',
      warning: 'Formato comprimido LZ4 detectado. Textos costumam estar compactados.',
      hexPreview,
    };
  }
  if (bytesMatch(data, [0x28, 0xb5, 0x2f, 0xfd])) {
    return {
      name: 'Fluxo comprimido Zstandard',
      category: 'compressed',
      warning: 'Formato comprimido Zstd detectado. Requer descompressão prévia.',
      hexPreview,
    };
  }
  if (bytesMatch(data, [0x55, 0x6e, 0x69, 0x74, 0x79, 0x46, 0x53])) {
    return {
      name: 'Bundle Unity (UnityFS)',
      category: 'engine',
      warning:
        'Arquivo AssetBundle da engine Unity. Partes podem estar comprimidas em LZ4/LZMA; confira as strings encontradas.',
      hexPreview,
    };
  }
  if (bytesMatch(data, [0x53, 0x51, 0x4c, 0x69, 0x74, 0x65, 0x20, 0x66])) {
    return {
      name: 'Banco de dados SQLite 3',
      category: 'engine',
      warning:
        'Este .bin é na verdade um banco SQLite. Você pode ver as strings aqui, mas evite alterar tamanhos sem um editor SQLite.',
      hexPreview,
    };
  }
  if (bytesMatch(data, [0x4d, 0x5a])) {
    return {
      name: 'Executável Windows / DLL (PE)',
      category: 'executable',
      warning:
        'Cabeçalho MZ detectado (executável ou DLL). Editar bytes diretamente pode quebrar o jogo — sempre faça backup.',
      hexPreview,
    };
  }
  if (bytesMatch(data, [0x7f, 0x45, 0x4c, 0x46])) {
    return {
      name: 'Binário executável ELF',
      category: 'executable',
      hexPreview,
    };
  }
  if (bytesMatch(data, [0x52, 0x49, 0x46, 0x46])) {
    return {
      name: 'Container RIFF (Áudio/Mídia)',
      category: 'media',
      hexPreview,
    };
  }
  if (bytesMatch(data, [0x4f, 0x67, 0x67, 0x53])) {
    return {
      name: 'Áudio / Vídeo Ogg',
      category: 'media',
      hexPreview,
    };
  }
  if (bytesMatch(data, [0x89, 0x50, 0x4e, 0x47])) {
    return {
      name: 'Imagem PNG',
      category: 'media',
      hexPreview,
    };
  }
  if (bytesMatch(data, [0xff, 0xfe])) {
    return {
      name: 'Texto UTF-16 LE (com BOM)',
      category: 'text',
      hexPreview,
    };
  }
  if (bytesMatch(data, [0xfe, 0xff])) {
    return {
      name: 'Texto UTF-16 BE (com BOM)',
      category: 'text',
      hexPreview,
    };
  }
  if (bytesMatch(data, [0xef, 0xbb, 0xbf])) {
    return {
      name: 'Texto UTF-8 (com BOM)',
      category: 'text',
      hexPreview,
    };
  }

  // Check if starts with readable ASCII magic header (e.g. GSTR, LDB, LANG, etc.)
  let magic = '';
  for (let i = 0; i < Math.min(4, data.length); i++) {
    const b = data[i];
    if (b >= 0x20 && b <= 0x7e) magic += String.fromCharCode(b);
  }
  if (magic.length === 4) {
    return {
      name: `Binário com cabeçalho "${magic}"`,
      category: 'binary',
      hexPreview,
    };
  }

  return {
    name: 'Arquivo binário genérico (.bin)',
    category: 'binary',
    hexPreview,
  };
}

export function computeEntropy(data: Uint8Array): number {
  if (data.length === 0) return 0;
  const counts = new Uint32Array(256);
  const maxSamples = 512 * 1024;
  const step = data.length > maxSamples ? Math.floor(data.length / maxSamples) : 1;
  let total = 0;
  for (let i = 0; i < data.length; i += step) {
    counts[data[i]]++;
    total++;
  }
  let entropy = 0;
  for (let i = 0; i < 256; i++) {
    if (counts[i] === 0) continue;
    const p = counts[i] / total;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

function computePrintableRatio(data: Uint8Array): number {
  if (data.length === 0) return 0;
  const maxSamples = 256 * 1024;
  const step = data.length > maxSamples ? Math.floor(data.length / maxSamples) : 1;
  let printable = 0;
  let total = 0;
  for (let i = 0; i < data.length; i += step) {
    const b = data[i];
    if ((b >= 0x20 && b <= 0x7e) || b === 0x0a || b === 0x0d || b === 0x09) {
      printable++;
    }
    total++;
  }
  return total > 0 ? printable / total : 0;
}

export function computeFingerprint(fileName: string, data: Uint8Array): string {
  const head = Array.from(data.slice(0, 16))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `bintext:${fileName}:${data.length}:${head}`;
}

function isReadableText(str: string): { ok: boolean; score: number } {
  const trimmed = str.trim();
  if (trimmed.length === 0) return { ok: false, score: 0 };

  let letters = 0;
  let spaces = 0;
  let symbols = 0;
  let digits = 0;
  let cjk = 0;

  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    if (
      (code >= 0x41 && code <= 0x5a) ||
      (code >= 0x61 && code <= 0x7a) ||
      (code >= 0xc0 && code <= 0x24f)
    ) {
      letters++;
    } else if (code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d) {
      spaces++;
    } else if (code >= 0x30 && code <= 0x39) {
      digits++;
    } else if (
      (code >= 0x3040 && code <= 0x30ff) ||
      (code >= 0x4e00 && code <= 0x9fff)
    ) {
      cjk++;
    } else {
      symbols++;
    }
  }

  const len = trimmed.length;
  const wordChars = letters + cjk;
  if (wordChars < 2) return { ok: false, score: 0 };

  const letterRatio = wordChars / len;
  const symbolRatio = symbols / len;

  if (symbolRatio > 0.45 && cjk === 0) return { ok: false, score: 0 };
  if (letterRatio < 0.35 && cjk === 0) return { ok: false, score: 0 };

  // Avoid obvious random garbage runs like "xQxZxQ" or repeating single char "AAAAAA"
  if (/^(.)\1{4,}$/.test(trimmed)) return { ok: false, score: 0 };
  if (len >= 4 && spaces === 0 && cjk === 0 && /^[A-Z0-9_]+$/.test(trimmed)) {
    const vowels = (trimmed.match(/[aeiouAEIOU]/g) || []).length;
    if (vowels === 0) return { ok: false, score: 0 };
  }
  if (len >= 6 && spaces === 0 && cjk === 0 && /^[A-Za-z0-9_]+$/.test(trimmed)) {
    // Could still be a valid UI key/label like "Options" or "Continue"
    const vowels = (trimmed.match(/[aeiouAEIOU]/g) || []).length;
    if (vowels === 0) return { ok: false, score: 0 };
  }

  // Score boosts for likely human-readable game dialogue / UI
  let score = letterRatio * 40;
  if (spaces > 0) score += 25;
  if (/[.!?…,;:]$/.test(trimmed)) score += 15;
  if (cjk >= 2) score += 25;
  if (digits > 0 && letters > 0 && spaces === 0) score -= 8;
  if (len >= 8 && len <= 180) score += 10;

  return { ok: score >= 20, score: Math.round(score) };
}

function isValidUtf8ByteRun(data: Uint8Array, start: number, end: number): boolean {
  let i = start;
  while (i < end) {
    const b = data[i];
    if (b <= 0x7f) {
      i++;
    } else if (b >= 0xc2 && b <= 0xdf && i + 1 < end) {
      if ((data[i + 1] & 0xc0) !== 0x80) return false;
      i += 2;
    } else if (b >= 0xe0 && b <= 0xef && i + 2 < end) {
      if ((data[i + 1] & 0xc0) !== 0x80 || (data[i + 2] & 0xc0) !== 0x80) return false;
      i += 3;
    } else if (b >= 0xf0 && b <= 0xf4 && i + 3 < end) {
      if (
        (data[i + 1] & 0xc0) !== 0x80 ||
        (data[i + 2] & 0xc0) !== 0x80 ||
        (data[i + 3] & 0xc0) !== 0x80
      ) {
        return false;
      }
      i += 4;
    } else {
      return false;
    }
  }
  return true;
}

export function extractStrings(
  data: Uint8Array,
  options: ExtractOptions
): { strings: ExtractedString[]; truncated: boolean } {
  const { encoding, minLength, filterNoise, onlyNullTerminated, maxResults = 12000 } = options;
  const results: ExtractedString[] = [];
  let truncated = false;

  if (encoding === 'utf16le' || encoding === 'utf16be') {
    const isLE = encoding === 'utf16le';
    const len = data.length;

    const occupied: Array<[number, number]> = [];
    const overlaps = (start: number, end: number) => {
      for (let k = 0; k < occupied.length; k++) {
        if (start < occupied[k][1] && end > occupied[k][0]) return true;
      }
      return false;
    };

    const scanPhase = (alignment: 0 | 1) => {
      let i: number = alignment;
      while (i + 1 < len) {
        const start = i;
        let chars = '';
        let hasNull = false;

        while (i + 1 < len) {
          const code = isLE ? data[i] | (data[i + 1] << 8) : (data[i] << 8) | data[i + 1];
          if (code === 0) {
            hasNull = true;
            break;
          }
          const isPrintable =
            (code >= 0x20 && code <= 0x7e) ||
            (code >= 0xa0 && code <= 0x24f) ||
            code === 0x0a ||
            code === 0x0d ||
            code === 0x09 ||
            (code >= 0x2000 && code <= 0x206f) ||
            (code >= 0x3000 && code <= 0x30ff) ||
            (code >= 0x4e00 && code <= 0x9fff) ||
            (code >= 0xac00 && code <= 0xd7af);

          if (!isPrintable) break;
          chars += String.fromCharCode(code);
          i += 2;
        }

        const byteLength = i - start;
        const termLen = hasNull ? 2 : 0;
        if (
          chars.length >= minLength &&
          (!onlyNullTerminated || hasNull) &&
          !overlaps(start, start + byteLength + termLen)
        ) {
          const check = filterNoise ? isReadableText(chars) : { ok: true, score: 50 };
          // Reject odd-aligned CJK artifacts caused by shifted ASCII UTF-16 strings
          const looksLikeShiftedAscii =
            alignment === 1 &&
            Array.from(chars).every((ch) => (ch.charCodeAt(0) & 0x00ff) === 0x00 || (ch.charCodeAt(0) & 0x00ff) >= 0x20 && (ch.charCodeAt(0) & 0x00ff) <= 0x7e && ch.charCodeAt(0) >= 0x2000);

          if (check.ok && !looksLikeShiftedAscii) {
            occupied.push([start, start + byteLength + termLen]);
            results.push({
              id: `${start}-${encoding}`,
              offset: start,
              byteLength,
              terminatorLength: termLen,
              nullTerminated: hasNull,
              encoding,
              original: chars,
              translation: '',
              placeholders: extractPlaceholders(chars),
              score: check.score,
            });
            if (results.length >= maxResults) {
              truncated = true;
              return;
            }
          }
        }

        i = byteLength > 0 ? i + 2 : start + 2;
      }
    };

    scanPhase(0);
    // Only check odd alignment if very few even-aligned strings were found, and never overlap phase 0
    if (results.length < 10 && !truncated) {
      scanPhase(1);
      results.sort((a, b) => a.offset - b.offset);
    }

    return { strings: results, truncated };
  }

  // Single-byte / multibyte byte-stream encodings: utf8, win1252, ascii, shift-jis
  let decoder: TextDecoder;
  try {
    decoder = new TextDecoder(
      encoding === 'win1252'
        ? 'windows-1252'
        : encoding === 'shift-jis'
          ? 'shift-jis'
          : 'utf-8',
      { fatal: encoding === 'utf8' }
    );
  } catch {
    decoder = new TextDecoder('utf-8');
  }

  const len = data.length;
  let i = 0;

  while (i < len) {
    const start = i;
    while (i < len) {
      const b = data[i];
      if (b === 0x00) break;

      if (encoding === 'ascii') {
        const ok = (b >= 0x20 && b <= 0x7e) || b === 0x0a || b === 0x0d || b === 0x09;
        if (!ok) break;
        i++;
      } else if (encoding === 'win1252') {
        const ok =
          (b >= 0x20 && b <= 0x7e) ||
          b === 0x0a ||
          b === 0x0d ||
          b === 0x09 ||
          b >= 0xa0 ||
          b === 0x80 ||
          b === 0x85 ||
          (b >= 0x91 && b <= 0x97) ||
          b === 0x99;
        if (!ok) break;
        i++;
      } else if (encoding === 'utf8') {
        if (b <= 0x7f) {
          const ok = (b >= 0x20 && b <= 0x7e) || b === 0x0a || b === 0x0d || b === 0x09;
          if (!ok) break;
          i++;
        } else if (b >= 0xc2 && b <= 0xdf && i + 1 < len && (data[i + 1] & 0xc0) === 0x80) {
          i += 2;
        } else if (
          b >= 0xe0 &&
          b <= 0xef &&
          i + 2 < len &&
          (data[i + 1] & 0xc0) === 0x80 &&
          (data[i + 2] & 0xc0) === 0x80
        ) {
          i += 3;
        } else if (
          b >= 0xf0 &&
          b <= 0xf4 &&
          i + 3 < len &&
          (data[i + 1] & 0xc0) === 0x80 &&
          (data[i + 2] & 0xc0) === 0x80 &&
          (data[i + 3] & 0xc0) === 0x80
        ) {
          i += 4;
        } else {
          break;
        }
      } else {
        // shift-jis rough run collector
        if (b <= 0x7f) {
          const ok = (b >= 0x20 && b <= 0x7e) || b === 0x0a || b === 0x0d || b === 0x09;
          if (!ok) break;
          i++;
        } else if (((b >= 0x81 && b <= 0x9f) || (b >= 0xe0 && b <= 0xef)) && i + 1 < len) {
          const b2 = data[i + 1];
          if ((b2 >= 0x40 && b2 <= 0x7e) || (b2 >= 0x80 && b2 <= 0xfc)) {
            i += 2;
          } else {
            break;
          }
        } else if (b >= 0xa1 && b <= 0xdf) {
          i++;
        } else {
          break;
        }
      }
    }

    const end = i;
    const byteLength = end - start;
    const hasNull = end < len && data[end] === 0x00;

    if (byteLength >= minLength && (!onlyNullTerminated || hasNull)) {
      let decoded = '';
      let valid = true;

      if (encoding === 'utf8' && !isValidUtf8ByteRun(data, start, end)) {
        valid = false;
      }

      if (valid) {
        try {
          decoded = decoder.decode(data.subarray(start, end));
        } catch {
          valid = false;
        }
      }

      const isMagicHeader =
        start === 0 && !hasNull && byteLength <= 8 && /^[A-Za-z0-9_]+$/.test(decoded);

      if (valid && !isMagicHeader && decoded.length >= minLength && !decoded.includes('\uFFFD')) {
        const check = filterNoise ? isReadableText(decoded) : { ok: true, score: 50 };
        if (check.ok) {
          results.push({
            id: `${start}-${encoding}`,
            offset: start,
            byteLength,
            terminatorLength: hasNull ? 1 : 0,
            nullTerminated: hasNull,
            encoding,
            original: decoded,
            translation: '',
            placeholders: extractPlaceholders(decoded),
            score: check.score,
          });
          if (results.length >= maxResults) {
            truncated = true;
            break;
          }
        }
      }
    }

    i = end === start ? start + 1 : end + 1;
  }

  return { strings: results, truncated };
}

export function analyzeFile(fileName: string, data: Uint8Array): FileAnalysis {
  const signature = detectFileSignature(data);
  const entropy = computeEntropy(data);
  const printableRatio = computePrintableRatio(data);
  const fingerprint = computeFingerprint(fileName, data);

  let entropyLabel = 'Texto / Dados abertos';
  let entropyAdvice =
    'A estrutura parece aberta e editável. Provavelmente você consegue traduzir direto no lugar mantendo o tamanho dos bytes.';
  if (entropy >= 7.55) {
    entropyLabel = 'Muito alta (provável compressão/criptografia)';
    entropyAdvice =
      'Alta entropia indica dados comprimidos ou criptografados. Poucas strings legíveis devem aparecer — se não achar os diálogos do jogo, o .bin precisará ser descomprimido antes.';
  } else if (entropy >= 6.4) {
    entropyLabel = 'Mista (texto + dados binários)';
    entropyAdvice =
      'Comum em arquivos .bin que misturam tabelas, ponteiros, áudio ou imagens com strings de texto.';
  }

  // Auto-detect best encoding by quick sampling
  let detectedEncoding: SupportedEncoding = 'utf8';
  if (bytesMatch(data, [0xff, 0xfe])) {
    detectedEncoding = 'utf16le';
  } else if (bytesMatch(data, [0xfe, 0xff])) {
    detectedEncoding = 'utf16be';
  } else {
    const sample = data.subarray(0, Math.min(data.length, 256 * 1024));
    const utf8Count = extractStrings(sample, {
      encoding: 'utf8',
      minLength: 4,
      filterNoise: true,
      onlyNullTerminated: false,
      maxResults: 300,
    }).strings.length;
    const utf16Count = extractStrings(sample, {
      encoding: 'utf16le',
      minLength: 4,
      filterNoise: true,
      onlyNullTerminated: false,
      maxResults: 300,
    }).strings.length;

    if (utf16Count > utf8Count * 1.4 && utf16Count >= 5) {
      detectedEncoding = 'utf16le';
    } else {
      detectedEncoding = 'utf8';
    }
  }

  return {
    fileName,
    fileSize: data.length,
    fingerprint,
    signature,
    entropy,
    entropyLabel,
    entropyAdvice,
    detectedEncoding,
    printableRatio,
  };
}

export function buildPatchedBinary(
  originalData: Uint8Array,
  strings: ExtractedString[],
  options: {
    truncateOverflow: boolean;
    stripAccents: boolean;
    expandOverflow?: boolean;
  }
): { data: Uint8Array; stats: PatchStats } {
  const stats: PatchStats = {
    totalTranslated: 0,
    appliedExact: 0,
    appliedPadded: 0,
    truncatedCount: 0,
    skippedOverflowCount: 0,
    totalBytesChanged: 0,
  };

  // Sort by offset and guard against any overlapping byte ranges
  const ordered = [...strings].sort((a, b) => a.offset - b.offset);

  // Full-expansion mode: replace every translated string with its COMPLETE text (may change file size)
  if (options.expandOverflow) {
    const pieces: Uint8Array[] = [];
    let cursor = 0;

    for (const entry of ordered) {
      if (!entry.translation || entry.translation === entry.original) continue;
      const slotEnd = entry.offset + entry.byteLength;
      if (entry.offset < cursor || entry.offset < 0 || slotEnd > originalData.length) {
        stats.skippedOverflowCount++;
        continue;
      }

      stats.totalTranslated++;
      const { bytes } = encodeString(entry.translation, entry.encoding, options.stripAccents);

      if (entry.offset > cursor) {
        pieces.push(originalData.subarray(cursor, entry.offset));
      }
      pieces.push(bytes);
      stats.totalBytesChanged += bytes.length;

      if (bytes.length === entry.byteLength) stats.appliedExact++;
      else if (bytes.length < entry.byteLength) stats.appliedPadded++;
      else stats.truncatedCount++; // tracks expanded entries count

      cursor = slotEnd;
    }

    if (cursor < originalData.length) {
      pieces.push(originalData.subarray(cursor));
    }

    const totalLen = pieces.reduce((sum, p) => sum + p.length, 0);
    const out = new Uint8Array(totalLen);
    let pos = 0;
    for (const p of pieces) {
      out.set(p, pos);
      pos += p.length;
    }
    return { data: out, stats };
  }

  const output = new Uint8Array(originalData);
  let lastWrittenEnd = 0;

  for (const entry of ordered) {
    if (!entry.translation || entry.translation === entry.original) continue;
    const slotEnd = entry.offset + entry.byteLength;
    if (entry.offset < lastWrittenEnd || entry.offset < 0 || slotEnd > output.length) {
      stats.skippedOverflowCount++;
      continue;
    }

    stats.totalTranslated++;

    const { bytes } = encodeString(entry.translation, entry.encoding, options.stripAccents);
    const maxCapacity = entry.byteLength;

    if (bytes.length > maxCapacity) {
      if (!options.truncateOverflow) {
        stats.skippedOverflowCount++;
        continue;
      }
      stats.truncatedCount++;

      // Safe boundary truncation (never split UTF-8 multibyte chars or UTF-16 surrogate pairs!)
      let safeLen = maxCapacity;
      if (entry.encoding === 'utf16le' || entry.encoding === 'utf16be') {
        safeLen = maxCapacity - (maxCapacity % 2);
        if (safeLen >= 2) {
          const lastUnit =
            entry.encoding === 'utf16le'
              ? bytes[safeLen - 2] | (bytes[safeLen - 1] << 8)
              : (bytes[safeLen - 2] << 8) | bytes[safeLen - 1];
          // Avoid leaving a dangling UTF-16 high surrogate at the end of the slot
          if (lastUnit >= 0xd800 && lastUnit <= 0xdbff) {
            safeLen -= 2;
          }
        }
      } else if (entry.encoding === 'utf8') {
        // Walk back out of any incomplete UTF-8 continuation sequence
        while (safeLen > 0 && (bytes[safeLen] & 0xc0) === 0x80) {
          safeLen--;
        }
        // Also ensure trailing byte isn't a standalone multi-byte lead byte
        if (safeLen > 0 && bytes[safeLen - 1] >= 0xc0) {
          safeLen--;
        }
      }

      output.set(bytes.subarray(0, safeLen), entry.offset);
      for (let p = entry.offset + safeLen; p < slotEnd; p++) {
        output[p] = 0x00;
      }
      stats.totalBytesChanged += safeLen;
      lastWrittenEnd = slotEnd;
      continue;
    }

    output.set(bytes, entry.offset);
    stats.totalBytesChanged += bytes.length;
    lastWrittenEnd = slotEnd;

    if (bytes.length === maxCapacity) {
      stats.appliedExact++;
    } else {
      stats.appliedPadded++;
      // Zero-pad remaining slot bytes so pointers and length offsets stay intact
      for (let p = entry.offset + bytes.length; p < slotEnd; p++) {
        output[p] = 0x00;
      }
    }
  }

  return { data: output, stats };
}

export function exportStringsAsJson(fileName: string, strings: ExtractedString[]): string {
  const payload = {
    file: fileName,
    exportedAt: new Date().toISOString(),
    entries: strings.map((s) => ({
      id: s.id,
      offset: formatHexOffset(s.offset),
      byteLength: s.byteLength,
      encoding: s.encoding,
      original: s.original,
      translation: s.translation,
    })),
  };
  return JSON.stringify(payload, null, 2);
}

function escapeCsvCell(val: string): string {
  const escaped = val.replace(/"/g, '""');
  return `"${escaped}"`;
}

export function exportStringsAsCsv(strings: ExtractedString[]): string {
  const header = ['id', 'offset', 'max_bytes', 'encoding', 'original', 'translation'].join(',');
  const rows = strings.map((s) =>
    [
      escapeCsvCell(s.id),
      escapeCsvCell(formatHexOffset(s.offset)),
      String(s.byteLength),
      escapeCsvCell(s.encoding),
      escapeCsvCell(s.original),
      escapeCsvCell(s.translation),
    ].join(',')
  );
  return [header, ...rows].join('\r\n');
}

const BLOCK_HEADER_RE = /^===\s*\[\d+\]\s*\|\s*ID:\s*(.+?)(?:\s*\|\s*OFFSET:\s*.*?)?\s*===\s*$/;

function encodeBlockId(id: string): string {
  return id.replace(/%/g, '%25').replace(/\|/g, '%7C').replace(/\r?\n/g, ' ');
}

function decodeBlockId(raw: string): string {
  return raw.replace(/%7C/g, '|').replace(/%25/g, '%');
}

function formatBlockField(label: 'ORIG' | 'TRAD', text: string): string {
  const normalized = text.replace(/\r\n/g, '\n');
  if (normalized.includes('\n')) {
    return `${label}:\n${normalized}`;
  }
  return `${label}: ${normalized}`;
}

export function exportStringsAsBlocksTxt(fileName: string, strings: ExtractedString[]): string {
  const lines: string[] = [
    '# BinText — Blocos de Traducao',
    `# Arquivo: ${fileName}`,
    '# Edite apenas o texto apos "TRAD:" (pode ter varias linhas).',
    '# Nao apague as linhas "=== [...] ===" e mantenha tags como %s, {0}, <br>, \\n.',
    '',
  ];

  strings.forEach((s, idx) => {
    const num = String(idx + 1).padStart(4, '0');
    const safeId = encodeBlockId(s.id);
    lines.push(
      `=== [${num}] | ID: ${safeId} | OFFSET: ${formatHexOffset(s.offset)} | MAX: ${s.byteLength} B | ENC: ${s.encoding} ===`
    );
    lines.push(formatBlockField('ORIG', s.original));
    lines.push(formatBlockField('TRAD', s.translation || ''));
    lines.push('');
  });

  return lines.join('\r\n');
}

function parseBlocksTxtTranslations(content: string): Map<string, string> {
  const map = new Map<string, string>();
  const cleaned = content.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = cleaned.split('\n');

  interface RawBlock {
    id: string;
    bodyLines: string[];
  }

  const blocks: RawBlock[] = [];
  let current: RawBlock | null = null;

  for (const line of lines) {
    const headerMatch = BLOCK_HEADER_RE.exec(line);
    if (headerMatch) {
      if (current) blocks.push(current);
      current = {
        id: decodeBlockId(headerMatch[1].trim()),
        bodyLines: [],
      };
      continue;
    }
    if (current) {
      current.bodyLines.push(line);
    }
  }
  if (current) blocks.push(current);

  for (const block of blocks) {
    // Drop trailing blank separator lines between blocks
    while (block.bodyLines.length > 0 && block.bodyLines[block.bodyLines.length - 1] === '') {
      block.bodyLines.pop();
    }

    const origLineIdx = block.bodyLines.findIndex((l) => /^ORIG:(?:[ ]|$)/.test(l));
    const tradLineIdx = block.bodyLines.findIndex(
      (l, i) => i > origLineIdx && /^TRAD:(?:[ ]|$)/.test(l)
    );
    if (tradLineIdx === -1) continue;

    // Extract original text for fallback matching
    let originalText = '';
    if (origLineIdx >= 0) {
      const firstOrig = block.bodyLines[origLineIdx].replace(/^ORIG: ?/, '');
      const midOrig = block.bodyLines.slice(origLineIdx + 1, tradLineIdx);
      originalText = midOrig.length > 0
        ? firstOrig === ''
          ? midOrig.join('\n')
          : [firstOrig, ...midOrig].join('\n')
        : firstOrig;
    }

    // Extract translation text preserving exact multi-line breaks
    const firstTrad = block.bodyLines[tradLineIdx].replace(/^TRAD: ?/, '');
    const restTrad = block.bodyLines.slice(tradLineIdx + 1);
    const transText = restTrad.length > 0
      ? firstTrad === ''
        ? restTrad.join('\n')
        : [firstTrad, ...restTrad].join('\n')
      : firstTrad;

    if (transText.trim() === '') continue;

    if (block.id) map.set(block.id, transText);
    if (originalText !== '') map.set(`orig:${originalText}`, transText);
  }

  return map;
}

export function parseImportedTranslations(
  content: string,
  fileName: string
): Map<string, string> {
  const map = new Map<string, string>();
  const trimmed = content.replace(/^\uFEFF/, '').trim();
  const lowerName = fileName.toLowerCase();

  if (
    lowerName.endsWith('.txt') ||
    trimmed.startsWith('# BinText') ||
    /^===\s*\[\d+\]\s*\|\s*ID:/m.test(trimmed)
  ) {
    return parseBlocksTxtTranslations(content);
  }

  if (lowerName.endsWith('.json') || trimmed.startsWith('{') || trimmed.startsWith('[')) {
    const parsed = JSON.parse(trimmed);
    const list = Array.isArray(parsed) ? parsed : parsed.entries;
    if (Array.isArray(list)) {
      for (const item of list) {
        if (item && typeof item.translation === 'string' && item.translation.trim() !== '') {
          if (typeof item.id === 'string') map.set(item.id, item.translation);
          if (typeof item.original === 'string') map.set(`orig:${item.original}`, item.translation);
        }
      }
    }
    return map;
  }

  // Basic RFC4180 CSV parser
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < content.length; i++) {
    const ch = content[i];
    const next = content[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        row.push(cell);
        cell = '';
      } else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && next === '\n') i++;
        row.push(cell);
        if (row.some((c) => c.length > 0)) rows.push(row);
        row = [];
        cell = '';
      } else {
        cell += ch;
      }
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }

  if (rows.length >= 2) {
    const header = rows[0].map((h) => h.trim().toLowerCase());
    const idIdx = header.indexOf('id');
    const origIdx = header.indexOf('original');
    const transIdx = header.indexOf('translation');

    for (let r = 1; r < rows.length; r++) {
      const cells = rows[r];
      const trans = transIdx >= 0 ? cells[transIdx] : '';
      if (!trans) continue;
      if (idIdx >= 0 && cells[idIdx]) map.set(cells[idIdx], trans);
      if (origIdx >= 0 && cells[origIdx]) map.set(`orig:${cells[origIdx]}`, trans);
    }
  }

  return map;
}

export function createSampleGameBin(): { fileName: string; data: Uint8Array } {
  const sampleStrings = [
    'Press ENTER to start your adventure',
    'New Game',
    'Continue',
    'Settings',
    'Quit to Desktop',
    'Inventory Full! Drop an item to pick up %s.',
    'You found {count} gold coins in the ancient chest.',
    'Warning: Saving will overwrite your previous slot.',
    'Health restored by %d points.',
    'Are you sure you want to leave the camp?',
    'Objective: Reach the Harbor Gate before nightfall.',
    'Speaker: Old Merchant — Safe travels, stranger.',
    'Audio Volume',
    'Subtitles',
    'Brightness',
    'Graphics Quality',
    'Controls',
    'Loading area, please wait...',
    'Mission Complete!',
    'Defeat — Try again from the last checkpoint?',
  ];

  // Build realistic binary game string table:
  // [0x00..0x03] magic "GSTR"
  // [0x04..0x07] version uint32 LE = 2
  // [0x08..0x0B] count uint32 LE
  // [0x0C..0x0F] header size / string table offset
  // [0x10..] uint32 LE pointer table (relative to file start)
  // followed by null-terminated UTF-8 strings with fixed padding
  const enc = new TextEncoder();
  const slotBytes = sampleStrings.map((s) => {
    const raw = enc.encode(s);
    // Add generous padding in sample binary so users can see padded vs exact fits
    const paddedSize = raw.length + 12;
    return { raw, paddedSize };
  });

  const headerSize = 16;
  const pointerTableSize = sampleStrings.length * 4;
  const dataStart = headerSize + pointerTableSize;
  const totalStringBytes = slotBytes.reduce((sum, item) => sum + item.paddedSize + 1, 0);
  const totalSize = dataStart + totalStringBytes;

  const buffer = new Uint8Array(totalSize);
  const view = new DataView(buffer.buffer);

  // Magic "GSTR"
  buffer[0] = 0x47;
  buffer[1] = 0x53;
  buffer[2] = 0x54;
  buffer[3] = 0x52;
  view.setUint32(4, 2, true);
  view.setUint32(8, sampleStrings.length, true);
  view.setUint32(12, dataStart, true);

  let cursor = dataStart;
  for (let i = 0; i < slotBytes.length; i++) {
    view.setUint32(headerSize + i * 4, cursor, true);
    const { raw, paddedSize } = slotBytes[i];
    buffer.set(raw, cursor);
    cursor += paddedSize + 1; // remaining bytes are already 0x00
  }

  return { fileName: 'dialogue_en_sample.bin', data: buffer };
}

export function extractCombinedBinaryStrings(
  data: Uint8Array,
  options: Omit<ExtractOptions, 'encoding'>
): { strings: ExtractedString[]; truncated: boolean } {
  const maxTotal = options.maxResults ?? 12000;
  const utf8Res = extractStrings(data, {
    ...options,
    encoding: 'utf8',
    maxResults: maxTotal,
  });
  const utf16Res = extractStrings(data, {
    ...options,
    encoding: 'utf16le',
    maxResults: maxTotal,
  });

  // Merge non-overlapping ranges using sorted binary search (O(N log M) instead of O(N*M))
  const merged: ExtractedString[] = [...utf8Res.strings];
  const utf8Ranges: Array<[number, number]> = utf8Res.strings
    .map((s): [number, number] => [s.offset, s.offset + s.byteLength + s.terminatorLength])
    .sort((a, b) => a[0] - b[0]);

  const overlapsSorted = (start: number, end: number) => {
    let lo = 0;
    let hi = utf8Ranges.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const [os, oe] = utf8Ranges[mid];
      if (end <= os) {
        hi = mid - 1;
      } else if (start >= oe) {
        lo = mid + 1;
      } else {
        return true;
      }
    }
    return false;
  };

  for (const s of utf16Res.strings) {
    const start = s.offset;
    const end = s.offset + s.byteLength + s.terminatorLength;
    if (!overlapsSorted(start, end)) {
      merged.push(s);
    }
  }

  merged.sort((a, b) => a.offset - b.offset);
  const capped = merged.length > maxTotal ? merged.slice(0, maxTotal) : merged;

  return {
    strings: capped,
    truncated: utf8Res.truncated || utf16Res.truncated || merged.length > maxTotal,
  };
}

