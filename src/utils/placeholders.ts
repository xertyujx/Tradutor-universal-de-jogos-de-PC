/**
 * Detects and validates game localization placeholders, format specifiers,
 * rich-text markup tags, controller/button tokens, and escaped newlines.
 */

const TOKEN_REGEX =
  /(\{\{[^{}]+\}\}|\{[^{}]+\}|<[^>]+>|\[[A-Z0-9_:+/-]+\]|%(?:\d+\$)?[sdfuoxX]|\\n|\n)/g;

export function extractTokens(text: string): string[] {
  if (!text) return [];
  const matches = text.match(TOKEN_REGEX) || [];
  return matches.map((token) => (token === "\n" ? "\\n" : token));
}

export function extractUniqueTokens(text: string): string[] {
  return Array.from(new Set(extractTokens(text)));
}

export interface TokenValidationResult {
  sourceTokens: string[];
  missing: string[];
  extra: string[];
  isValid: boolean;
}

function countOccurrences(tokens: string[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const t of tokens) {
    map.set(t, (map.get(t) || 0) + 1);
  }
  return map;
}

export function validateTokens(
  source: string,
  target: string
): TokenValidationResult {
  const sourceTokens = extractTokens(source);
  if (!target.trim()) {
    return {
      sourceTokens,
      missing: [],
      extra: [],
      isValid: true,
    };
  }

  const targetTokens = extractTokens(target);
  const srcCounts = countOccurrences(sourceTokens);
  const tgtCounts = countOccurrences(targetTokens);

  const missing: string[] = [];
  for (const [token, count] of srcCounts.entries()) {
    const found = tgtCounts.get(token) || 0;
    for (let i = 0; i < count - found; i++) {
      missing.push(token);
    }
  }

  const extra: string[] = [];
  for (const [token, count] of tgtCounts.entries()) {
    const expected = srcCounts.get(token) || 0;
    for (let i = 0; i < count - expected; i++) {
      extra.push(token);
    }
  }

  return {
    sourceTokens,
    missing,
    extra,
    isValid: missing.length === 0 && extra.length === 0,
  };
}

/**
 * Counts visible characters inside a game UI box, stripping invisible
 * color/style markup tags while keeping button glyphs counted as 1 unit.
 */
export function countVisibleChars(text: string): number {
  if (!text) return 0;
  return text
    .replace(/<\/?(?:color|b|i|size|sprite)[^>]*>/gi, "")
    .replace(/\[(?:ICON|BTN)_[A-Z0-9_]+\]/g, "□")
    .replace(/\\n/g, " ")
    .replace(/\n/g, " ").length;
}

/**
 * Generates sample substitution values so the in-game preview looks natural
 * instead of showing raw {player_name} or %d tokens.
 */
export function getSampleValueForToken(token: string): string {
  const lower = token.toLowerCase();
  if (lower.includes("player") || lower.includes("name") || lower.includes("hero")) {
    return "Kael";
  }
  if (lower.includes("count") || lower.includes("amount") || lower.includes("qty")) {
    return "3";
  }
  if (lower.includes("gold") || lower.includes("coin") || lower.includes("ember")) {
    return "450";
  }
  if (lower.includes("hp") || lower.includes("health")) {
    return "120";
  }
  if (lower.includes("dmg") || lower.includes("damage")) {
    return "38";
  }
  if (lower.includes("item")) {
    return "Elixir de Cinza";
  }
  if (lower.includes("loc") || lower.includes("place") || lower.includes("zone")) {
    return "Torre do Sino";
  }
  if (lower.includes("time") || lower.includes("sec") || lower.includes("days")) {
    return "14";
  }
  if (token === "%d" || token === "%1$d" || token === "%2$d") return "5";
  if (token === "%s" || token === "%1$s") return "Kael";
  if (token === "%2$s") return "Lâmina de Brasa";
  if (token === "%f") return "12.5";
  return token;
}

export function hasEntryIssue(
  source: string,
  target: string,
  maxChars?: number
): boolean {
  if (!target.trim()) return false;
  const validation = validateTokens(source, target);
  if (!validation.isValid) return true;
  if (maxChars && countVisibleChars(target) > maxChars) return true;
  return false;
}
