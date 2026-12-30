import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  increment,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Timestamp,
} from 'firebase/firestore';
import {
  OperationType,
  auth,
  db,
  handleFirestoreError,
} from './firebase';

export type CatalogPlatform =
  | 'PC'
  | 'Steam'
  | 'GOG'
  | 'Epic'
  | 'Itch.io'
  | 'Console'
  | 'Emulador'
  | 'Outro';

export const CATALOG_PLATFORMS: CatalogPlatform[] = [
  'PC',
  'Steam',
  'GOG',
  'Epic',
  'Itch.io',
  'Console',
  'Emulador',
  'Outro',
];

export type CatalogMethod = 'ai' | 'google' | 'hybrid' | 'manual';

export const CATALOG_METHOD_LABELS: Record<CatalogMethod, string> = {
  ai: 'Com IA',
  google: 'Com Google',
  hybrid: 'Google + IA',
  manual: 'Manual',
};

export interface CatalogGameRecord {
  id: string;
  gameTitle: string;
  gameTitleLower: string;
  platform: CatalogPlatform;
  engineOrFormat: string;
  fileName: string;
  version: string;
  language: string;
  translationMethod: CatalogMethod;
  description: string;
  totalStrings: number;
  translatedStrings: number;
  visibility: 'public' | 'private';
  hasInlinePack: boolean;
  externalUrl: string;
  authorName: string;
  ownerId: string;
  chunkCount: number;
  downloads: number;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface CatalogPackEntry {
  id: string;
  original: string;
  translation: string;
}

export interface PublishCatalogInput {
  gameTitle: string;
  platform: CatalogPlatform;
  engineOrFormat: string;
  fileName: string;
  version: string;
  language: string;
  translationMethod: CatalogMethod;
  description: string;
  totalStrings: number;
  translatedStrings: number;
  visibility: 'public' | 'private';
  externalUrl: string;
  authorName: string;
  entries?: CatalogPackEntry[];
}

const COLLECTION = 'catalogGames';
const MAX_CHUNKS = 50;
const MAX_ENTRIES_PER_CHUNK = 300;
const MAX_BYTES_PER_CHUNK = 220_000;

function tsToMs(val: unknown): number {
  if (val && typeof val === 'object' && 'toMillis' in val && typeof (val as Timestamp).toMillis === 'function') {
    return (val as Timestamp).toMillis();
  }
  return Date.now();
}

function sanitizeId(raw: string): string {
  const clean = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
  return clean || `game_${Date.now().toString(36)}`;
}

function makeDocId(prefix: string): string {
  return sanitizeId(`${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`);
}

function normalizeUrl(raw: string): string {
  const trimmed = raw.trim().slice(0, 300);
  if (!trimmed) return '';
  if (/^https?:\/\/.+/i.test(trimmed)) return trimmed;
  return '';
}

function docToCatalogRecord(id: string, data: Record<string, unknown>): CatalogGameRecord {
  return {
    id,
    gameTitle: String(data.gameTitle ?? ''),
    gameTitleLower: String(data.gameTitleLower ?? ''),
    platform: (CATALOG_PLATFORMS.includes(data.platform as CatalogPlatform)
      ? data.platform
      : 'PC') as CatalogPlatform,
    engineOrFormat: String(data.engineOrFormat ?? 'TXT'),
    fileName: String(data.fileName ?? ''),
    version: String(data.version ?? '1.0'),
    language: String(data.language ?? 'pt-BR'),
    translationMethod: (['ai', 'google', 'hybrid', 'manual'].includes(
      String(data.translationMethod)
    )
      ? data.translationMethod
      : 'manual') as CatalogMethod,
    description: String(data.description ?? ''),
    totalStrings: Math.max(0, Math.floor(Number(data.totalStrings) || 0)),
    translatedStrings: Math.max(0, Math.floor(Number(data.translatedStrings) || 0)),
    visibility: data.visibility === 'private' ? 'private' : 'public',
    hasInlinePack: Boolean(data.hasInlinePack),
    externalUrl: String(data.externalUrl ?? ''),
    authorName: String(data.authorName ?? 'Anônimo'),
    ownerId: String(data.ownerId ?? ''),
    chunkCount: Math.max(0, Math.floor(Number(data.chunkCount) || 0)),
    downloads: Math.max(0, Math.floor(Number(data.downloads) || 0)),
    createdAtMs: tsToMs(data.createdAt),
    updatedAtMs: tsToMs(data.updatedAt),
  };
}

/** Accent-insensitive lowercase string for smooth pt-BR searching. */
export function normalizeSearchText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export async function listPublicCatalogGames(maxItems = 80): Promise<CatalogGameRecord[]> {
  try {
    const q = query(
      collection(db, COLLECTION),
      where('visibility', '==', 'public'),
      limit(maxItems)
    );
    const snap = await getDocs(q);
    const records = snap.docs.map((d) => docToCatalogRecord(d.id, d.data() as Record<string, unknown>));
    records.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
    return records;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, COLLECTION);
  }
}

