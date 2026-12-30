import {
  extractPlaceholders,
  formatHexOffset,
  stripDiacritics,
  type ExtractedString,
  type SupportedEncoding,
} from './binEngine';
import {
  parseStructuredBinaryFormat,
  type BinaryFormatEntry,
  type BinaryFormatParseResult,
} from './binaryFormats';

export type GameFileFormat =
  | 'binary'
  | 'cosmosdb'
  | 'locres'
  | 'msbt'
  | 'bmg'
  | 'fmg'
  | 'json'
  | 'arb'
  | 'xcstrings'
  | 'xml'
  | 'xliff'
  | 'tmx'
  | 'qtts'
  | 'csv'
  | 'tsv'
  | 'po'
  | 'yaml'
  | 'toml'
  | 'ini'
  | 'strings'
  | 'rpy'
  | 'lua'
  | 'script'
  | 'srt'
  | 'ass'
  | 'tbl'
  | 'txt';

export const FORMAT_LABELS: Record<GameFileFormat, string> = {
  binary: 'Binário (.bin / .bim / dados)',
  cosmosdb: 'CosmosTextDB (Tabela Binária)',
  locres: 'Unreal Engine (.locres)',
  msbt: 'Nintendo MSBT (.msbt)',
  bmg: 'Nintendo BMG (.bmg)',
  fmg: 'FromSoftware FMG (.fmg)',
  json: 'JSON (estruturado)',
  arb: 'ARB (Flutter / UI)',
  xcstrings: 'Apple String Catalog (.xcstrings)',
  xml: 'XML / RESX / XAML / Android Strings',
  xliff: 'XLIFF (.xliff / .xlf)',
  tmx: 'TMX (Translation Memory)',
  qtts: 'Qt Translation Source (.ts)',
  csv: 'CSV (planilha)',
  tsv: 'TSV (tabulado)',
  po: 'Gettext PO / POT',
  yaml: 'YAML / YML',
  toml: 'TOML',
  ini: 'INI / CFG / LANG / LOC / Properties',
  strings: 'Apple Strings (.strings)',
  rpy: 'Ren’Py Script (.rpy)',
  lua: 'Lua (tabela de tradução)',
  script: 'Script VN / RPG (.ks / .dlg / .script)',
  srt: 'Legendas SRT / VTT / SUB',
  ass: 'Legendas ASS / SSA',
  tbl: 'Tabela ROM Hacking (.tbl)',
  txt: 'Texto puro (.txt / .md / .l10n)',
};

export interface StructuredEntry extends ExtractedString {
  keyLabel: string; // e.g., JSON path, CSV row/col, INI key, line number
  formatMeta?: {
    start?: number; // character start offset in source text
    end?: number; // character end offset in source text
    xmlEscaped?: boolean;
    jsonPath?: Array<string | number>;
    csvRow?: number;
    csvCol?: number;
    poEntryIndex?: number;
    quoteChar?: '"' | "'";
  };
  binaryMeta?: BinaryFormatEntry['binaryMeta'];
}

export interface UniversalParseResult {
  format: GameFileFormat;
  sourceText: string | null; // non-null for text-based formats
  entries: StructuredEntry[];
  detectedDelimiter?: string;
  csvHeaders?: string[];
  csvTargetCol?: number;
  lineEnding?: '\r\n' | '\n';
  isBinaryContainer?: boolean;
  binaryRebuild?: BinaryFormatParseResult['rebuild'];
}

const SKIP_JSON_KEYS = new Set([
  'id',
  'ids',
  'uuid',
  'guid',
  'key',
  'hash',
  'md5',
  'sha1',
  'sha256',
  'path',
  'filepath',
  'file',
  'filename',
  'url',
  'uri',
  'href',
  'src',
  'image',
  'img',
  'icon',
  'sprite',
  'texture',
  'audio',
  'sound',
  'music',
  'sfx',
  'bgm',
  'voice',
  'video',
  'font',
  'color',
  'colour',
  'hex',
  'version',
  'locale',
  'lang',
  'language',
  'code',
  'type',
  'class',
  'classname',
  'prefab',
  'shader',
  'material',
  'animation',
  'anim',
  'tag',
  'layer',
  'bone',
  'skeleton',
  'scene',
  'event',
  'command',
  'script',
  'regex',
  'format',
  'date',
  'timestamp',
  'createdat',
  'updatedat',
]);

const utf8Encoder = new TextEncoder();

export function utf8ByteLength(text: string): number {
  return utf8Encoder.encode(text).length;
}

function isTechnicalValue(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length === 0) return true;
  if (/^https?:\/\//i.test(trimmed)) return true;
  if (/^#[0-9a-f]{3,8}$/i.test(trimmed)) return true;
  if (/^[a-z0-9_/-]+\.(png|jpe?g|webp|gif|svg|wav|ogg|mp3|mp4|webm|json|xml|bin|dat|prefab|asset|atlas|ttf|otf|fnt|lua|cs|js)$/i.test(trimmed)) {
    return true;
  }
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmed)) {
    return true;
  }
  // Must contain at least one letter or CJK char
  if (!/[a-zA-Z\u00C0-\u024F\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]/.test(trimmed)) {
    return true;
  }
  // Pure snake_case or dotted identifier with no spaces (likely internal key)
  if (!trimmed.includes(' ') && /^[a-z0-9_.:/\\-]+$/i.test(trimmed) && (trimmed.includes('_') || trimmed.includes('/') || trimmed.includes('::'))) {
    return true;
  }
  return false;
}

