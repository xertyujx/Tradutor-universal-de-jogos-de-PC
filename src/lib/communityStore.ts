import type { SupportedEncoding } from './binEngine';
import type { GameFileFormat, StructuredEntry } from './universalEngine';

export type ReviewStatus = 'pending' | 'translated' | 'reviewed' | 'approved';

export const REVIEW_STATUS_LABELS: Record<ReviewStatus, string> = {
  pending: 'Pendente',
  translated: 'Traduzido',
  reviewed: 'Revisado',
  approved: 'Aprovado',
};

export interface LineComment {
  id: string;
  author: string;
  text: string;
  createdAt: number;
}

export interface LineSuggestion {
  id: string;
  author: string;
  text: string;
  votes: number;
  voters: string[];
  createdAt: number;
}

export interface LineCollabMeta {
  status: ReviewStatus;
  author?: string;
  updatedAt?: number;
  comments: LineComment[];
  suggestions: LineSuggestion[];
}

export interface CommunityGlossaryTerm {
  id: string;
  source: string;
  target: string;
  doNotTranslate: boolean;
  note?: string;
  author?: string;
}

export interface GameProfile {
  id: string;
  gameName: string;
  filePattern?: string;
  format: GameFileFormat;
  encodingMode: SupportedEncoding | 'auto-multi';
  minLength: number;
  filterNoise: boolean;
  onlyNullTerminated: boolean;
  stripAccents: boolean;
  strictLimit: boolean;
  keepOriginalIfOver: boolean;
  gameContext: string;
  notes: string;
  author: string;
  updatedAt: number;
}

export interface TranslationMemoryEntry {
  original: string;
  translation: string;
  author: string;
  gameName?: string;
  updatedAt: number;
}

export interface CommunityProjectPack {
  kind: 'bintext-community-pack';
  version: 1;
  exportedAt: string;
  fileName: string;
  gameName?: string;
  author: string;
  glossary: CommunityGlossaryTerm[];
  entries: Array<{
    id: string;
    original: string;
    translation: string;
    status: ReviewStatus;
    author?: string;
    updatedAt?: number;
    comments?: LineComment[];
    suggestions?: LineSuggestion[];
  }>;
}

export const STORAGE_KEYS = {
  author: 'bintext:author',
  profiles: 'bintext:community:profiles',
  glossary: 'bintext:community:glossary',
  memory: 'bintext:community:tm',
  collabPrefix: 'bintext:collab:',
} as const;

export function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function safeReadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function safeWriteJson(key: string, value: unknown): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export function loadTranslatorName(): string {
  try {
    return localStorage.getItem(STORAGE_KEYS.author) || '';
  } catch {
    return '';
  }
}

export function saveTranslatorName(name: string): void {
  try {
    localStorage.setItem(STORAGE_KEYS.author, name.trim().slice(0, 48));
  } catch {
    // ignore storage quota errors
  }
}

export function loadProfiles(): GameProfile[] {
  const list = safeReadJson<GameProfile[]>(STORAGE_KEYS.profiles, []);
  return Array.isArray(list) ? list : [];
}

export function saveProfiles(profiles: GameProfile[]): boolean {
  return safeWriteJson(STORAGE_KEYS.profiles, profiles);
}

export function loadGlossary(): CommunityGlossaryTerm[] {
  const list = safeReadJson<CommunityGlossaryTerm[]>(STORAGE_KEYS.glossary, []);
  return Array.isArray(list) ? list : [];
}

export function saveGlossary(terms: CommunityGlossaryTerm[]): boolean {
  return safeWriteJson(STORAGE_KEYS.glossary, terms);
}

export function loadTranslationMemory(): Record<string, TranslationMemoryEntry> {
  const obj = safeReadJson<Record<string, TranslationMemoryEntry>>(STORAGE_KEYS.memory, {});
  return obj && typeof obj === 'object' ? obj : {};
}

export function saveTranslationMemory(memory: Record<string, TranslationMemoryEntry>): boolean {
  return safeWriteJson(STORAGE_KEYS.memory, memory);
}

export function recordMemoryEntries(
  current: Record<string, TranslationMemoryEntry>,
  items: Array<{ original: string; translation: string }>,
  author: string,
  gameName?: string
): Record<string, TranslationMemoryEntry> {
  const next = { ...current };
  const now = Date.now();
  const cleanAuthor = author.trim() || 'Anônimo';
  let added = 0;

  for (const item of items) {
    const orig = item.original.trim();
    const trans = item.translation.trim();
    if (!orig || !trans || orig === trans) continue;
    next[orig] = {
      original: orig,
      translation: trans,
      author: cleanAuthor,
      gameName: gameName?.trim() || undefined,
      updatedAt: now,
    };
    added++;
  }

  // Soft cap at 5,000 entries to stay well within localStorage quota
  if (added > 0) {
    const keys = Object.keys(next);
    if (keys.length > 5000) {
      const sorted = keys
        .map((k) => next[k])
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, 5000);
      const trimmed: Record<string, TranslationMemoryEntry> = {};
      for (const entry of sorted) trimmed[entry.original] = entry;
      return trimmed;
    }
  }
  return next;
}

export function loadCollabMap(fingerprint: string): Record<string, LineCollabMeta> {
  const obj = safeReadJson<Record<string, LineCollabMeta>>(
    `${STORAGE_KEYS.collabPrefix}${fingerprint}`,
    {}
  );
  return obj && typeof obj === 'object' ? obj : {};
}

