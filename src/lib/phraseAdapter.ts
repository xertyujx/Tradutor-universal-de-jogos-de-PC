import {
  encodeString,
  extractPlaceholders,
  findMissingPlaceholders,
  stripDiacritics,
  type SupportedEncoding,
} from './binEngine';

export interface AdaptationOption {
  id: string;
  label: string;
  description: string;
  text: string;
  source: 'offline' | 'ai';
  bytes: number;
  fitsLimit: boolean;
  missingTokens: string[];
  brokenTags: string[];
}

export interface PhraseSafetyReport {
  byteUsed: number;
  byteDiff: number;
  unmappable: boolean;
  missingTokens: string[];
  brokenTags: string[];
  origLineCount: number;
  transLineCount: number;
  origMaxLineLen: number;
  transMaxLineLen: number;
  hasLineBreakMismatch: boolean;
  hasWidthWarning: boolean;
  warningMessage: string | null;
}

const LINE_BREAK_SPLIT_RE = /<br\s*\/?>|\\n|\r?\n/gi;

function splitGameLines(text: string): string[] {
  return text.split(LINE_BREAK_SPLIT_RE);
}

/**
 * Finds unclosed or malformed tags/braces introduced in a translation.
 */
export function findBrokenTags(text: string): string[] {
  const issues: string[] = [];

  // Check unbalanced curly braces (ignoring escaped or empty)
  const openBraces = (text.match(/\{/g) || []).length;
  const closeBraces = (text.match(/\}/g) || []).length;
  if (openBraces !== closeBraces) {
    issues.push('Chaves { } desbalanceadas');
  }

  // Check unclosed angle-bracket tags like "<br" or "color=red>"
  const openAngles = text.match(/<[a-zA-Z/][^<>]*$/g);
  const firstOpen = openAngles?.[0];
  if (firstOpen) {
    issues.push(`Tag aberta sem fechar: ${firstOpen.slice(0, 20)}`);
  }

  // Check stray double-space around tags like "< br >"
  if (/<\s+br\s*\/?>|<br\s+\/>/i.test(text)) {
    issues.push('Espaço indevido dentro da tag <br>');
  }

  return issues;
}

/**
 * Cleans punctuation, quotes, dashes, stray whitespace, and malformed <br> tags.
 */
export function autoCleanupText(text: string): string {
  let out = text
    // Normalize smart quotes / dashes / ellipsis to safe standard characters
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[–—]/g, '-')
    .replace(/…/g, '...')
    // Fix accidental spaces inside <br> tags
    .replace(/<\s*br\s*\/?\s*>/gi, '<br>')
    // Remove duplicate spaces (preserving newlines)
    .replace(/[ \t]{2,}/g, ' ')
    // Remove space before standard punctuation
    .replace(/[ \t]+([,.;:!?])/g, '$1')
    .trim();

  // Trim spaces right before/after literal <br> or \n
  out = out.replace(/[ \t]*<br>[ \t]*/g, '<br>').replace(/[ \t]*\\n[ \t]*/g, '\\n');
  return out;
}

/**
 * Checks placeholder preservation, tag validity, line-break count, and dialogue-box width.
 */