export function detectTextFormat(fileName: string, data: Uint8Array): GameFileFormat {
  const lower = fileName.toLowerCase();
  const isText = looksLikePlainText(data);

  // If the file is binary, never misclassify it as JSON/XML/INI/etc.
  if (!isText) return 'binary';

  if (lower.endsWith('.arb')) return 'arb';
  if (lower.endsWith('.xcstrings')) return 'xcstrings';
  if (lower.endsWith('.json') || lower.endsWith('.l10n.json')) return 'json';
  if (lower.endsWith('.xliff') || lower.endsWith('.xlf')) return 'xliff';
  if (lower.endsWith('.tmx')) return 'tmx';
  if (lower.endsWith('.xml') || lower.endsWith('.resx') || lower.endsWith('.xaml')) {
    return 'xml';
  }
  if (lower.endsWith('.ts')) {
    const sample = decodeTextSmart(data.subarray(0, Math.min(data.length, 2048))).trimStart();
    if (sample.startsWith('<?xml') || sample.includes('<!DOCTYPE TS>') || sample.includes('<TS ')) {
      return 'qtts';
    }
    return 'txt';
  }
  if (lower.endsWith('.csv')) return 'csv';
  if (lower.endsWith('.tsv')) return 'tsv';
  if (lower.endsWith('.po') || lower.endsWith('.pot')) return 'po';
  if (lower.endsWith('.yaml') || lower.endsWith('.yml')) return 'yaml';
  if (lower.endsWith('.toml')) return 'toml';
  if (lower.endsWith('.strings')) return 'strings';
  if (
    lower.endsWith('.ini') ||
    lower.endsWith('.cfg') ||
    lower.endsWith('.properties') ||
    lower.endsWith('.lang') ||
    lower.endsWith('.lng') ||
    lower.endsWith('.loc') ||
    lower.endsWith('.inf')
  ) {
    return 'ini';
  }
  if (lower.endsWith('.rpy')) return 'rpy';
  if (lower.endsWith('.lua')) return 'lua';
  if (lower.endsWith('.ks') || lower.endsWith('.script') || lower.endsWith('.dlg')) {
    return 'script';
  }
  if (lower.endsWith('.ass') || lower.endsWith('.ssa')) return 'ass';
  if (lower.endsWith('.srt') || lower.endsWith('.vtt') || lower.endsWith('.sub')) return 'srt';
  if (lower.endsWith('.tbl')) return 'tbl';
  if (lower.endsWith('.txt') || lower.endsWith('.md') || lower.endsWith('.l10n')) return 'txt';

  // Content-based auto detection for unknown extensions (even .dat/.bin/.bim that are actually text!)
  const sample = decodeTextSmart(data.subarray(0, Math.min(data.length, 4096))).trimStart();
  if ((sample.startsWith('{') && sample.includes('":')) || (sample.startsWith('[') && sample.includes('{'))) {
    try {
      JSON.parse(decodeTextSmart(data));
      return 'json';
    } catch {
      // continue checking
    }
  }
  if (sample.includes('<xliff')) return 'xliff';
  if (sample.includes('<tmx')) return 'tmx';
  if (sample.includes('<!DOCTYPE TS>') || sample.includes('<TS ')) return 'qtts';
  if (sample.startsWith('<?xml') || (/^<[a-zA-Z][\w:-]*[\s>]/.test(sample) && sample.includes('</'))) {
    return 'xml';
  }
  if (/\bmsgid\s+"/.test(sample) && /\bmsgstr\s+"/.test(sample)) {
    return 'po';
  }
  if (/\[Script Info\]/i.test(sample) && /^Dialogue:/m.test(sample)) {
    return 'ass';
  }
  if (/^\d+\r?\n\d{2}:\d{2}:\d{2}[,.]\d{3}\s*-->\s*\d{2}:\d{2}:\d{2}[,.]\d{3}/.test(sample)) {
    return 'srt';
  }
  if (/^"[^"]+"\s*=\s*"[^"]*";/m.test(sample)) {
    return 'strings';
  }
  if (/^\[[^\]\r\n]+\]\s*\r?\n[^=\r\n]+=/m.test(sample)) {
    return 'ini';
  }
  if (/^[a-zA-Z0-9_.-]+:\s+["']?[^\r\n]+/m.test(sample) && !sample.startsWith('http')) {
    return 'yaml';
  }

  return 'binary';
}

export function looksLikePlainText(data: Uint8Array): boolean {
  if (data.length === 0) return false;
  // BOM check
  if (data.length >= 2 && ((data[0] === 0xff && data[1] === 0xfe) || (data[0] === 0xfe && data[1] === 0xff))) {
    return true;
  }
  if (data.length >= 3 && data[0] === 0xef && data[1] === 0xbb && data[2] === 0xbf) {
    return true;
  }
  const sampleLen = Math.min(data.length, 8192);
  let zeroCount = 0;
  let badControl = 0;
  for (let i = 0; i < sampleLen; i++) {
    const b = data[i];
    if (b === 0) zeroCount++;
    else if (b < 0x09 || (b > 0x0d && b < 0x20)) badControl++;
  }
  if (zeroCount > sampleLen * 0.02) return false;
  if (badControl > sampleLen * 0.01) return false;
  return true;
}

