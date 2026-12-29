import type { CommunityGlossaryTerm } from './communityStore';

export type TranslateEngine = 'gemini' | 'google' | 'google-hybrid';

export const ENGINE_LABELS: Record<TranslateEngine, string> = {
  gemini: 'IA Gemini',
  google: 'Google Tradutor',
  'google-hybrid': 'Google + IA (limite)',
};

export interface SimpleTranslateItem {
  id: string;
  text: string;
  maxBytes: number;
}

export interface MaskedText {
  masked: string;
  tokens: string[];
}

// Match game placeholders, rich-text tags, escape sequences, and control line breaks.
const TOKEN_REGEX =
  /(\r\n|\n|\r|\t|\\r\\n|\\n|\\r|\\t|%[0-9$#+\- .]*[hlL]*[sdifuxXeEgGcpo%]|\{[^{}\r\n]{1,40}\}|<[^<>\r\n]{1,60}>|\[\/?[a-zA-Z0-9_=#:\- ]{1,32}\])/g;

export function maskProtectedTokens(
  text: string,
  glossary?: CommunityGlossaryTerm[]
): MaskedText {
  const tokens: string[] = [];
  const pushToken = (raw: string) => {
    const idx = tokens.length;
    tokens.push(raw);
    return `BTPH${idx}TB`;
  };

  let masked = text.replace(TOKEN_REGEX, (match) => pushToken(match));

  if (glossary && glossary.length > 0) {
    // Apply longest source terms first so multi-word names match before single words
    const active = glossary
      .filter((g) => g.source && g.source.trim().length > 0)
      .sort((a, b) => b.source.trim().length - a.source.trim().length);

    for (const term of active) {
      const src = term.source.trim();
      const escaped = src.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(`(?<![A-Za-z0-9_])${escaped}(?![A-Za-z0-9_])`, 'gi');
      if (re.test(masked)) {
        const replacement = term.doNotTranslate
          ? src
          : term.target.trim() || src;
        masked = masked.replace(re, () => pushToken(replacement));
      }
    }
  }

  return { masked, tokens };
}

export function restoreProtectedTokens(translated: string, tokens: string[]): string {
  if (tokens.length === 0) return translated;
  let result = translated;
  for (let i = 0; i < tokens.length; i++) {
    const re = new RegExp(`\\s?BTPH\\s*${i}\\s*TB\\s?`, 'gi');
    result = result.replace(re, (match) => {
      const leadingSpace = match.startsWith(' ') && !tokens[i].startsWith('\n') && tokens[i] !== '\\n' ? ' ' : '';
      const trailingSpace = match.endsWith(' ') && !tokens[i].endsWith('\n') && tokens[i] !== '\\n' ? ' ' : '';
      return `${leadingSpace}${tokens[i]}${trailingSpace}`;
    });
  }
  return result;
}

function parseGoogleGtxPayload(data: unknown): string {
  if (!Array.isArray(data) || !Array.isArray(data[0])) {
    throw new Error('Resposta inesperada do Google Tradutor.');
  }
  let out = '';
  for (const segment of data[0]) {
    if (Array.isArray(segment) && typeof segment[0] === 'string') {
      out += segment[0];
    }
  }
  return out;
}

async function fetchGoogleTranslateText(
  query: string,
  signal?: AbortSignal,
  targetLang = 'pt'
): Promise<string> {
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(
    targetLang
  )}&dt=t&q=${encodeURIComponent(query)}`;

  let res: Response;
  try {
    res = await fetch(url, { signal });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw err;
    }
    throw new Error(
      'O navegador não conseguiu acessar o Google Tradutor automaticamente (bloqueio ou rede). Use "Google Web" para copiar e colar sem limites ou volte para "IA Gemini".'
    );
  }

  if (res.status === 429 || res.status === 403) {
    throw new Error(
      'O Google Tradutor bloqueou temporariamente requisições automáticas neste IP (erro 429/CAPTCHA). Use o botão "Google Web" (copiar/colar ou arquivo .txt) ou volte para "IA Gemini".'
    );
  }

  if (!res.ok) {
    throw new Error(`Google Tradutor retornou erro HTTP ${res.status}. Tente novamente ou use "Google Web".`);
  }

  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('json')) {
    throw new Error(
      'O Google Tradutor pediu CAPTCHA nesta rede. Use o botão "Google Web" (copiar/colar ou arquivo .txt) ou volte para "IA Gemini".'
    );
  }

  const data = await res.json();
  return parseGoogleGtxPayload(data);
}

/**
 * Translates a batch directly from the user's browser via Google Translate's public endpoint.
 * Masks placeholders, line breaks, and glossary terms so they stay intact.
 */
export async function translateBatchWithGoogle(
  items: SimpleTranslateItem[],
  opts: { glossary?: CommunityGlossaryTerm[]; signal?: AbortSignal; targetLang?: string } = {}
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  if (items.length === 0) return result;

  const maskedEntries = items.map((item) => ({
    item,
    ...maskProtectedTokens(item.text, opts.glossary),
  }));

  // Group into safe URL-length chunks (~1,800 chars raw so URL stays comfortably small)
  const subBatches: Array<typeof maskedEntries> = [];
  let current: typeof maskedEntries = [];
  let currentLen = 0;

  for (const entry of maskedEntries) {
    const est = entry.masked.length + 12;
    if (current.length > 0 && currentLen + est > 1600) {
      subBatches.push(current);
      current = [];
      currentLen = 0;
    }
    current.push(entry);
    currentLen += est;
  }
  if (current.length > 0) subBatches.push(current);

  for (const batch of subBatches) {
    if (opts.signal?.aborted) {
      throw new DOMException('Operação cancelada pelo usuário.', 'AbortError');
    }

    if (batch.length === 1) {
      const only = batch[0];
      const translated = await fetchGoogleTranslateText(
        only.masked,
        opts.signal,
        opts.targetLang || 'pt'
      );
      result.set(only.item.id, restoreProtectedTokens(translated, only.tokens).trim());
      continue;
    }

    // Use a safe numbered prefix per line so Google never merges or shifts rows
    const joined = batch.map((e, idx) => `[[${idx}]] ${e.masked}`).join('\n');
    const rawTranslated = await fetchGoogleTranslateText(
      joined,
      opts.signal,
      opts.targetLang || 'pt'
    );

    const parsed = parseIndexedGoogleOutput(rawTranslated, batch.length);
    if (parsed.size === batch.length) {
      for (let idx = 0; idx < batch.length; idx++) {
        const entry = batch[idx];
        const line = parsed.get(idx) ?? entry.masked;
        result.set(entry.item.id, restoreProtectedTokens(line, entry.tokens).trim());
      }
    } else {
      // Fallback: match whatever indices came back, and translate any missing individually
      for (let idx = 0; idx < batch.length; idx++) {
        const entry = batch[idx];
        if (parsed.has(idx)) {
          result.set(
            entry.item.id,
            restoreProtectedTokens(parsed.get(idx)!, entry.tokens).trim()
          );
        } else {
          if (opts.signal?.aborted) {
            throw new DOMException('Operação cancelada pelo usuário.', 'AbortError');
          }
          const single = await fetchGoogleTranslateText(
            entry.masked,
            opts.signal,
            opts.targetLang || 'pt'
          );
          result.set(entry.item.id, restoreProtectedTokens(single, entry.tokens).trim());
        }
      }
    }
  }

  return result;
}

/**
 * Parses lines formatted as `[[0]] text` (tolerant to extra spaces Google Translate may insert).
 */
export function parseIndexedGoogleOutput(
  text: string,
  expectedCount?: number
): Map<number, string> {
  const map = new Map<number, string>();
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  let activeIdx: number | null = null;

  for (const rawLine of lines) {
    const match = rawLine.match(/^\s*\[\s*\[\s*(\d+)\s*\]\s*\]\s?(.*)$/);
    if (match) {
      const idx = Number(match[1]);
      if (
        Number.isInteger(idx) &&
        idx >= 0 &&
        (expectedCount === undefined || idx < expectedCount)
      ) {
        activeIdx = idx;
        map.set(idx, match[2]);
        continue;
      }
    }
    if (activeIdx !== null && rawLine.trim().length > 0) {
      const prev = map.get(activeIdx) || '';
      map.set(activeIdx, prev ? `${prev}\n${rawLine}` : rawLine);
    }
  }

  return map;
}

/**
 * Builds chunks sized safely under Google Translate web's 5,000-character textarea limit.
 */
export function buildWebTranslateChunks<T extends { id: string; original: string }>(
  entries: T[],
  glossary: CommunityGlossaryTerm[],
  maxCharsPerChunk = 4200
): Array<{
  entries: T[];
  maskedList: MaskedText[];
  formattedText: string;
}> {
  const chunks: Array<{
    entries: T[];
    maskedList: MaskedText[];
    formattedText: string;
  }> = [];

  let curEntries: T[] = [];
  let curMasked: MaskedText[] = [];
  let curLines: string[] = [];
  let curLen = 0;

  for (const entry of entries) {
    const maskedObj = maskProtectedTokens(entry.original, glossary);
    const line = `[[${curEntries.length}]] ${maskedObj.masked}`;
    if (curEntries.length > 0 && curLen + line.length + 1 > maxCharsPerChunk) {
      chunks.push({
        entries: curEntries,
        maskedList: curMasked,
        formattedText: curLines.join('\n'),
      });
      curEntries = [];
      curMasked = [];
      curLines = [];
      curLen = 0;
    }
    const lineWithIdx = `[[${curEntries.length}]] ${maskedObj.masked}`;
    curEntries.push(entry);
    curMasked.push(maskedObj);
    curLines.push(lineWithIdx);
    curLen += lineWithIdx.length + 1;
  }

  if (curEntries.length > 0) {
    chunks.push({
      entries: curEntries,
      maskedList: curMasked,
      formattedText: curLines.join('\n'),
    });
  }

  return chunks;
}