export function analyzePhraseSafety(
  original: string,
  translation: string,
  encoding: SupportedEncoding,
  maxBytes: number,
  stripAccents: boolean,
  isStructuredBin: boolean
): PhraseSafetyReport {
  const encoded = encodeString(translation, encoding, stripAccents);
  const byteUsed = encoded.bytes.length;
  const byteDiff = byteUsed - maxBytes;
  const missingTokens = findMissingPlaceholders(original, translation);
  const brokenTags = findBrokenTags(translation);

  const origLines = splitGameLines(original);
  const transLines = splitGameLines(translation);
  const origLineCount = origLines.length;
  const transLineCount = transLines.length;
  const origMaxLineLen = origLines.reduce((m, l) => Math.max(m, l.trim().length), 0);
  const transMaxLineLen = transLines.reduce((m, l) => Math.max(m, l.trim().length), 0);

  const hasLineBreakMismatch =
    origLineCount > 1 && Math.abs(transLineCount - origLineCount) >= 1 && translation.trim() !== '';

  // Japanese/CJK characters are visually ~2x wider per character than Latin letters,
  // so allow a fairer width ratio when the original contains CJK characters.
  const hasCjk = /[\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]/.test(original);
  const widthFactor = hasCjk ? 3.2 : 1.75;
  const minThreshold = hasCjk ? 38 : 28;
  const hasWidthWarning =
    translation.trim() !== '' &&
    origMaxLineLen >= 6 &&
    transMaxLineLen > Math.max(minThreshold, origMaxLineLen * widthFactor);

  let warningMessage: string | null = null;
  if (missingTokens.length > 0) {
    warningMessage = `Falta tag/placeholder: ${missingTokens.join(', ')}`;
  } else if (brokenTags.length > 0) {
    warningMessage = brokenTags[0];
  } else if (hasWidthWarning) {
    warningMessage = `Linha muito larga (${transMaxLineLen} chars vs ${origMaxLineLen} orig.)`;
  } else if (hasLineBreakMismatch && isStructuredBin) {
    warningMessage = `Quebras de linha diferentes (${transLineCount} vs ${origLineCount})`;
  }

  return {
    byteUsed,
    byteDiff,
    unmappable: encoded.unmappable,
    missingTokens,
    brokenTags,
    origLineCount,
    transLineCount,
    origMaxLineLen,
    transMaxLineLen,
    hasLineBreakMismatch,
    hasWidthWarning,
    warningMessage,
  };
}

/**
 * Safely applies a natural set of Portuguese phrase contractions without touching placeholders/tags.
 */