export function saveCollabMap(
  fingerprint: string,
  collab: Record<string, LineCollabMeta>
): void {
  const pruned: Record<string, LineCollabMeta> = {};
  for (const [id, meta] of Object.entries(collab)) {
    if (
      meta.status !== 'pending' ||
      meta.author ||
      (meta.comments && meta.comments.length > 0) ||
      (meta.suggestions && meta.suggestions.length > 0)
    ) {
      pruned[id] = meta;
    }
  }
  if (Object.keys(pruned).length === 0) {
    try {
      localStorage.removeItem(`${STORAGE_KEYS.collabPrefix}${fingerprint}`);
    } catch {
      // ignore
    }
    return;
  }
  safeWriteJson(`${STORAGE_KEYS.collabPrefix}${fingerprint}`, pruned);
}

export function ensureCollabMeta(
  meta: LineCollabMeta | undefined,
  hasTranslation: boolean
): LineCollabMeta {
  if (meta) {
    return {
      status: meta.status || (hasTranslation ? 'translated' : 'pending'),
      author: meta.author,
      updatedAt: meta.updatedAt,
      comments: Array.isArray(meta.comments) ? meta.comments : [],
      suggestions: Array.isArray(meta.suggestions) ? meta.suggestions : [],
    };
  }
  return {
    status: hasTranslation ? 'translated' : 'pending',
    comments: [],
    suggestions: [],
  };
}

export function nextReviewStatus(current: ReviewStatus): ReviewStatus {
  switch (current) {
    case 'pending':
      return 'translated';
    case 'translated':
      return 'reviewed';
    case 'reviewed':
      return 'approved';
    case 'approved':
      return 'translated';
  }
}

export interface ContributorStat {
  author: string;
  translated: number;
  reviewed: number;
  approved: number;
  comments: number;
  suggestions: number;
}

export function computeContributorStats(
  strings: StructuredEntry[],
  collab: Record<string, LineCollabMeta>
): ContributorStat[] {
  const byAuthor = new Map<string, ContributorStat>();
  const get = (name: string) => {
    const clean = name.trim() || 'Anônimo';
    let s = byAuthor.get(clean);
    if (!s) {
      s = { author: clean, translated: 0, reviewed: 0, approved: 0, comments: 0, suggestions: 0 };
      byAuthor.set(clean, s);
    }
    return s;
  };

  for (const item of strings) {
    const meta = collab[item.id];
    const hasTrans = item.translation.trim().length > 0;
    if (hasTrans && meta?.author) {
      const stat = get(meta.author);
      stat.translated++;
      if (meta.status === 'reviewed') stat.reviewed++;
      if (meta.status === 'approved') stat.approved++;
    }
    if (meta?.comments) {
      for (const c of meta.comments) get(c.author).comments++;
    }
    if (meta?.suggestions) {
      for (const sg of meta.suggestions) get(sg.author).suggestions++;
    }
  }

  return Array.from(byAuthor.values()).sort(
    (a, b) => b.translated + b.suggestions + b.comments - (a.translated + a.suggestions + a.comments)
  );
}

export function generateCreditsMarkdown(
  fileName: string,
  stats: ContributorStat[],
  summary: { total: number; translated: number; reviewed: number; approved: number }
): string {
  const pct = summary.total > 0 ? Math.round((summary.translated / summary.total) * 100) : 0;
  const lines = [
    `# Créditos da Tradução — ${fileName}`,
    '',
    `- Progresso: **${summary.translated}/${summary.total} (${pct}%)**`,
    `- Revisadas: **${summary.reviewed}** · Aprovadas: **${summary.approved}**`,
    '',
    '## Colaboradores',
  ];

  if (stats.length === 0) {
    lines.push('- Defina seu apelido na aba Comunidade para aparecer automaticamente nos créditos.');
  } else {
    for (const s of stats) {
      const extras: string[] = [];
      if (s.reviewed > 0) extras.push(`${s.reviewed} revisadas`);
      if (s.approved > 0) extras.push(`${s.approved} aprovadas`);
      if (s.suggestions > 0) extras.push(`${s.suggestions} sugestões`);
      if (s.comments > 0) extras.push(`${s.comments} notas`);
      lines.push(
        `- **${s.author}** — ${s.translated} traduções${extras.length > 0 ? ` (${extras.join(', ')})` : ''}`
      );
    }
  }
  lines.push('', '_Gerado com BinText._');
  return lines.join('\n');
}

export function buildCommunityPack(params: {
  fileName: string;
  gameName?: string;
  author: string;
  glossary: CommunityGlossaryTerm[];
  strings: StructuredEntry[];
  collab: Record<string, LineCollabMeta>;
}): CommunityProjectPack {
  const { fileName, gameName, author, glossary, strings, collab } = params;
  const entries = strings
    .filter((s) => {
      const meta = collab[s.id];
      return (
        Boolean(s.translation.trim()) ||
        (meta &&
          (meta.status !== 'pending' || meta.comments.length > 0 || meta.suggestions.length > 0))
      );
    })
    .map((s) => {
      const meta = collab[s.id];
      return {
        id: s.id,
        original: s.original,
        translation: s.translation,
        status: meta?.status ?? (s.translation.trim() ? 'translated' : 'pending'),
        author: meta?.author,
        updatedAt: meta?.updatedAt,
        comments: meta?.comments?.length ? meta.comments : undefined,
        suggestions: meta?.suggestions?.length ? meta.suggestions : undefined,
      };
    });

  return {
    kind: 'bintext-community-pack',
    version: 1,
    exportedAt: new Date().toISOString(),
    fileName,
    gameName: gameName?.trim() || undefined,
    author: author.trim() || 'Anônimo',
    glossary,
    entries,
  };
}

export function triggerJsonDownload(filename: string, payload: unknown): void {
  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: 'application/json;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