export async function listMyCatalogGames(uid: string, maxItems = 80): Promise<CatalogGameRecord[]> {
  try {
    const q = query(
      collection(db, COLLECTION),
      where('ownerId', '==', uid),
      limit(maxItems)
    );
    const snap = await getDocs(q);
    const records = snap.docs.map((d) => docToCatalogRecord(d.id, d.data() as Record<string, unknown>));
    records.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
    return records;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, COLLECTION);
  }
}

export function splitEntriesIntoChunks(entries: CatalogPackEntry[]): CatalogPackEntry[][] {
  const clean = entries
    .filter(
      (e) =>
        e &&
        typeof e.id === 'string' &&
        typeof e.original === 'string' &&
        typeof e.translation === 'string' &&
        e.translation.trim().length > 0
    )
    .map((e) => ({
      id: e.id.slice(0, 200),
      original: e.original.slice(0, 2000),
      translation: e.translation.slice(0, 2000),
    }));

  const encoder = new TextEncoder();
  const chunks: CatalogPackEntry[][] = [];
  let cur: CatalogPackEntry[] = [];
  let curBytes = 0;

  for (const item of clean) {
    const itemBytes = encoder.encode(`${item.id}${item.original}${item.translation}`).length + 48;
    if (
      cur.length > 0 &&
      (cur.length >= MAX_ENTRIES_PER_CHUNK || curBytes + itemBytes > MAX_BYTES_PER_CHUNK)
    ) {
      chunks.push(cur);
      if (chunks.length >= MAX_CHUNKS) return chunks;
      cur = [];
      curBytes = 0;
    }
    cur.push(item);
    curBytes += itemBytes;
  }

  if (cur.length > 0 && chunks.length < MAX_CHUNKS) {
    chunks.push(cur);
  }
  return chunks;
}