export function decodeTextSmart(data: Uint8Array): string {
  if (data.length >= 2 && data[0] === 0xff && data[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(data.subarray(2));
  }
  if (data.length >= 2 && data[0] === 0xfe && data[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(data.subarray(2));
  }
  if (data.length >= 3 && data[0] === 0xef && data[1] === 0xbb && data[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(data.subarray(3));
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    return new TextDecoder('windows-1252').decode(data);
  }
}

function makeEntry(
  id: string,
  index: number,
  keyLabel: string,
  original: string,
  encoding: SupportedEncoding,
  formatMeta?: StructuredEntry['formatMeta']
): StructuredEntry {
  return {
    id,
    offset: index,
    byteLength: utf8ByteLength(original),
    terminatorLength: 0,
    nullTerminated: false,
    encoding,
    original,
    translation: '',
    placeholders: extractPlaceholders(original),
    score: 80,
    keyLabel,
    formatMeta,
  };
}

// ---------- JSON ----------
function parseJsonFile(sourceText: string): UniversalParseResult {
  const parsed = JSON.parse(sourceText);
  const entries: StructuredEntry[] = [];
  let idx = 0;

  const walk = (node: unknown, path: Array<string | number>, lastKey: string) => {
    if (typeof node === 'string') {
      if (SKIP_JSON_KEYS.has(lastKey.toLowerCase())) return;
      if (isTechnicalValue(node)) return;
      const keyLabel = path
        .map((p) => (typeof p === 'number' ? `[${p}]` : p))
        .join('.')
        .replace(/\.\[/g, '[');
      entries.push(
        makeEntry(`json:${keyLabel}:${idx}`, idx, keyLabel || `item_${idx}`, node, 'utf8', {
          jsonPath: [...path],
        })
      );
      idx++;
    } else if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        walk(node[i], [...path, i], lastKey);
      }
    } else if (node && typeof node === 'object') {
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        walk(v, [...path, k], k);
      }
    }
  };

  walk(parsed, [], '');
  return { format: 'json', sourceText, entries };
}

function rebuildJsonFile(sourceText: string, entries: StructuredEntry[]): string {
  const parsed = JSON.parse(sourceText);
  const indentMatch = sourceText.match(/\n([ \t]+)"/);
  const indent = indentMatch ? indentMatch[1] : 2;

  for (const entry of entries) {
    if (!entry.translation || !entry.formatMeta?.jsonPath) continue;
    const path = entry.formatMeta.jsonPath;
    if (path.length === 0) continue;
    let target: Record<string | number, unknown> = parsed;
    for (let i = 0; i < path.length - 1; i++) {
      target = target[path[i]] as Record<string | number, unknown>;
      if (!target) break;
    }
    if (target) {
      target[path[path.length - 1]] = entry.translation;
    }
  }

  return JSON.stringify(parsed, null, indent);
}

// ---------- XML ----------
function unescapeXml(str: string): string {
  return str
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function parseXmlFile(sourceText: string): UniversalParseResult {
  const entries: StructuredEntry[] = [];
  const regex = />([^<]+)</g;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = regex.exec(sourceText)) !== null) {
    const raw = match[1];
    const trimmed = raw.trim();
    if (!trimmed || isTechnicalValue(unescapeXml(trimmed))) continue;

    // Extract surrounding leading/trailing whitespace so indentation is preserved
    const leadingWs = raw.match(/^\s*/)?.[0].length ?? 0;
    const trailingWs = raw.match(/\s*$/)?.[0].length ?? 0;
    const start = match.index + 1 + leadingWs;
    const end = match.index + 1 + raw.length - trailingWs;
    const decoded = unescapeXml(trimmed);

    // Grab nearest preceding tag name for a friendly label
    const before = sourceText.slice(Math.max(0, match.index - 80), match.index);
    const tagMatch = before.match(/<([\w:-]+)(?:\s[^>]*)?$/);
    const label = tagMatch ? `<${tagMatch[1]}>` : `Nó #${idx + 1}`;

    entries.push(
      makeEntry(`xml:${start}:${idx}`, idx, `${label} @ ${idx + 1}`, decoded, 'utf8', {
        start,
        end,
        xmlEscaped: true,
      })
    );
    idx++;
  }

  return { format: 'xml', sourceText, entries };
}

// ---------- CSV / TSV ----------
function parseDelimitedRows(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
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
      } else if (ch === delimiter) {
        row.push(cell);
        cell = '';
      } else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && next === '\n') i++;
        row.push(cell);
        rows.push(row);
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
  return rows;
}

function detectCsvDelimiter(sourceText: string): string {
  const firstLine = sourceText.split(/\r?\n/, 1)[0] || '';
  let inQuotes = false;
  let commas = 0;
  let semicolons = 0;
  for (let i = 0; i < firstLine.length; i++) {
    const ch = firstLine[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes) {
      if (ch === ',') commas++;
      else if (ch === ';') semicolons++;
    }
  }
  return semicolons > commas ? ';' : ',';
}

function parseCsvLikeFile(sourceText: string, format: 'csv' | 'tsv'): UniversalParseResult {
  const delimiter = format === 'tsv' ? '\t' : detectCsvDelimiter(sourceText);
  const lineEnding = sourceText.includes('\r\n') ? '\r\n' : '\n';
  const rows = parseDelimitedRows(sourceText, delimiter);
  const entries: StructuredEntry[] = [];

  if (rows.length === 0) {
    return { format, sourceText, entries, detectedDelimiter: delimiter, lineEnding };
  }

  const header = rows[0];
  const preferredCols = ['en', 'english', 'en-us', 'en_us', 'source', 'text', 'dialogue', 'dialog', 'value', 'description', 'string', 'label', 'content'];
  let targetCol = -1;
  for (let c = 0; c < header.length; c++) {
    const h = header[c].trim().toLowerCase();
    if (preferredCols.includes(h)) {
      targetCol = c;
      break;
    }
  }

  // Fallback: pick column with highest average text length that looks readable
  if (targetCol === -1) {
    let bestScore = -1;
    for (let c = 0; c < header.length; c++) {
      let score = 0;
      const sampleRows = Math.min(rows.length, 40);
      for (let r = 1; r < sampleRows; r++) {
        const val = rows[r][c] || '';
        if (!isTechnicalValue(val)) {
          score += val.length + (val.includes(' ') ? 20 : 0);
        }
      }
      if (score > bestScore) {
        bestScore = score;
        targetCol = c;
      }
    }
  }

  if (targetCol < 0) targetCol = Math.max(0, header.length - 1);

  for (let r = 1; r < rows.length; r++) {
    const val = rows[r][targetCol] ?? '';
    if (!val.trim() || isTechnicalValue(val)) continue;
    const keyHint = targetCol > 0 && rows[r][0] ? rows[r][0].slice(0, 28) : `Linha ${r + 1}`;
    entries.push(
      makeEntry(`${format}:${r}:${targetCol}`, r, keyHint, val, 'utf8', {
        csvRow: r,
        csvCol: targetCol,
      })
    );
  }

  return {
    format,
    sourceText,
    entries,
    detectedDelimiter: delimiter,
    csvHeaders: header,
    csvTargetCol: targetCol,
    lineEnding,
  };
}

function rebuildCsvLikeFile(result: UniversalParseResult, entries: StructuredEntry[]): string {
  const delimiter = result.detectedDelimiter || (result.format === 'tsv' ? '\t' : ',');
  const eol = result.lineEnding || '\n';
  const rows = parseDelimitedRows(result.sourceText || '', delimiter);

  for (const entry of entries) {
    if (!entry.translation || entry.formatMeta?.csvRow === undefined || entry.formatMeta?.csvCol === undefined) {
      continue;
    }
    const { csvRow, csvCol } = entry.formatMeta;
    if (rows[csvRow] && csvCol < rows[csvRow].length) {
      rows[csvRow][csvCol] = entry.translation;
    }
  }

  return rows
    .map((row) =>
      row
        .map((cell) => {
          if (delimiter === '\t') return cell.replace(/\t/g, ' ');
          if (cell.includes('"') || cell.includes(delimiter) || cell.includes('\n') || cell.includes('\r')) {
            return `"${cell.replace(/"/g, '""')}"`;
          }
          return cell;
        })
        .join(delimiter)
    )
    .join(eol);
}

// ---------- PO / POT ----------
function unescapePoString(s: string): string {
  return s
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, '\\');
}

function escapePoString(s: string): string {
  return s
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t')
    .replace(/\n/g, '\\n');
}