function applyProtectedReplacements(
  text: string,
  replacements: Array<[RegExp, string]>
): string {
  // Temporarily shield tokens/tags so regex contractions never modify inside them
  const tokenRe =
    /(%(?:\d+\$)?[-+#0 ]*(?:\d+|\*)?(?:\.(?:\d+|\*))?[sdifuxXoGeEc]|\\n|\\r|\\t|\{[^{}\n]{1,24}\}|<\/?[a-zA-Z][^>\n]{0,30}>|\[\/?[a-zA-Z][^\]\n]{0,20}\])/g;
  const saved: string[] = [];
  let shielded = text.replace(tokenRe, (m) => {
    const idx = saved.push(m) - 1;
    return `\uE000${idx}\uE001`;
  });

  for (const [pattern, replacement] of replacements) {
    shielded = shielded.replace(pattern, replacement);
  }

  return shielded.replace(/\uE000(\d+)\uE001/g, (_, idx) => saved[Number(idx)] ?? '');
}

/**
 * Re-inserts missing <br> count or keeps track of missing placeholders.
 * Only auto-restores missing trailing tags/tokens if they appear at the end of original.
 */
function restoreMissingTrailingTokens(original: string, candidate: string): string {
  const missing = findMissingPlaceholders(original, candidate);
  if (missing.length === 0) return candidate;
  let result = candidate;
  for (const tok of missing) {
    if (original.trimEnd().endsWith(tok) && !result.includes(tok)) {
      result = `${result}${tok}`;
    }
  }
  return result;
}

const NATURAL_PT_CONTRACTIONS: Array<[RegExp, string]> = [
  [/\bpara o\b/gi, 'pro'],
  [/\bpara a\b/gi, 'pra'],
  [/\bpara os\b/gi, 'pros'],
  [/\bpara as\b/gi, 'pras'],
  [/\bpara um\b/gi, 'prum'],
  [/\bpara uma\b/gi, 'pruma'],
  [/\bvocê está\b/gi, 'você tá'],
  [/\beu estou\b/gi, 'tô'],
  [/\bele está\b/gi, 'ele tá'],
  [/\bela está\b/gi, 'ela tá'],
  [/\bnão está\b/gi, 'não tá'],
  [/\.{3,}/g, '...'],
  [/[ \t]+([,.;:!?])/g, '$1'],
  [/[ \t]{2,}/g, ' '],
];

const COMPACT_PT_CONTRACTIONS: Array<[RegExp, string]> = [
  ...NATURAL_PT_CONTRACTIONS,
  [/\bvocês\b/gi, 'vcs'],
  [/\bvocê\b/gi, 'vc'],
  [/\bmuito\b/gi, 'mto'],
  [/\btambém\b/gi, 'tb'],
  [/\bporque\b/gi, 'pq'],
  [/\bcomigo\b/gi, 'cmg'],
  [/\bcontigo\b/gi, 'ctg'],
  [/\bquando\b/gi, 'qdo'],
  [/\bquanto\b/gi, 'qto'],
  [/\bagora\b/gi, 'agr'],
  [/\bobrigado\b/gi, 'obg'],
  [/\bobrigada\b/gi, 'obg'],
  [/\bdesculpe\b/gi, 'desculpa'],
  [/\bpara\b/gi, 'pra'],
  [/\bestá\b/gi, 'tá'],
  [/\bestão\b/gi, 'tão'],
  [/\bque\b/gi, 'q'],
  [/\s*-\s*/g, '-'],
  [/,\s+/g, ','],
];

/**
 * Generates instant, 100% offline (zero API cost) adaptation candidates for a single phrase.
 */
export function buildOfflineAdaptations(
  original: string,
  translation: string,
  maxBytes: number,
  encoding: SupportedEncoding,
  stripAccents: boolean,
  isStructuredBin: boolean,
  targetLangCode = 'pt-BR'
): AdaptationOption[] {
  const base = translation.trim() ? translation : original;
  const isPt = targetLangCode.toLowerCase().startsWith('pt');
  const results: AdaptationOption[] = [];
  const seen = new Set<string>();

  const pushOption = (id: string, label: string, description: string, rawText: string) => {
    const cleaned = rawText.trim();
    if (!cleaned || seen.has(cleaned)) return;
    seen.add(cleaned);
    const bytes = encodeString(cleaned, encoding, stripAccents).bytes.length;
    results.push({
      id,
      label,
      description,
      text: cleaned,
      source: 'offline',
      bytes,
      fitsLimit: isStructuredBin ? true : bytes <= maxBytes,
      missingTokens: findMissingPlaceholders(original, cleaned),
      brokenTags: findBrokenTags(cleaned),
    });
  };

  // 1. Safe cleanup (preserves exact meaning, normalizes punctuation/spaces/<br> and trailing tags)
  const cleaned = restoreMissingTrailingTokens(original, autoCleanupText(base));
  pushOption(
    'offline-clean',
    'Limpeza segura',
    'Remove espaços extras, corrige tags <br> e normaliza aspas e travessões sem mudar as palavras.',
    cleaned
  );

  // 2 & 3. Portuguese contraction presets (only when target language is Portuguese)
  let asciiBase = cleaned;
  if (isPt) {
    const natural = applyProtectedReplacements(cleaned, NATURAL_PT_CONTRACTIONS);
    asciiBase = natural;
    pushOption(
      'offline-natural',
      'Curta (natural)',
      'Usa contrações naturais do português (pro, pra, tô, tá) mantendo o sentido e o tom do diálogo.',
      natural
    );

    const compact = applyProtectedReplacements(cleaned, COMPACT_PT_CONTRACTIONS);
    pushOption(
      'offline-compact',
      'Compacta (p/ limite)',
      'Abreviações comuns de jogos (vc, mto, pq, tb, agr) para caber em caixas apertadas.',
      compact
    );
  }

  // 4. ASCII-safe (no diacritics — saves UTF-8 bytes & prevents missing font glyphs)
  const asciiSafe = stripDiacritics(asciiBase);
  if (asciiSafe !== asciiBase) {
    pushOption(
      'offline-ascii',
      'ASCII seguro (sem acentos)',
      'Remove acentos e cedilha para evitar letras quadradas em fontes antigas e economizar bytes em UTF-8.',
      asciiSafe
    );
  }

  // Fallback: if nothing changed yet and we have original tokens, offer the placeholder list hint
  if (results.length === 0) {
    const tokens = extractPlaceholders(original);
    pushOption(
      'offline-keep',
      'Texto atual',
      tokens.length > 0
        ? `Nenhuma alteração automática necessária. Tags detectadas: ${tokens.join(', ')}`
        : 'Nenhuma alteração automática necessária.',
      base
    );
  }

  return results;
}
