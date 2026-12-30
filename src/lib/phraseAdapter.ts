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
  const saved: string[] = [];
  PLACEHOLDER_TOKEN_RE.lastIndex = 0;
  let shielded = text.replace(PLACEHOLDER_TOKEN_RE, (m) => {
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
  [/\bpor favor\b/gi, 'favor'],
  [/\.{3,}/g, '...'],
  [/[ \t]+([,.;:!?])/g, '$1'],
  [/[ \t]{2,}/g, ' '],
];

const COMPACT_PT_CONTRACTIONS: Array<[RegExp, string]> = [
  ...NATURAL_PT_CONTRACTIONS,
  [/\bvocês\b/gi, 'vcs'],
  [/\bvocê\b/gi, 'vc'],
  [/\bmuito\b/gi, 'mto'],
  [/\bmuita\b/gi, 'mta'],
  [/\btambém\b/gi, 'tb'],
  [/\bporque\b/gi, 'pq'],
  [/\bpor que\b/gi, 'pq'],
  [/\bcomigo\b/gi, 'cmg'],
  [/\bcontigo\b/gi, 'ctg'],
  [/\bquando\b/gi, 'qdo'],
  [/\bquanto\b/gi, 'qto'],
  [/\bagora\b/gi, 'agr'],
  [/\bdepois\b/gi, 'dps'],
  [/\bobrigado\b/gi, 'obg'],
  [/\bobrigada\b/gi, 'obg'],
  [/\bdesculpe\b/gi, 'desculpa'],
  [/\bpor favor\b/gi, 'pfv'],
  [/\bfavor\b/gi, 'pfv'],
  [/\bmesmo\b/gi, 'msm'],
  [/\bmesma\b/gi, 'msm'],
  [/\bpara\b/gi, 'pra'],
  [/\bestá\b/gi, 'tá'],
  [/\bestão\b/gi, 'tão'],
  [/\bestou\b/gi, 'tô'],
  [/\bque\b/gi, 'q'],
  [/\bcom\b/gi, 'c/'],
  [/\bsem\b/gi, 's/'],
  [/\bmensagem\b/gi, 'msg'],
  [/\bnível\b/gi, 'nvl'],
  [/\bpersonagem\b/gi, 'pers.'],
  [/\binimigo\b/gi, 'inim.'],
  [/\bconfigurações\b/gi, 'config.'],
  [/\bconfiguração\b/gi, 'config.'],
  [/\s*-\s*/g, '-'],
  [/,\s+/g, ','],
];

const ULTRA_PT_CONTRACTIONS: Array<[RegExp, string]> = [
  ...COMPACT_PT_CONTRACTIONS,
  [/\bnão\b/gi, 'ñ'],
  [/\bmais\b/gi, '+'],
  [/\bmenos\b/gi, '-'],
  [/\btudo\b/gi, 'td'],
  [/\btodo\b/gi, 'td'],
  [/\btoda\b/gi, 'td'],
  [/\bhoje\b/gi, 'hj'],
  [/\baqui\b/gi, 'aq'],
  [/\bainda\b/gi, 'aind'],
  [/\bpode\b/gi, 'pd'],
  [/\bfazer\b/gi, 'fzr'],
  [/\btempo\b/gi, 'tmp'],
  [/\bcoisa\b/gi, 'cois'],
  [/\bpessoa\b/gi, 'pess'],
  [/\.\.\./g, '.'],
  [/;\s+/g, ';'],
  [/:\s+/g, ':'],
];

const NATURAL_EN_CONTRACTIONS: Array<[RegExp, string]> = [
  [/\bdo not\b/gi, "don't"],
  [/\bdoes not\b/gi, "doesn't"],
  [/\bdid not\b/gi, "didn't"],
  [/\bcannot\b/gi, "can't"],
  [/\bcan not\b/gi, "can't"],
  [/\bwill not\b/gi, "won't"],
  [/\bwould not\b/gi, "wouldn't"],
  [/\bshould not\b/gi, "shouldn't"],
  [/\bcould not\b/gi, "couldn't"],
  [/\bis not\b/gi, "isn't"],
  [/\bare not\b/gi, "aren't"],
  [/\bwas not\b/gi, "wasn't"],
  [/\bwere not\b/gi, "weren't"],
  [/\bhave not\b/gi, "haven't"],
  [/\bhas not\b/gi, "hasn't"],
  [/\bhad not\b/gi, "hadn't"],
  [/\byou are\b/gi, "you're"],
  [/\byou will\b/gi, "you'll"],
  [/\byou have\b/gi, "you've"],
  [/\bI am\b/g, "I'm"],
  [/\bI will\b/g, "I'll"],
  [/\bI have\b/g, "I've"],
  [/\bit is\b/gi, "it's"],
  [/\bthat is\b/gi, "that's"],
  [/\bthere is\b/gi, "there's"],
  [/\bwe are\b/gi, "we're"],
  [/\bthey are\b/gi, "they're"],
  [/\bgoing to\b/gi, 'gonna'],
  [/\bwant to\b/gi, 'wanna'],
  [/\.{3,}/g, '...'],
  [/[ \t]+([,.;:!?])/g, '$1'],
  [/[ \t]{2,}/g, ' '],
];

const COMPACT_EN_CONTRACTIONS: Array<[RegExp, string]> = [
  ...NATURAL_EN_CONTRACTIONS,
  [/\bplease\b/gi, 'pls'],
  [/\bbecause\b/gi, 'cuz'],
  [/\bwithout\b/gi, 'w/o'],
  [/\bwith\b/gi, 'w/'],
  [/\bpeople\b/gi, 'ppl'],
  [/\bbefore\b/gi, 'b4'],
  [/\babout\b/gi, 'abt'],
  [/\bmessage\b/gi, 'msg'],
  [/\blevel\b/gi, 'lvl'],
  [/\bdamage\b/gi, 'dmg'],
  [/\bdefense\b/gi, 'def'],
  [/\battack\b/gi, 'atk'],
  [/\bhealth\b/gi, 'hp'],
  [/\byour\b/gi, 'ur'],
  [/\byou\b/gi, 'u'],
  [/\bare\b/gi, 'r'],
  [/\s*-\s*/g, '-'],
  [/,\s+/g, ','],
];

const NATURAL_ES_CONTRACTIONS: Array<[RegExp, string]> = [
  [/\bpor favor\b/gi, 'porfa'],
  [/\bpara el\b/gi, 'pal'],
  [/\bpara la\b/gi, 'pa la'],
  [/\btambién\b/gi, 'tmb'],
  [/\bporque\b/gi, 'xq'],
  [/\bustedes\b/gi, 'uds'],
  [/\busted\b/gi, 'ud'],
  [/\bgracias\b/gi, 'grcs'],
  [/\.{3,}/g, '...'],
  [/[ \t]+([,.;:!?])/g, '$1'],
  [/[ \t]{2,}/g, ' '],
];

const COMPACT_ES_CONTRACTIONS: Array<[RegExp, string]> = [
  ...NATURAL_ES_CONTRACTIONS,
  [/\bque\b/gi, 'q'],
  [/\bmucho\b/gi, 'mcho'],
  [/\bmucha\b/gi, 'mcha'],
  [/\bpara\b/gi, 'pa'],
  [/\bestás\b/gi, 'tás'],
  [/\bestoy\b/gi, 'toy'],
  [/\bcon\b/gi, 'c/'],
  [/\bsin\b/gi, 's/'],
  [/\bmensaje\b/gi, 'msj'],
  [/\bnivel\b/gi, 'nvl'],
  [/\s*-\s*/g, '-'],
  [/,\s+/g, ','],
];

const PLACEHOLDER_TOKEN_RE =
  /(%(?:\d+\$)?[-+#0 ]*(?:\d+|\*)?(?:\.(?:\d+|\*))?[sdifuxXoGeEc]|\\n|\\r|\\t|\{[^{}\n]{1,24}\}|<\/?[a-zA-Z][^>\n]{0,30}>|\[\/?[a-zA-Z][^\]\n]{0,20}\])/g;

function tightenPunctuation(text: string): string {
  return text
    .replace(/\.\.\./g, '.')
    .replace(/[ \t]*([,.;:!?])[ \t]*/g, '$1 ')
    .replace(/[ \t]+$/g, '')
    .replace(/[ \t]*([,.;:!?])$/g, '$1')
    .replace(/[ \t]*-[ \t]*/g, '-')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

/**
 * Guarantees a text that strictly fits within maxBytes while preserving all original placeholders/tags
 * (as long as the placeholders themselves fit inside maxBytes).
 */
function trimToByteLimitSafe(
  original: string,
  candidate: string,
  maxBytes: number,
  encoding: SupportedEncoding,
  stripAccents: boolean
): string | null {
  if (maxBytes <= 0) return null;
  const measure = (s: string) => encodeString(s, encoding, stripAccents).bytes.length;
  if (measure(candidate) <= maxBytes) return candidate;

  // Keep leading/trailing tags from original that must survive
  const requiredTokens = extractPlaceholders(original);
  const trailingTokens: string[] = [];
  for (const tok of requiredTokens) {
    if (!candidate.includes(tok)) {
      trailingTokens.push(tok);
    }
  }

  // Split candidate into plain text segments vs protected tokens so we only shorten plain text
  const parts: Array<{ value: string; isToken: boolean }> = [];
  let lastIdx = 0;
  PLACEHOLDER_TOKEN_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = PLACEHOLDER_TOKEN_RE.exec(candidate)) !== null) {
    if (m.index > lastIdx) {
      parts.push({ value: candidate.slice(lastIdx, m.index), isToken: false });
    }
    parts.push({ value: m[0], isToken: true });
    lastIdx = m.index + m[0].length;
  }
  if (lastIdx < candidate.length) {
    parts.push({ value: candidate.slice(lastIdx), isToken: false });
  }

  const fixedSuffix = trailingTokens.join('');
  const tokenText = parts
    .filter((p) => p.isToken)
    .map((p) => p.value)
    .join('');

  // If even the required tokens alone exceed maxBytes, we cannot fit strictly without breaking tags
  if (measure(tokenText + fixedSuffix) > maxBytes) {
    return null;
  }

  // Drop trailing words from the last non-empty plain segment until it fits
  const buildFromParts = (arr: Array<{ value: string; isToken: boolean }>, ellipsis: string) => {
    let out = arr.map((p) => p.value).join('').trim();
    if (ellipsis && !out.endsWith(ellipsis)) {
      out = out.replace(/[,.;:\-\s]+$/g, '') + ellipsis;
    }
    return (out + fixedSuffix).replace(/[ \t]{2,}/g, ' ').trim();
  };

  // Try without losing tags by trimming the longest plain segments word by word
  const working = parts.map((p) => ({ ...p }));
  for (let step = 0; step < 300; step++) {
    const withDots = buildFromParts(working, '...');
    if (measure(withDots) <= maxBytes) return withDots;

    const withDot = buildFromParts(working, '.');
    if (measure(withDot) <= maxBytes) return withDot;

    const plain = buildFromParts(working, '');
    if (measure(plain) <= maxBytes) return plain;

    // Pick the last plain text segment that still has words
    let targetIdx = -1;
    for (let i = working.length - 1; i >= 0; i--) {
      if (!working[i].isToken && working[i].value.trim().length > 0) {
        targetIdx = i;
        break;
      }
    }
    if (targetIdx === -1) break;

    const seg = working[targetIdx].value.trimEnd();
    const lastSpace = seg.search(/\s+\S+$/);
    if (lastSpace > 0) {
      working[targetIdx].value = seg.slice(0, lastSpace);
    } else if (seg.length > 1) {
      // Single long word remaining — shorten character by character safely
      working[targetIdx].value = seg.slice(0, seg.length - 1);
    } else {
      working[targetIdx].value = '';
    }
  }

  const finalCheck = buildFromParts(working, '');
  return measure(finalCheck) <= maxBytes ? finalCheck : null;
}

/**
 * Generates instant, 100% offline (zero API cost) adaptation candidates for a single phrase.
 * When a fixed byte limit applies, always tries to include at least one option that fits inside maxBytes.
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
  const langLower = targetLangCode.toLowerCase();
  const isPt = langLower.startsWith('pt');
  const isEn = langLower.startsWith('en');
  const isEs = langLower.startsWith('es');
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

  // 2 & 3. Language-aware contraction presets
  let compactBase = cleaned;
  if (isPt) {
    const natural = applyProtectedReplacements(cleaned, NATURAL_PT_CONTRACTIONS);
    compactBase = natural;
    pushOption(
      'offline-natural',
      'Curta (natural)',
      'Usa contrações naturais do português (pro, pra, tô, tá) mantendo o sentido e o tom do diálogo.',
      natural
    );

    const compact = applyProtectedReplacements(cleaned, COMPACT_PT_CONTRACTIONS);
    compactBase = compact;
    pushOption(
      'offline-compact',
      'Compacta (p/ limite)',
      'Abreviações comuns de jogos (vc, mto, pq, tb, agr, c/, s/) para caber em caixas apertadas.',
      compact
    );

    if (!isStructuredBin && !results.some((r) => r.fitsLimit)) {
      const ultra = tightenPunctuation(applyProtectedReplacements(compact, ULTRA_PT_CONTRACTIONS));
      compactBase = ultra;
      pushOption(
        'offline-ultra',
        'Ultra-compacta',
        'Aplica abreviações mais agressivas e aperta pontuação para economizar o máximo de bytes.',
        ultra
      );
    }
  } else if (isEn) {
    const natural = applyProtectedReplacements(cleaned, NATURAL_EN_CONTRACTIONS);
    compactBase = natural;
    pushOption(
      'offline-natural',
      'Short (natural)',
      "Uses natural English contractions (don't, can't, you're, it's) without changing meaning.",
      natural
    );

    const compact = applyProtectedReplacements(cleaned, COMPACT_EN_CONTRACTIONS);
    compactBase = compact;
    pushOption(
      'offline-compact',
      'Compact (game-safe)',
      'Uses common gaming abbreviations (u, ur, pls, w/, lvl, dmg, msg) to fit tight boxes.',
      compact
    );
  } else if (isEs) {
    const natural = applyProtectedReplacements(cleaned, NATURAL_ES_CONTRACTIONS);
    compactBase = natural;
    pushOption(
      'offline-natural',
      'Corta (natural)',
      'Usa formas cortas naturales del español (porfa, pal, ud, tmb) manteniendo el sentido.',
      natural
    );

    const compact = applyProtectedReplacements(cleaned, COMPACT_ES_CONTRACTIONS);
    compactBase = compact;
    pushOption(
      'offline-compact',
      'Compacta (p/ límite)',
      'Usa abreviaturas comunes de juegos (q, pa, c/, s/, msj, nvl) para caber en cajas ajustadas.',
      compact
    );
  }

  // 4. ASCII-safe (no diacritics — saves UTF-8 bytes & prevents missing font glyphs)
  const asciiSafe = stripDiacritics(compactBase);
  if (asciiSafe !== compactBase) {
    pushOption(
      'offline-ascii',
      'ASCII seguro (sem acentos)',
      'Remove acentos e cedilha para evitar letras quadradas em fontes antigas e economizar bytes em UTF-8.',
      asciiSafe
    );
  }

  // 5. Tight punctuation version if still nothing fits
  if (!isStructuredBin && !results.some((r) => r.fitsLimit)) {
    const tightened = tightenPunctuation(asciiSafe !== compactBase ? asciiSafe : compactBase);
    pushOption(
      'offline-tight',
      'Pontuação compacta',
      'Remove reticências extras e espaços após pontuação para tentar entrar no limite de bytes.',
      tightened
    );
  }

  // 6. Guaranteed tag-safe fit-to-limit fallback (only if NOTHING above fits maxBytes)
  if (!isStructuredBin && maxBytes > 0 && !results.some((r) => r.fitsLimit)) {
    const baseForTrim = stripDiacritics(tightenPunctuation(compactBase));
    const trimmed = trimToByteLimitSafe(original, baseForTrim, maxBytes, encoding, stripAccents);
    if (trimmed) {
      pushOption(
        'offline-fit-limit',
        'Ajuste forçado no limite',
        'Encurtado no limite exato de bytes preservando tags. Revise o final da frase (ou use a IA para reescrever mantendo o sentido).',
        trimmed
      );
    }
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

  // Always show options that actually fit inside maxBytes first!
  results.sort((a, b) => {
    if (a.fitsLimit !== b.fitsLimit) return a.fitsLimit ? -1 : 1;
    return a.bytes - b.bytes;
  });

  return results;
}