function parsePoFile(sourceText: string): UniversalParseResult {
  const entries: StructuredEntry[] = [];
  const regex = /(msgid\s+(?:"(?:\\.|[^"\\])*"\s*)+)(msgstr\s+)("(?:\\.|[^"\\])*"(?:\s*"(?:\\.|[^"\\])*")*)/g;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = regex.exec(sourceText)) !== null) {
    const msgidBlock = match[1];
    const msgstrPrefix = match[2];
    const msgstrBlock = match[3];

    const extractQuoted = (block: string) => {
      const parts: string[] = [];
      const qRegex = /"((?:\\.|[^"\\])*)"/g;
      let qm: RegExpExecArray | null;
      while ((qm = qRegex.exec(block)) !== null) {
        parts.push(unescapePoString(qm[1]));
      }
      return parts.join('');
    };

    const msgid = extractQuoted(msgidBlock);
    if (!msgid.trim()) continue; // skip PO metadata header entry

    const start = match.index + msgidBlock.length + msgstrPrefix.length;
    const end = start + msgstrBlock.length;
    const existing = extractQuoted(msgstrBlock);

    const entry = makeEntry(`po:${idx}`, idx, `Entrada #${idx + 1}`, msgid, 'utf8', {
      start,
      end,
      poEntryIndex: idx,
    });
    if (existing && existing !== msgid) {
      entry.translation = existing;
    }
    entries.push(entry);
    idx++;
  }

  return { format: 'po', sourceText, entries };
}

// ---------- INI / CFG / PROPERTIES / LANG ----------
function parseIniFile(sourceText: string): UniversalParseResult {
  const entries: StructuredEntry[] = [];
  const lineEnding = sourceText.includes('\r\n') ? '\r\n' : '\n';
  let cursor = 0;
  let currentSection = '';
  let idx = 0;

  const lines = sourceText.split(/(?<=\n)/);
  for (const fullLine of lines) {
    const lineNoNl = fullLine.replace(/\r?\n$/, '');
    const trimmed = lineNoNl.trim();

    if (trimmed.startsWith('[') && trimmed.endsWith(']') && trimmed.length > 2) {
      currentSection = trimmed.slice(1, -1).trim();
    } else if (trimmed && !trimmed.startsWith(';') && !trimmed.startsWith('#') && !trimmed.startsWith('//')) {
      const eqIdx = lineNoNl.indexOf('=');
      if (eqIdx > 0) {
        const key = lineNoNl.slice(0, eqIdx).trim();
        const rawVal = lineNoNl.slice(eqIdx + 1);
        const leadingWs = rawVal.match(/^\s*/)?.[0].length ?? 0;
        const trailingWs = rawVal.match(/\s*$/)?.[0].length ?? 0;
        const valTrim = rawVal.trim();

        if (valTrim && !isTechnicalValue(valTrim)) {
          let isQuoted = false;
          let start = cursor + eqIdx + 1 + leadingWs;
          let end = cursor + eqIdx + 1 + rawVal.length - trailingWs;
          let cleanVal = valTrim;

          if (
            (valTrim.startsWith('"') && valTrim.endsWith('"') && valTrim.length >= 2) ||
            (valTrim.startsWith("'") && valTrim.endsWith("'") && valTrim.length >= 2)
          ) {
            isQuoted = true;
            start += 1;
            end -= 1;
            cleanVal = valTrim.slice(1, -1);
          }

          void isQuoted;
          const label = currentSection ? `[${currentSection}] ${key}` : key;
          entries.push(makeEntry(`ini:${idx}:${label}`, idx, label, cleanVal, 'utf8', { start, end }));
          idx++;
        }
      }
    }

    cursor += fullLine.length;
  }

  return { format: 'ini', sourceText, entries, lineEnding };
}

// ---------- REN'PY (.rpy) ----------
function parseRpyFile(sourceText: string): UniversalParseResult {
  const entries: StructuredEntry[] = [];
  const lineEnding = sourceText.includes('\r\n') ? '\r\n' : '\n';
  const lines = sourceText.split(/(?<=\n)/);
  let cursor = 0;
  let idx = 0;

  for (let lineNum = 0; lineNum < lines.length; lineNum++) {
    const fullLine = lines[lineNum];
    const line = fullLine.replace(/\r?\n$/, '');
    const trimmed = line.trim();

    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('old ')) {
      cursor += fullLine.length;
      continue;
    }

    // Match: optional speaker + quoted string (dialogue, new "...", menu choice "...")
    const m = line.match(/^(\s*(?:[\w.]+\s+|new\s+)?)"((?:\\.|[^"\\])+)"(\s*:|\s+with\b.*|\s*#.*|\s*)$/);
    if (m) {
      const prefixLen = m[1].length + 1;
      const content = m[2];
      if (!isTechnicalValue(content) && !content.startsWith('game/') && !content.startsWith('images/')) {
        const start = cursor + prefixLen;
        const end = start + content.length;
        const label = m[1].trim() || `Linha ${lineNum + 1}`;
        entries.push(
          makeEntry(`rpy:${lineNum}:${idx}`, idx, label, content, 'utf8', { start, end })
        );
        idx++;
      }
    }

    cursor += fullLine.length;
  }

  return { format: 'rpy', sourceText, entries, lineEnding };
}

// ---------- SRT / VTT ----------
function parseSrtFile(sourceText: string): UniversalParseResult {
  const entries: StructuredEntry[] = [];
  const lineEnding = sourceText.includes('\r\n') ? '\r\n' : '\n';
  const lines = sourceText.split(/(?<=\n)/);
  let cursor = 0;
  let idx = 0;

  for (let lineNum = 0; lineNum < lines.length; lineNum++) {
    const fullLine = lines[lineNum];
    const line = fullLine.replace(/\r?\n$/, '');
    const trimmed = line.trim();

    const isMeta =
      !trimmed ||
      trimmed === 'WEBVTT' ||
      /^\d+$/.test(trimmed) ||
      /^\d{2}:\d{2}:\d{2}[,.]\d{3}\s*-->/.test(trimmed) ||
      /^\d{2}:\d{2}[,.]\d{3}\s*-->/.test(trimmed);

    if (!isMeta) {
      const leadingWs = line.match(/^\s*/)?.[0].length ?? 0;
      const trailingWs = line.match(/\s*$/)?.[0].length ?? 0;
      const start = cursor + leadingWs;
      const end = cursor + line.length - trailingWs;
      entries.push(
        makeEntry(`srt:${lineNum}:${idx}`, idx, `Linha ${lineNum + 1}`, trimmed, 'utf8', {
          start,
          end,
        })
      );
      idx++;
    }
    cursor += fullLine.length;
  }

  return { format: 'srt', sourceText, entries, lineEnding };
}