export async function publishCatalogGame(
  input: PublishCatalogInput,
  onProgress?: (label: string) => void
): Promise<{ id: string; storedEntries: number; truncated: boolean }> {
  const uid = auth.currentUser?.uid;
  if (!uid) {
    throw new Error('Faça login com Google para publicar no catálogo.');
  }

  const gameTitle = input.gameTitle.trim().slice(0, 120);
  if (!gameTitle) {
    throw new Error('Informe o nome do jogo.');
  }

  const fileName = (input.fileName.trim() || 'traducao.json').slice(0, 160);
  const engineOrFormat = (input.engineOrFormat.trim() || 'TXT').slice(0, 40);
  const version = (input.version.trim() || '1.0').slice(0, 30);
  const language = (input.language.trim() || 'pt-BR').slice(0, 40);
  const description = input.description.trim().slice(0, 600);
  const authorName = (input.authorName.trim() || auth.currentUser?.displayName || 'Tradutor').slice(0, 60);
  const externalUrl = normalizeUrl(input.externalUrl);
  if (input.externalUrl.trim() && !externalUrl) {
    throw new Error('O link externo precisa começar com https:// ou http://.');
  }

  const totalCleanEntries = (input.entries || []).filter((e) => e.translation.trim().length > 0);
  const chunks = input.entries ? splitEntriesIntoChunks(totalCleanEntries) : [];
  const storedEntries = chunks.reduce((sum, c) => sum + c.length, 0);
  const truncated = storedEntries < totalCleanEntries.length;

  const gameId = makeDocId('game');
  const gamePath = `${COLLECTION}/${gameId}`;
  const gameRef = doc(db, COLLECTION, gameId);

  const totalStrings = Math.min(500_000, Math.max(0, Math.floor(input.totalStrings) || storedEntries));
  const translatedStrings = Math.min(
    500_000,
    Math.max(0, Math.floor(input.translatedStrings) || storedEntries)
  );

  onProgress?.('Salvando dados do jogo...');
  try {
    await setDoc(gameRef, {
      gameTitle,
      gameTitleLower: gameTitle.toLowerCase(),
      platform: input.platform,
      engineOrFormat,
      fileName,
      version,
      language,
      translationMethod: input.translationMethod,
      description,
      totalStrings,
      translatedStrings,
      visibility: input.visibility,
      hasInlinePack: chunks.length > 0,
      externalUrl,
      authorName,
      ownerId: uid,
      chunkCount: chunks.length,
      downloads: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, gamePath);
  }

  // Upload chunk subcollection sequentially so rules get() sees parent and user sees clear progress
  for (let i = 0; i < chunks.length; i++) {
    onProgress?.(`Enviando traduções (${i + 1}/${chunks.length})...`);
    const chunkId = `chunk_${i}`;
    const chunkPath = `${COLLECTION}/${gameId}/chunks/${chunkId}`;
    try {
      await setDoc(doc(db, COLLECTION, gameId, 'chunks', chunkId), {
        index: i,
        ownerId: uid,
        entries: chunks[i],
        createdAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, chunkPath);
    }
  }

  return { id: gameId, storedEntries, truncated };
}

export async function fetchCatalogPackEntries(gameId: string): Promise<CatalogPackEntry[]> {
  const path = `${COLLECTION}/${gameId}/chunks`;
  try {
    const q = query(collection(db, COLLECTION, gameId, 'chunks'), limit(MAX_CHUNKS));
    const snap = await getDocs(q);
    const docs = snap.docs
      .map((d) => d.data() as { index?: number; entries?: CatalogPackEntry[] })
      .sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    const out: CatalogPackEntry[] = [];
    for (const d of docs) {
      if (Array.isArray(d.entries)) {
        for (const item of d.entries) {
          if (item && typeof item.original === 'string' && typeof item.translation === 'string') {
            out.push({
              id: typeof item.id === 'string' ? item.id : '',
              original: item.original,
              translation: item.translation,
            });
          }
        }
      }
    }
    return out;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function tryIncrementCatalogDownload(gameId: string): Promise<void> {
  if (!auth.currentUser?.emailVerified) return;
  const path = `${COLLECTION}/${gameId}`;
  try {
    await updateDoc(doc(db, COLLECTION, gameId), {
      downloads: increment(1),
      updatedAt: serverTimestamp(),
    });
  } catch {
    // Non-critical counter update: don't block the user's download
  }
}

export async function deleteCatalogGame(game: CatalogGameRecord): Promise<void> {
  const gamePath = `${COLLECTION}/${game.id}`;
  // Delete subcollection chunks first so nothing is left orphaned
  try {
    const snap = await getDocs(query(collection(db, COLLECTION, game.id, 'chunks'), limit(MAX_CHUNKS)));
    for (const d of snap.docs) {
      await deleteDoc(d.ref);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `${gamePath}/chunks`);
  }

  try {
    await deleteDoc(doc(db, COLLECTION, game.id));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, gamePath);
  }
}