// ---------- TXT ----------
function parseTxtFile(sourceText: string): UniversalParseResult {
  const entries: StructuredEntry[] = [];
  const lineEnding = sourceText.includes('\r\n') ? '\r\n' : '\n';
  const lines = sourceText.split(/(?<=\n)/);
  let cursor = 0;
  let idx = 0;

  for (let lineNum = 0; lineNum < lines.length; lineNum++) {
    const fullLine = lines[lineNum];
    const line = fullLine.replace(/\r?\n$/, '');
    const trimmed = line.trim();

    if (trimmed && !isTechnicalValue(trimmed)) {
      const leadingWs = line.match(/^\s*/)?.[0].length ?? 0;
      const trailingWs = line.match(/\s*$/)?.[0].length ?? 0;
      const start = cursor + leadingWs;
      const end = cursor + line.length - trailingWs;
      entries.push(
        makeEntry(`txt:${lineNum}:${idx}`, idx, `Linha ${lineNum + 1}`, trimmed, 'utf8', {
          start,
          end,
        })
      );
      idx++;
    }
    cursor += fullLine.length;
  }

  return { format: 'txt', sourceText, entries, lineEnding };
}

// ---------- ARB (Flutter / Dart) ----------
function parseArbFile(sourceText: string): UniversalParseResult {
  const parsed = JSON.parse(sourceText) as Record<string, unknown>;
  const entries: StructuredEntry[] = [];
  let idx = 0;
  for (const [key, val] of Object.entries(parsed)) {
    if (key.startsWith('@') || typeof val !== 'string') continue;
    if (!val.trim() || isTechnicalValue(val)) continue;
    entries.push(
      makeEntry(`arb:${key}:${idx}`, idx, key, val, 'utf8', { jsonPath: [key] })
    );
    idx++;
  }
  return { format: 'arb', sourceText, entries };
}

// ---------- Apple String Catalog (.xcstrings) ----------
function parseXcstringsFile(sourceText: string): UniversalParseResult {
  const parsed = JSON.parse(sourceText) as {
    sourceLanguage?: string;
    strings?: Record<string, { localizations?: Record<string, { stringUnit?: { value?: string } }> }>;
  };
  const entries: StructuredEntry[] = [];
  let idx = 0;
  const stringsObj = parsed.strings || {};
  for (const [key, item] of Object.entries(stringsObj)) {
    const locs = item?.localizations;
    if (locs && typeof locs === 'object') {
      for (const [lang, loc] of Object.entries(locs)) {
        const val = loc?.stringUnit?.value;
        if (typeof val === 'string' && val.trim() && !isTechnicalValue(val)) {
          entries.push(
            makeEntry(`xcstrings:${key}:${lang}:${idx}`, idx, `${key} [${lang}]`, val, 'utf8', {
              jsonPath: ['strings', key, 'localizations', lang, 'stringUnit', 'value'],
            })
          );
          idx++;
        }
      }
    }
  }
  if (entries.length === 0) {
    return { ...parseJsonFile(sourceText), format: 'xcstrings' };
  }
  return { format: 'xcstrings', sourceText, entries };
}

// ---------- XLIFF / TMX / Qt TS ----------
function parseTaggedTranslationFile(
  sourceText: string,
  format: 'xliff' | 'tmx' | 'qtts',
  tagName: string
): UniversalParseResult {
  const entries: StructuredEntry[] = [];
  const regex = new RegExp(`<${tagName}(\\s[^>]*)?>([^<]*)</${tagName}>`, 'gi');
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = regex.exec(sourceText)) !== null) {
    const attrs = match[1] || '';
    const inner = match[2];
    const openEnd = match.index + `<${tagName}${attrs}>`.length;
    const start = openEnd;
    const end = openEnd + inner.length;
    const decoded = unescapeXml(inner.trim());

    // Grab nearest preceding <source> if target/translation is empty
    if (!decoded) {
      const before = sourceText.slice(Math.max(0, match.index - 400), match.index);
      const srcMatch = before.match(/<source[^>]*>([\s\S]*?)<\/source>/i);
      const srcText = srcMatch ? unescapeXml(srcMatch[1].trim()) : '';
      if (!srcText || isTechnicalValue(srcText)) continue;
      entries.push(
        makeEntry(`${format}:${start}:${idx}`, idx, `${tagName} #${idx + 1}`, srcText, 'utf8', {
          start,
          end,
          xmlEscaped: true,
        })
      );
      idx++;
      continue;
    }

    if (isTechnicalValue(decoded)) continue;
    entries.push(
      makeEntry(`${format}:${start}:${idx}`, idx, `${tagName} #${idx + 1}`, decoded, 'utf8', {
        start,
        end,
        xmlEscaped: true,
      })
    );
    idx++;
  }

  if (entries.length === 0) {
    return { ...parseXmlFile(sourceText), format };
  }
  return { format, sourceText, entries };
}

// ---------- YAML / YML ----------
function parseYamlFile(sourceText: string): UniversalParseResult {
  const entries: StructuredEntry[] = [];
  const lineEnding = sourceText.includes('\r\n') ? '\r\n' : '\n';
  const lines = sourceText.split(/(?<=\n)/);
  const stack: Array<{ indent: number; key: string }> = [];
  let cursor = 0;
  let idx = 0;

  for (const fullLine of lines) {
    const line = fullLine.replace(/\r?\n$/, '');
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed === '---' || trimmed === '...') {
      cursor += fullLine.length;
      continue;
    }

    const indent = line.match(/^\s*/)?.[0].length ?? 0;
    const kv = line.match(/^(\s*)([a-zA-Z0-9_.\-"/']+)\s*:\s*(.*)$/);
    if (kv) {
      const key = kv[2].replace(/^['"]|['"]$/g, '');
      const rawVal = kv[3];
      while (stack.length > 0 && stack[stack.length - 1].indent >= indent) {
        stack.pop();
      }
      if (!rawVal.trim() || rawVal.trim() === '|' || rawVal.trim() === '>') {
        stack.push({ indent, key });
      } else if (!rawVal.trim().startsWith('#')) {
        const leadingWs = rawVal.match(/^\s*/)?.[0].length ?? 0;
        const valTrim = rawVal.trim();
        const valOffsetInLine = kv[1].length + kv[2].length + line.slice(kv[1].length + kv[2].length).indexOf(':') + 1 + leadingWs;
        let start = cursor + valOffsetInLine;
        let end = start + valTrim.length;
        let clean = valTrim;
        let quoteChar: '"' | "'" | undefined;

        if (
          (valTrim.startsWith('"') && valTrim.endsWith('"') && valTrim.length >= 2) ||
          (valTrim.startsWith("'") && valTrim.endsWith("'") && valTrim.length >= 2)
        ) {
          quoteChar = valTrim[0] as '"' | "'";
          start += 1;
          end -= 1;
          clean = valTrim.slice(1, -1);
        } else {
          // Strip inline comment if unquoted
          const cIdx = valTrim.indexOf(' #');
          if (cIdx > 0) {
            clean = valTrim.slice(0, cIdx).trimEnd();
            end = start + clean.length;
          }
        }

        if (
          clean &&
          !/^(true|false|null|~|-?\d+(?:\.\d+)?)$/i.test(clean) &&
          !isTechnicalValue(clean)
        ) {
          const fullKey = [...stack.map((s) => s.key), key].join('.');
          entries.push(
            makeEntry(`yaml:${idx}:${fullKey}`, idx, fullKey, clean, 'utf8', {
              start,
              end,
              quoteChar,
            })
          );
          idx++;
        }
      }
    }
    cursor += fullLine.length;
  }

  return { format: 'yaml', sourceText, entries, lineEnding };
}

// ---------- TOML ----------
function parseTomlFile(sourceText: string): UniversalParseResult {
  const entries: StructuredEntry[] = [];
  const lineEnding = sourceText.includes('\r\n') ? '\r\n' : '\n';
  const lines = sourceText.split(/(?<=\n)/);
  let section = '';
  let cursor = 0;
  let idx = 0;

  for (const fullLine of lines) {
    const line = fullLine.replace(/\r?\n$/, '');
    const trimmed = line.trim();
    if (trimmed.startsWith('[') && trimmed.endsWith(']') && !trimmed.startsWith('[[')) {
      section = trimmed.slice(1, -1).trim();
    } else if (trimmed && !trimmed.startsWith('#')) {
      const m = line.match(/^(\s*[\w.\-"']+\s*=\s*)(["'])((?:\\.|(?!\2)[^\\])*)\2/);
      if (m) {
        const content = m[3];
        if (content.trim() && !isTechnicalValue(content)) {
          const start = cursor + m[1].length + 1;
          const end = start + content.length;
          const key = m[1].split('=')[0].trim().replace(/^['"]|['"]$/g, '');
          const label = section ? `[${section}] ${key}` : key;
          entries.push(
            makeEntry(`toml:${idx}:${label}`, idx, label, content, 'utf8', {
              start,
              end,
              quoteChar: m[2] as '"' | "'",
            })
          );
          idx++;
        }
      }
    }
    cursor += fullLine.length;
  }

  return { format: 'toml', sourceText, entries, lineEnding };
}

// ---------- Apple .strings ----------
function parseAppleStringsFile(sourceText: string): UniversalParseResult {
  const entries: StructuredEntry[] = [];
  const regex = /"((?:\\.|[^"\\])*)"\s*=\s*"((?:\\.|[^"\\])*)"\s*;/g;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = regex.exec(sourceText)) !== null) {
    const key = match[1];
    const value = match[2];
    if (!value.trim() || isTechnicalValue(value)) continue;
    const eqPos = match[0].indexOf('=');
    const valQuotePos = match[0].indexOf('"', eqPos);
    const start = match.index + valQuotePos + 1;
    const end = start + value.length;
    entries.push(
      makeEntry(`strings:${idx}:${key}`, idx, key.slice(0, 48), unescapePoString(value), 'utf8', {
        start,
        end,
        quoteChar: '"',
      })
    );
    idx++;
  }
  return { format: 'strings', sourceText, entries };
}

// ---------- Lua Localization Tables ----------
function parseLuaFile(sourceText: string): UniversalParseResult {
  const entries: StructuredEntry[] = [];
  const regex = /(\[?"?[\w.]+"?\]?\s*=\s*)(["'])((?:\\.|(?!\2)[^\\])*)\2/g;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = regex.exec(sourceText)) !== null) {
    const rawKey = match[1].replace(/\s*=\s*$/, '').replace(/^\[?["']?|["']?\]?$/g, '');
    const content = match[3];
    if (!content.trim() || isTechnicalValue(content)) continue;
    const start = match.index + match[1].length + 1;
    const end = start + content.length;
    entries.push(
      makeEntry(`lua:${idx}:${rawKey}`, idx, rawKey || `Str #${idx + 1}`, unescapePoString(content), 'utf8', {
        start,
        end,
        quoteChar: match[2] as '"' | "'",
      })
    );
    idx++;
  }
  return { format: 'lua', sourceText, entries };
}

// ---------- VN / RPG Scripts (.ks, .script, .dlg) ----------
function parseScriptFile(sourceText: string): UniversalParseResult {
  const entries: StructuredEntry[] = [];
  const lineEnding = sourceText.includes('\r\n') ? '\r\n' : '\n';
  const lines = sourceText.split(/(?<=\n)/);
  let cursor = 0;
  let idx = 0;

  for (let lineNum = 0; lineNum < lines.length; lineNum++) {
    const fullLine = lines[lineNum];
    const line = fullLine.replace(/\r?\n$/, '');
    const trimmed = line.trim();

    if (!trimmed || trimmed.startsWith(';') || trimmed.startsWith('//') || trimmed.startsWith('#') || trimmed.startsWith('*') || trimmed.startsWith('@')) {
      cursor += fullLine.length;
      continue;
    }

    // KiriKiri/Tyrano dialogue lines (ignoring [tag] lines with no text outside brackets)
    const strippedTags = trimmed.replace(/\[[^\]]+\]/g, '').trim();
    if (strippedTags && !isTechnicalValue(strippedTags)) {
      const quoted = line.match(/"((?:\\.|[^"\\])+)"/);
      if (quoted && quoted[1].trim() && !isTechnicalValue(quoted[1])) {
        const start = cursor + line.indexOf(quoted[0]) + 1;
        const end = start + quoted[1].length;
        entries.push(
          makeEntry(`script:${lineNum}:${idx}`, idx, `Linha ${lineNum + 1}`, quoted[1], 'utf8', {
            start,
            end,
            quoteChar: '"',
          })
        );
        idx++;
      } else if (!trimmed.startsWith('[')) {
        const leadingWs = line.match(/^\s*/)?.[0].length ?? 0;
        const trailingWs = line.match(/\s*$/)?.[0].length ?? 0;
        const start = cursor + leadingWs;
        const end = cursor + line.length - trailingWs;
        entries.push(
          makeEntry(`script:${lineNum}:${idx}`, idx, `Linha ${lineNum + 1}`, trimmed, 'utf8', {
            start,
            end,
          })
        );
        idx++;
      }
    }
    cursor += fullLine.length;
  }

  return { format: 'script', sourceText, entries, lineEnding };
}

// ---------- ASS / SSA Subtitles ----------
function parseAssFile(sourceText: string): UniversalParseResult {
  const entries: StructuredEntry[] = [];
  const lineEnding = sourceText.includes('\r\n') ? '\r\n' : '\n';
  const lines = sourceText.split(/(?<=\n)/);
  let cursor = 0;
  let idx = 0;

  for (let lineNum = 0; lineNum < lines.length; lineNum++) {
    const fullLine = lines[lineNum];
    const line = fullLine.replace(/\r?\n$/, '');
    if (line.startsWith('Dialogue:')) {
      let commas = 0;
      let textPos = -1;
      for (let i = 0; i < line.length; i++) {
        if (line[i] === ',') {
          commas++;
          if (commas === 9) {
            textPos = i + 1;
            break;
          }
        }
      }
      if (textPos >= 0 && textPos < line.length) {
        const text = line.slice(textPos);
        if (text.trim()) {
          entries.push(
            makeEntry(`ass:${lineNum}:${idx}`, idx, `Fala #${idx + 1}`, text, 'utf8', {
              start: cursor + textPos,
              end: cursor + line.length,
            })
          );
          idx++;
        }
      }
    }
    cursor += fullLine.length;
  }

  return { format: 'ass', sourceText, entries, lineEnding };
}

// ---------- ROM Hacking .tbl ----------
function parseTblFile(sourceText: string): UniversalParseResult {
  const entries: StructuredEntry[] = [];
  const lineEnding = sourceText.includes('\r\n') ? '\r\n' : '\n';
  const lines = sourceText.split(/(?<=\n)/);
  let cursor = 0;
  let idx = 0;

  for (let lineNum = 0; lineNum < lines.length; lineNum++) {
    const fullLine = lines[lineNum];
    const line = fullLine.replace(/\r?\n$/, '');
    const eq = line.indexOf('=');
    if (eq > 0 && /^[0-9a-fA-F]+$/.test(line.slice(0, eq).trim())) {
      const hex = line.slice(0, eq).trim();
      const val = line.slice(eq + 1);
      if (val.length > 0) {
        entries.push(
          makeEntry(`tbl:${lineNum}:${hex}`, idx, `0x${hex.toUpperCase()}`, val, 'utf8', {
            start: cursor + eq + 1,
            end: cursor + line.length,
          })
        );
        idx++;
      }
    }
    cursor += fullLine.length;
  }
  return { format: 'tbl', sourceText, entries, lineEnding };
}

export function isStructuredBinaryFormat(format: GameFileFormat): boolean {
  return (
    format === 'cosmosdb' ||
    format === 'locres' ||
    format === 'msbt' ||
    format === 'bmg' ||
    format === 'fmg'
  );
}

export function parseStructuredGameFile(
  fileName: string,
  data: Uint8Array
): UniversalParseResult | null {
  // 1. Check dedicated structured binary game text formats first!
  const binResult = parseStructuredBinaryFormat(fileName, data);
  if (binResult && binResult.entries.length > 0) {
    return {
      format: binResult.kind,
      sourceText: null,
      entries: binResult.entries.map((e) => ({ ...e })),
      isBinaryContainer: true,
      binaryRebuild: binResult.rebuild,
    };
  }

  // 2. Check structured text formats (safely gated by looksLikePlainText)
  const format = detectTextFormat(fileName, data);
  if (format === 'binary') return null;

  const sourceText = decodeTextSmart(data);

  try {
    switch (format) {
      case 'json':
        return parseJsonFile(sourceText);
      case 'arb':
        return parseArbFile(sourceText);
      case 'xcstrings':
        return parseXcstringsFile(sourceText);
      case 'xml':
        return parseXmlFile(sourceText);
      case 'xliff':
        return parseTaggedTranslationFile(sourceText, 'xliff', 'target');
      case 'tmx':
        return parseTaggedTranslationFile(sourceText, 'tmx', 'seg');
      case 'qtts':
        return parseTaggedTranslationFile(sourceText, 'qtts', 'translation');
      case 'csv':
        return parseCsvLikeFile(sourceText, 'csv');
      case 'tsv':
        return parseCsvLikeFile(sourceText, 'tsv');
      case 'po':
        return parsePoFile(sourceText);
      case 'yaml':
        return parseYamlFile(sourceText);
      case 'toml':
        return parseTomlFile(sourceText);
      case 'ini':
        return parseIniFile(sourceText);
      case 'strings':
        return parseAppleStringsFile(sourceText);
      case 'rpy':
        return parseRpyFile(sourceText);
      case 'lua':
        return parseLuaFile(sourceText);
      case 'script':
        return parseScriptFile(sourceText);
      case 'srt':
        return parseSrtFile(sourceText);
      case 'ass':
        return parseAssFile(sourceText);
      case 'tbl':
        return parseTblFile(sourceText);
      case 'txt':
        return parseTxtFile(sourceText);
      default:
        return null;
    }
  } catch {
    // Graceful fallback if e.g. malformed JSON
    return parseTxtFile(sourceText);
  }
}

function applySpanReplacements(
  sourceText: string,
  entries: StructuredEntry[],
  transform: (entry: StructuredEntry) => string
): string {
  const edits = entries
    .filter(
      (e) =>
        e.translation &&
        e.translation !== e.original &&
        e.formatMeta?.start !== undefined &&
        e.formatMeta?.end !== undefined
    )
    .sort((a, b) => (a.formatMeta!.start ?? 0) - (b.formatMeta!.start ?? 0));

  if (edits.length === 0) return sourceText;

  // O(N) forward chunk builder (avoids O(N^2) string slicing on large game scripts)
  const chunks: string[] = [];
  let cursor = 0;
  for (const edit of edits) {
    const start = edit.formatMeta!.start!;
    const end = edit.formatMeta!.end!;
    if (start < cursor || end < start || end > sourceText.length) continue;
    if (start > cursor) chunks.push(sourceText.slice(cursor, start));
    chunks.push(transform(edit));
    cursor = end;
  }
  if (cursor < sourceText.length) {
    chunks.push(sourceText.slice(cursor));
  }
  return chunks.join('');
}

function escapeRpyString(text: string): string {
  return text
    .replace(/(?<!\\)"/g, '\\"')
    .replace(/\r\n|\r|\n/g, '\\n');
}

export function rebuildStructuredBinary(
  result: UniversalParseResult,
  originalData: Uint8Array,
  entries: StructuredEntry[],
  stripAccents = false
): Uint8Array | null {
  if (!result.isBinaryContainer || !result.binaryRebuild) return null;
  return result.binaryRebuild(originalData, entries, stripAccents);
}

export function rebuildStructuredFile(
  result: UniversalParseResult,
  entries: StructuredEntry[],
  stripAccents = false
): string {
  const clean = (s: string) => (stripAccents ? stripDiacritics(s) : s);

  const preparedEntries = entries.map((e) =>
    e.translation ? { ...e, translation: clean(e.translation) } : e
  );

  if (
    (result.format === 'json' || result.format === 'arb' || result.format === 'xcstrings') &&
    result.sourceText
  ) {
    return rebuildJsonFile(result.sourceText, preparedEntries);
  }
  if ((result.format === 'csv' || result.format === 'tsv') && result.sourceText) {
    return rebuildCsvLikeFile(result, preparedEntries);
  }
  if (
    (result.format === 'xml' ||
      result.format === 'xliff' ||
      result.format === 'tmx' ||
      result.format === 'qtts') &&
    result.sourceText
  ) {
    return applySpanReplacements(result.sourceText, preparedEntries, (e) =>
      escapeXml(e.translation)
    );
  }
  if (result.format === 'po' && result.sourceText) {
    return applySpanReplacements(result.sourceText, preparedEntries, (e) =>
      `"${escapePoString(e.translation)}"`
    );
  }
  if ((result.format === 'rpy' || result.format === 'strings' || result.format === 'lua') && result.sourceText) {
    return applySpanReplacements(result.sourceText, preparedEntries, (e) =>
      escapeRpyString(e.translation)
    );
  }
  if (result.format === 'yaml' && result.sourceText) {
    return applySpanReplacements(result.sourceText, preparedEntries, (e) => {
      if (e.formatMeta?.quoteChar === '"') return escapeRpyString(e.translation);
      if (e.formatMeta?.quoteChar === "'") return e.translation.replace(/'/g, "''");
      return e.translation.replace(/\r\n|\r|\n/g, ' ');
    });
  }
  if (result.format === 'toml' && result.sourceText) {
    return applySpanReplacements(result.sourceText, preparedEntries, (e) =>
      escapeRpyString(e.translation)
    );
  }
  if (result.format === 'ini' && result.sourceText) {
    return applySpanReplacements(result.sourceText, preparedEntries, (e) =>
      e.translation.replace(/\r\n|\r|\n/g, '\\n')
    );
  }
  if (result.format === 'ass' && result.sourceText) {
    return applySpanReplacements(result.sourceText, preparedEntries, (e) =>
      e.translation.replace(/\r\n|\r|\n/g, '\\N')
    );
  }
  if (result.sourceText) {
    return applySpanReplacements(result.sourceText, preparedEntries, (e) => e.translation);
  }
  return '';
}

export function formatEntryLocation(entry: StructuredEntry, isBinary: boolean): string {
  if (isBinary) return formatHexOffset(entry.offset, 6);
  return entry.keyLabel || `#${entry.offset + 1}`;
}

// Native browser GZIP / Zlib decompression (zero extra npm dependencies)
export async function tryDecompressStream(
  data: Uint8Array,
  mode: 'gzip' | 'deflate'
): Promise<Uint8Array | null> {
  if (typeof DecompressionStream === 'undefined') return null;
  try {
    const stream = new DecompressionStream(mode);
    const writer = stream.writable.getWriter();
    const copy = new Uint8Array(data.length);
    copy.set(data);
    writer.write(copy).catch(() => {});
    writer.close().catch(() => {});
    const reader = stream.readable.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        total += value.length;
        if (total > 150 * 1024 * 1024) return null; // safety cap
      }
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.length;
    }
    return merged;
  } catch {
    return null;
  }
}

export function detectCompressionMode(data: Uint8Array): 'gzip' | 'deflate' | null {
  if (data.length < 2) return null;
  if (data[0] === 0x1f && data[1] === 0x8b) return 'gzip';
  if (
    data[0] === 0x78 &&
    (data[1] === 0x01 || data[1] === 0x5e || data[1] === 0x9c || data[1] === 0xda)
  ) {
    return 'deflate';
  }
  return null;
}

export async function recompressStream(
  data: Uint8Array,
  mode: 'gzip' | 'deflate'
): Promise<Uint8Array | null> {
  if (typeof CompressionStream === 'undefined') return null;
  try {
    const stream = new CompressionStream(mode);
    const writer = stream.writable.getWriter();
    const copy = new Uint8Array(data.length);
    copy.set(data);
    writer.write(copy).catch(() => {});
    writer.close().catch(() => {});
    const reader = stream.readable.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        total += value.length;
      }
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.length;
    }
    return merged;
  } catch {
    return null;
  }
}

export function createSampleUniversalJson(): { fileName: string; data: Uint8Array } {
  const sample = {
    gameTitle: 'Harbor of Ash',
    ui: {
      startGame: 'New Game',
      continueGame: 'Continue',
      options: 'Settings',
      exit: 'Quit to Desktop',
      saveWarning: 'Warning: Saving will overwrite slot {slot}.',
      version: '1.4.2',
      bgImage: 'assets/ui/title_bg.png',
    },
    dialogue: [
      {
        id: 'dlg_001',
        speaker: 'Old Merchant',
        text: 'Safe travels, stranger. Bring me %d iron ingots before nightfall.',
      },
      {
        id: 'dlg_002',
        speaker: 'Captain Mara',
        text: 'We must reach the Harbor Gate before the storm hits!',
      },
    ],
  };
  return {
    fileName: 'localization_en_sample.json',
    data: new TextEncoder().encode(JSON.stringify(sample, null, 2)),
  };
}
