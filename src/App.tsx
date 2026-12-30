import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  FileUp,
  Languages,
  Loader2,
  MessageSquare,
  Minimize2,
  RotateCcw,
  Search,
  Square,
  Trash2,
  Upload,
  Volume2,
  VolumeX,
  Wand2,
  X,
} from 'lucide-react';
import {
  loadSoundPrefs,
  playAppSound,
  saveSoundPrefs,
  type SoundPrefs,
} from './lib/sound';
import { SoundSettingsPopover } from './components/SoundSettingsPopover';
import {
  ENCODING_LABELS,
  analyzeFile,
  buildPatchedBinary,
  createSampleGameBin,
  encodeString,
  extractCombinedBinaryStrings,
  extractStrings,
  findMissingPlaceholders,
  formatBytes,
  formatHexOffset,
  parseImportedTranslations,
  type FileAnalysis,
  type SupportedEncoding,
} from './lib/binEngine';
import {
  FORMAT_LABELS,
  createSampleUniversalJson,
  detectCompressionMode,
  formatEntryLocation,
  parseStructuredGameFile,
  tryDecompressStream,
  type GameFileFormat,
  type StructuredEntry,
  type UniversalParseResult,
} from './lib/universalEngine';
import { HexViewer } from './components/HexViewer';
import { DiagnosticsView } from './components/DiagnosticsView';
import { ExportModal } from './components/ExportModal';
import { CommunityHub } from './components/CommunityHub';
import { CatalogHub } from './components/CatalogHub';
import type { CatalogMethod, CatalogPackEntry } from './lib/catalogStore';
import { LineCollabModal } from './components/LineCollabModal';
import { GoogleBatchModal } from './components/GoogleBatchModal';
import { AdaptPhraseModal } from './components/AdaptPhraseModal';
import { analyzePhraseSafety } from './lib/phraseAdapter';
import {
  TARGET_LANGUAGES,
  UI_LANG_LABELS,
  UI_STRINGS,
  detectInitialTargetLang,
  detectInitialUiLang,
  getTargetLanguage,
  type UiLang,
} from './lib/i18n';
import {
  translateBatchWithGoogle,
  type TranslateEngine,
} from './lib/externalTranslate';
import {
  REVIEW_STATUS_LABELS,
  buildCommunityPack,
  ensureCollabMeta,
  loadCollabMap,
  loadGlossary,
  loadProfiles,
  loadTranslationMemory,
  loadTranslatorName,
  nextReviewStatus,
  recordMemoryEntries,
  saveCollabMap,
  saveGlossary,
  saveProfiles,
  saveTranslationMemory,
  saveTranslatorName,
  triggerJsonDownload,
  type CommunityGlossaryTerm,
  type CommunityProjectPack,
  type GameProfile,
  type LineCollabMeta,
  type TranslationMemoryEntry,
} from './lib/communityStore';

type ActiveTab = 'strings' | 'hex' | 'diagnostics' | 'catalog' | 'community';
type StatusFilter = 'all' | 'pending' | 'translated' | 'reviewed' | 'approved' | 'overflow';
type BinaryScanMode = SupportedEncoding | 'auto-multi';

type SpeedMode = 'balanced' | 'fast' | 'turbo';
type WorkspaceMode = 'ai' | 'google' | 'manual';

const PAGE_SIZE = 25;
const SPEED_CONFIGS: Record<SpeedMode, { label: string; batchSize: number; workers: number }> = {
  balanced: { label: 'Equilibrado (2×25)', batchSize: 25, workers: 2 },
  fast: { label: 'Rápido (3×35)', batchSize: 35, workers: 3 },
  turbo: { label: 'Turbo (4×40)', batchSize: 40, workers: 4 },
};

interface AutoProgress {
  active: boolean;
  phase: 'translating' | 'shortening';
  done: number;
  total: number;
  shortenedFixed: number;
  stillOverflow: number;
  startedAt: number;
  stopping?: boolean;
}

export default function App() {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const importInputRef = useRef<HTMLInputElement>(null);
  const cancelAutoRef = useRef(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const skipNextExtractRef = useRef(false);

  const [rawData, setRawData] = useState<Uint8Array | null>(null);
  const [analysis, setAnalysis] = useState<FileAnalysis | null>(null);
  const [fileFormat, setFileFormat] = useState<GameFileFormat>('binary');
  const [structuredResult, setStructuredResult] = useState<UniversalParseResult | null>(null);
  const [strings, setStrings] = useState<StructuredEntry[]>([]);
  const [extractTruncated, setExtractTruncated] = useState(false);
  const [compressionMode, setCompressionMode] = useState<'gzip' | 'deflate' | null>(null);
  const [originalCompressionMode, setOriginalCompressionMode] = useState<'gzip' | 'deflate' | null>(null);
  const [wasDecompressed, setWasDecompressed] = useState(false);
  const [isDecompressing, setIsDecompressing] = useState(false);
  const [showPatchedHex, setShowPatchedHex] = useState(true);

  const [activeTab, setActiveTab] = useState<ActiveTab>('strings');
  const [encodingMode, setEncodingMode] = useState<BinaryScanMode>('auto-multi');
  const [minLength, setMinLength] = useState(4);
  const [filterNoise, setFilterNoise] = useState(true);
  const [onlyNullTerminated, setOnlyNullTerminated] = useState(false);
  const [stripAccents, setStripAccents] = useState(false);
  const [strictLimit, setStrictLimit] = useState(false);
  const [keepOriginalIfOver, setKeepOriginalIfOver] = useState(false);
  const [speedMode, setSpeedMode] = useState<SpeedMode>(() => {
    try {
      const saved = localStorage.getItem('bintext:speed');
      if (saved === 'balanced' || saved === 'fast' || saved === 'turbo') return saved;
    } catch {
      // ignore
    }
    return 'fast';
  });
  const [translateEngine, setTranslateEngine] = useState<TranslateEngine>(() => {
    try {
      const saved = localStorage.getItem('bintext:engine');
      if (saved === 'gemini' || saved === 'google' || saved === 'google-hybrid') return saved;
    } catch {
      // ignore
    }
    return 'gemini';
  });
  const [workspaceMode, setWorkspaceMode] = useState<WorkspaceMode>(() => {
    try {
      const savedMode = localStorage.getItem('bintext:mode');
      if (savedMode === 'ai' || savedMode === 'google' || savedMode === 'manual') return savedMode;
      const savedEng = localStorage.getItem('bintext:engine');
      if (savedEng === 'google' || savedEng === 'google-hybrid') return 'google';
    } catch {
      // ignore
    }
    return 'ai';
  });
  const [copiedRowId, setCopiedRowId] = useState<string | null>(null);
  const [pendingFocusId, setPendingFocusId] = useState<string | null>(null);
  const rowTextareaRefs = useRef<Map<string, HTMLTextAreaElement>>(new Map());

  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [page, setPage] = useState(0);
  const [uiLang, setUiLang] = useState<UiLang>(() => detectInitialUiLang());
  const [targetLangCode, setTargetLangCode] = useState<string>(() =>
    detectInitialTargetLang(uiLang)
  );
  const [soundPrefs, setSoundPrefs] = useState<SoundPrefs>(() => loadSoundPrefs());
  const [showSoundMenu, setShowSoundMenu] = useState(false);
  const handleUpdateSoundPrefs = useCallback((next: SoundPrefs) => {
    setSoundPrefs(next);
    saveSoundPrefs(next);
  }, []);
  const targetLang = useMemo(() => getTargetLanguage(targetLangCode), [targetLangCode]);
  const t = UI_STRINGS[uiLang];
  const [adaptModalEntry, setAdaptModalEntry] = useState<StructuredEntry | null>(null);
  const [gameContext, setGameContext] = useState('');
  const [showContextRow, setShowContextRow] = useState(false);

  const [isDragging, setIsDragging] = useState(false);
  const [isTranslatingBatch, setIsTranslatingBatch] = useState(false);
  const [translatingIds, setTranslatingIds] = useState<Set<string>>(new Set());
  const [autoProgress, setAutoProgress] = useState<AutoProgress | null>(null);

  const [selectedForHex, setSelectedForHex] = useState<StructuredEntry | null>(null);
  const [hexJumpOffset, setHexJumpOffset] = useState<number | null>(null);
  const [showExportModal, setShowExportModal] = useState(false);
  const [showClearModal, setShowClearModal] = useState(false);
  const [showGoogleModal, setShowGoogleModal] = useState(false);
  const [clearMemoryToo, setClearMemoryToo] = useState(false);
  const [clearCollabToo, setClearCollabToo] = useState(false);

  // Community / collaboration state (local-first + shareable JSON packs)
  const [translatorName, setTranslatorName] = useState<string>(() => loadTranslatorName());
  const [profiles, setProfiles] = useState<GameProfile[]>(() => loadProfiles());
  const [glossary, setGlossary] = useState<CommunityGlossaryTerm[]>(() => loadGlossary());
  const [memory, setMemory] = useState<Record<string, TranslationMemoryEntry>>(() =>
    loadTranslationMemory()
  );
  const [collabMap, setCollabMap] = useState<Record<string, LineCollabMeta>>({});
  const [collabModalEntry, setCollabModalEntry] = useState<StructuredEntry | null>(null);

  const [bannerError, setBannerError] = useState<string | null>(null);
  const [bannerNotice, setBannerNotice] = useState<string | null>(null);

  const byteStatsCacheRef = useRef<
    Map<
      string,
      {
        translation: string;
        encoding: SupportedEncoding;
        byteLength: number;
        stripAccents: boolean;
        original: string;
        stat: { used: number; diff: number; unmappable: boolean; missing: string[] };
      }
    >
  >(new Map());

  const isBinary = fileFormat === 'binary';
  const isStructuredBin = Boolean(structuredResult?.isBinaryContainer);

  const loadTranslationsFromStorage = useCallback((fingerprint: string): Record<string, string> => {
    try {
      const saved = localStorage.getItem(fingerprint);
      if (!saved) return {};
      const parsed = JSON.parse(saved);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }, []);

  const saveTranslationsToStorage = useCallback(
    (fingerprint: string, list: StructuredEntry[]) => {
      try {
        const dict: Record<string, string> = {};
        let count = 0;
        for (const item of list) {
          if (item.translation && item.translation !== item.original) {
            dict[item.id] = item.translation;
            count++;
          }
        }
        if (count > 0) {
          localStorage.setItem(fingerprint, JSON.stringify(dict));
        } else {
          localStorage.removeItem(fingerprint);
        }
      } catch {
        // Ignore quota errors on very large files
      }
    },
    []
  );

  const runBinaryExtraction = useCallback(
    (
      data: Uint8Array,
      fileAnalysis: FileAnalysis,
      mode: BinaryScanMode,
      minLen: number,
      noise: boolean,
      nullOnly: boolean,
      previousList?: StructuredEntry[]
    ) => {
      const res =
        mode === 'auto-multi'
          ? extractCombinedBinaryStrings(data, {
              minLength: minLen,
              filterNoise: noise,
              onlyNullTerminated: nullOnly,
            })
          : extractStrings(data, {
              encoding: mode,
              minLength: minLen,
              filterNoise: noise,
              onlyNullTerminated: nullOnly,
            });

      const savedDict = loadTranslationsFromStorage(fileAnalysis.fingerprint);
      const prevMap = new Map<string, string>();
      if (previousList) {
        for (const p of previousList) {
          if (p.translation) prevMap.set(p.id, p.translation);
        }
      }

      const merged: StructuredEntry[] = res.strings.map((item) => ({
        ...item,
        keyLabel: formatHexOffset(item.offset, 6),
        translation: prevMap.get(item.id) ?? savedDict[item.id] ?? '',
      }));

      setStrings(merged);
      setExtractTruncated(res.truncated);
      setPage(0);
      return merged;
    },
    [loadTranslationsFromStorage]
  );

  const stopAutoProcess = useCallback(() => {
    cancelAutoRef.current = true;
    abortControllerRef.current?.abort();
    setAutoProgress((prev) => (prev ? { ...prev, stopping: true } : prev));
  }, []);

  const loadGameBuffer = useCallback(
    (fileName: string, buffer: Uint8Array, decompressedFlag = false) => {
      cancelAutoRef.current = true;
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
      setAutoProgress(null);
      setBannerError(null);
      setBannerNotice(null);
      setWasDecompressed(decompressedFlag);

      const fileAnalysis = analyzeFile(fileName, buffer);
      const comp = detectCompressionMode(buffer);
      setCompressionMode(comp);
      setRawData(buffer);
      setAnalysis(fileAnalysis);
      setSearchQuery('');
      setStatusFilter('all');
      setSelectedForHex(null);
      setHexJumpOffset(0);

      setCollabMap(loadCollabMap(fileAnalysis.fingerprint));
      setCollabModalEntry(null);
      setAdaptModalEntry(null);
      setShowClearModal(false);
      setShowGoogleModal(false);
      byteStatsCacheRef.current.clear();

      // First try universal text/structured formats (JSON, XML, CSV, TSV, PO, INI, RPY, SRT, TXT)
      const structured = parseStructuredGameFile(fileName, buffer);
      if (structured) {
        setFileFormat(structured.format);
        setStructuredResult(structured);
        setExtractTruncated(false);
        const savedDict = loadTranslationsFromStorage(fileAnalysis.fingerprint);
        const merged = structured.entries.map((e) => ({
          ...e,
          translation: e.translation || savedDict[e.id] || '',
        }));
        setStrings(merged);
        setPage(0);
        setActiveTab('strings');

        const restored = merged.filter((m) => m.translation.length > 0).length;
        if (restored > 0) {
          setBannerNotice(`Progresso salvo restaurado (${restored} traduções).`);
        }
        return;
      }

      // Binary mode (auto-combined UTF-8 + UTF-16 LE by default for maximum universal coverage)
      setFileFormat('binary');
      setStructuredResult(null);
      const defaultMode: BinaryScanMode =
        fileAnalysis.detectedEncoding === 'utf16be' ? 'utf16be' : 'auto-multi';
      // Only skip the re-extract effect if setEncodingMode will actually trigger a change
      if (defaultMode !== encodingMode) {
        skipNextExtractRef.current = true;
        setEncodingMode(defaultMode);
      }

      const merged = runBinaryExtraction(
        buffer,
        fileAnalysis,
        defaultMode,
        minLength,
        filterNoise,
        onlyNullTerminated
      );

      const restoredCount = merged.filter((m) => m.translation.length > 0).length;
      if (restoredCount > 0) {
        setBannerNotice(`Progresso salvo restaurado (${restoredCount} traduções).`);
      }

      if ((fileAnalysis.signature.warning || comp) && merged.length < 3) {
        setActiveTab('diagnostics');
      } else {
        setActiveTab('strings');
      }
    },
    [encodingMode, filterNoise, loadTranslationsFromStorage, minLength, onlyNullTerminated, runBinaryExtraction]
  );

  const handleFilePicked = useCallback(
    async (file: File | null | undefined) => {
      if (!file) return;
      if (file.size === 0) {
        setBannerError('O arquivo selecionado está vazio.');
        return;
      }
      if (file.size > 120 * 1024 * 1024) {
        setBannerError(
          'Arquivo muito grande (acima de 120 MB). Tente extrair apenas o arquivo de idioma do jogo.'
        );
        return;
      }
      try {
        const arrayBuffer = await file.arrayBuffer();
        setOriginalCompressionMode(null);
        loadGameBuffer(file.name, new Uint8Array(arrayBuffer), false);
      } catch {
        setBannerError('Não foi possível ler o arquivo selecionado.');
      }
    },
    [loadGameBuffer]
  );

  const handleDecompress = useCallback(async () => {
    if (!rawData || !analysis || !compressionMode) return;
    setIsDecompressing(true);
    setBannerError(null);
    try {
      const inflated = await tryDecompressStream(rawData, compressionMode);
      if (!inflated || inflated.length === 0) {
        setBannerError(
          'Não foi possível descomprimir automaticamente (pode ter cabeçalho próprio do jogo).'
        );
        return;
      }
      setOriginalCompressionMode(compressionMode);
      loadGameBuffer(analysis.fileName, inflated, true);
      setBannerNotice(
        `Arquivo descomprimido com sucesso (${formatBytes(rawData.length)} → ${formatBytes(inflated.length)}).`
      );
    } finally {
      setIsDecompressing(false);
    }
  }, [rawData, analysis, compressionMode, loadGameBuffer]);

  // Re-run binary extraction when controls change (only in binary mode)
  useEffect(() => {
    if (!rawData || !analysis || !isBinary) return;
    if (skipNextExtractRef.current) {
      skipNextExtractRef.current = false;
      return;
    }
    runBinaryExtraction(rawData, analysis, encodingMode, minLength, filterNoise, onlyNullTerminated, strings);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [encodingMode, minLength, filterNoise, onlyNullTerminated]);

  // Persist edits gently to localStorage
  useEffect(() => {
    if (!analysis || strings.length === 0) return;
    const timer = setTimeout(() => {
      saveTranslationsToStorage(analysis.fingerprint, strings);
    }, 350);
    return () => clearTimeout(timer);
  }, [analysis, strings, saveTranslationsToStorage]);

  // Persist collaboration metadata gently to localStorage
  useEffect(() => {
    if (!analysis) return;
    const timer = setTimeout(() => {
      saveCollabMap(analysis.fingerprint, collabMap);
    }, 350);
    return () => clearTimeout(timer);
  }, [analysis, collabMap]);

  const handleChangeTranslatorName = useCallback((name: string) => {
    setTranslatorName(name);
    saveTranslatorName(name);
  }, []);

  const handleUpdateProfiles = useCallback((next: GameProfile[]) => {
    setProfiles(next);
    saveProfiles(next);
  }, []);

  const handleUpdateGlossary = useCallback((next: CommunityGlossaryTerm[]) => {
    setGlossary(next);
    saveGlossary(next);
  }, []);

  const handleUpdateMemory = useCallback((next: Record<string, TranslationMemoryEntry>) => {
    setMemory(next);
    saveTranslationMemory(next);
  }, []);

  const handleUpdateCollabMeta = useCallback(
    (id: string, next: LineCollabMeta) => {
      setCollabMap((prev) => ({ ...prev, [id]: next }));
      if (next.status === 'approved') {
        const entry = strings.find((s) => s.id === id);
        if (entry && entry.translation.trim()) {
          setMemory((prevMem) => {
            const updated = recordMemoryEntries(
              prevMem,
              [{ original: entry.original, translation: entry.translation }],
              next.author || translatorName || 'Anônimo',
              analysis?.fileName
            );
            saveTranslationMemory(updated);
            return updated;
          });
        }
      }
    },
    [analysis?.fileName, strings, translatorName]
  );

  const updateTranslation = useCallback(
    (id: string, value: string, explicitAuthor?: string) => {
      setStrings((prev) =>
        prev.map((item) => (item.id === id ? { ...item, translation: value } : item))
      );
      const author = explicitAuthor || translatorName.trim();
      if (author || !value.trim()) {
        setCollabMap((prev) => {
          const cur = ensureCollabMeta(prev[id], value.trim().length > 0);
          return {
            ...prev,
            [id]: {
              ...cur,
              status: value.trim()
                ? cur.status === 'pending'
                  ? 'translated'
                  : cur.status
                : 'pending',
              author: value.trim() ? author || cur.author : cur.author,
              updatedAt: Date.now(),
            },
          };
        });
      }
    },
    [translatorName]
  );

  const handleCycleStatus = useCallback(
    (entry: StructuredEntry) => {
      const cur = ensureCollabMeta(collabMap[entry.id], entry.translation.trim().length > 0);
      const nextStatus = nextReviewStatus(cur.status);
      handleUpdateCollabMeta(entry.id, {
        ...cur,
        status: nextStatus,
        author: cur.author || translatorName.trim() || 'Anônimo',
        updatedAt: Date.now(),
      });
    },
    [collabMap, handleUpdateCollabMeta, translatorName]
  );

  const handleApplyProfile = useCallback(
    (profile: GameProfile) => {
      if (isBinary) {
        setEncodingMode(profile.encodingMode);
        setMinLength(profile.minLength);
        setFilterNoise(profile.filterNoise);
        setOnlyNullTerminated(profile.onlyNullTerminated);
      }
      setStripAccents(profile.stripAccents);
      setStrictLimit(profile.strictLimit);
      setKeepOriginalIfOver(profile.keepOriginalIfOver);
      if (profile.gameContext) setGameContext(profile.gameContext);
      setBannerNotice(`Perfil "${profile.gameName}" aplicado.`);
      if (rawData && analysis) setActiveTab('strings');
    },
    [analysis, isBinary, rawData]
  );

  const handleApplyMemoryToFile = useCallback(() => {
    let applied = 0;
    const authorUpdates: Record<string, LineCollabMeta> = {};
    const updated = strings.map((s) => {
      if (s.translation.trim()) return s;
      const hit = memory[s.original.trim()];
      if (!hit) return s;
      applied++;
      const cur = ensureCollabMeta(collabMap[s.id], true);
      authorUpdates[s.id] = {
        ...cur,
        status: 'translated',
        author: hit.author || cur.author || 'Memória',
        updatedAt: Date.now(),
      };
      return { ...s, translation: hit.translation };
    });
    if (applied > 0) {
      setStrings(updated);
      setCollabMap((prev) => ({ ...prev, ...authorUpdates }));
    }
    return applied;
  }, [collabMap, memory, strings]);

  const handleSaveCurrentToMemory = useCallback(() => {
    const items = strings
      .filter((s) => s.translation.trim() && s.translation !== s.original)
      .map((s) => ({ original: s.original, translation: s.translation }));
    if (items.length === 0) return 0;
    const updated = recordMemoryEntries(
      memory,
      items,
      translatorName || 'Anônimo',
      analysis?.fileName
    );
    setMemory(updated);
    saveTranslationMemory(updated);
    return items.length;
  }, [analysis?.fileName, memory, strings, translatorName]);

  const handleExportCommunityPack = useCallback(() => {
    if (!analysis) return;
    const pack = buildCommunityPack({
      fileName: analysis.fileName,
      author: translatorName || 'Anônimo',
      glossary,
      strings,
      collab: collabMap,
    });
    const base = analysis.fileName.replace(/\.[^.]+$/, '');
    triggerJsonDownload(`${base}_pacote_equipe.json`, pack);
    setBannerNotice(`Pacote colaborativo salvo (${pack.entries.length} entradas).`);
  }, [analysis, collabMap, glossary, strings, translatorName]);

  const handleImportCommunityPack = useCallback(
    (pack: CommunityProjectPack) => {
      const byId = new Map<string, CommunityProjectPack['entries'][number]>();
      const byOrig = new Map<string, CommunityProjectPack['entries'][number]>();
      for (const e of pack.entries) {
        if (!e) continue;
        if (typeof e.id === 'string') byId.set(e.id, e);
        if (typeof e.original === 'string') byOrig.set(e.original, e);
      }

      let applied = 0;
      const nextCollab = { ...collabMap };
      const updated = strings.map((s) => {
        const inc = byId.get(s.id) ?? byOrig.get(s.original);
        if (!inc) return s;
        applied++;
        const cur = ensureCollabMeta(nextCollab[s.id], Boolean(s.translation.trim() || inc.translation.trim()));
        const mergedComments = [...cur.comments];
        const existingCommentIds = new Set(mergedComments.map((c) => c.id));
        for (const c of inc.comments || []) {
          if (!existingCommentIds.has(c.id)) mergedComments.push(c);
        }
        const mergedSuggestions = [...cur.suggestions];
        const existingSugIds = new Set(mergedSuggestions.map((sg) => sg.id));
        for (const sg of inc.suggestions || []) {
          if (!existingSugIds.has(sg.id)) mergedSuggestions.push(sg);
        }
        nextCollab[s.id] = {
          status: inc.status || cur.status,
          author: inc.author || cur.author || pack.author,
          updatedAt: Math.max(cur.updatedAt || 0, inc.updatedAt || 0) || Date.now(),
          comments: mergedComments,
          suggestions: mergedSuggestions,
        };
        return inc.translation ? { ...s, translation: inc.translation } : s;
      });

      if (applied > 0) {
        setStrings(updated);
        setCollabMap(nextCollab);
      }
      if (Array.isArray(pack.glossary) && pack.glossary.length > 0) {
        const mergedGlossary = new Map<string, CommunityGlossaryTerm>();
        glossary.forEach((g) => mergedGlossary.set(g.source.toLowerCase(), g));
        pack.glossary.forEach((g) => {
          if (g && typeof g.source === 'string') {
            mergedGlossary.set(g.source.toLowerCase(), g);
          }
        });
        handleUpdateGlossary(Array.from(mergedGlossary.values()));
      }
      setBannerNotice(`Pacote mesclado: ${applied} entradas atualizadas.`);
      setActiveTab('strings');
    },
    [collabMap, glossary, handleUpdateGlossary, strings]
  );

  // Incremental byte stats cache: editing 1 row only recomputes 1 row (fast even at 12,000 lines!)
  const byteStatsById = useMemo(() => {
    const cache = byteStatsCacheRef.current;
    const map = new Map<
      string,
      { used: number; diff: number; unmappable: boolean; missing: string[] }
    >();
    for (const s of strings) {
      if (!s.translation) continue;
      const prev = cache.get(s.id);
      if (
        prev &&
        prev.translation === s.translation &&
        prev.encoding === s.encoding &&
        prev.byteLength === s.byteLength &&
        prev.stripAccents === stripAccents &&
        prev.original === s.original
      ) {
        map.set(s.id, prev.stat);
        continue;
      }
      const encoded = encodeString(s.translation, s.encoding, stripAccents);
      const used = encoded.bytes.length;
      const stat = {
        used,
        diff: used - s.byteLength,
        unmappable: encoded.unmappable,
        missing: findMissingPlaceholders(s.original, s.translation),
      };
      cache.set(s.id, {
        translation: s.translation,
        encoding: s.encoding,
        byteLength: s.byteLength,
        stripAccents,
        original: s.original,
        stat,
      });
      map.set(s.id, stat);
    }
    return map;
  }, [strings, stripAccents]);

  const summary = useMemo(() => {
    let translated = 0;
    let pending = 0;
    let overflow = 0;
    let reviewed = 0;
    let approved = 0;
    for (const s of strings) {
      if (s.translation && s.translation.trim() !== '') {
        translated++;
        if (!isStructuredBin) {
          const st = byteStatsById.get(s.id);
          if (st && st.diff > 0) overflow++;
        }
      } else {
        pending++;
      }
      const meta = collabMap[s.id];
      if (meta?.status === 'reviewed') reviewed++;
      if (meta?.status === 'approved') approved++;
    }
    return { total: strings.length, translated, pending, overflow, reviewed, approved };
  }, [strings, byteStatsById, collabMap, isStructuredBin]);

  // Single-pass count of empty lines whose exact trimmed original text already has a translation
  const duplicateFillableCount = useMemo(() => {
    const known = new Set<string>();
    const emptyCounts = new Map<string, number>();
    for (const s of strings) {
      const key = s.original.trim();
      if (!key) continue;
      if (s.translation && s.translation.trim() !== '') {
        known.add(key);
      } else {
        emptyCounts.set(key, (emptyCounts.get(key) ?? 0) + 1);
      }
    }
    let count = 0;
    for (const key of known) {
      count += emptyCounts.get(key) ?? 0;
    }
    return count;
  }, [strings]);

  const handlePropagateDuplicates = useCallback(() => {
    const dict = new Map<string, string>();
    for (const s of strings) {
      if (s.translation && s.translation.trim() !== '') {
        const key = s.original.trim();
        if (key && !dict.has(key)) {
          dict.set(key, s.translation);
        }
      }
    }
    if (dict.size === 0) return;

    let applied = 0;
    const author = translatorName.trim() || 'Duplicada';
    const metaUpdates: Record<string, LineCollabMeta> = {};
    const updated = strings.map((s) => {
      if (s.translation && s.translation.trim() !== '') return s;
      const hit = dict.get(s.original.trim());
      if (!hit) return s;
      applied++;
      const cur = ensureCollabMeta(collabMap[s.id], true);
      metaUpdates[s.id] = {
        ...cur,
        status: cur.status === 'pending' ? 'translated' : cur.status,
        author: cur.author || author,
        updatedAt: Date.now(),
      };
      return { ...s, translation: hit };
    });

    if (applied > 0) {
      setStrings(updated);
      setCollabMap((prev) => ({ ...prev, ...metaUpdates }));
      setBannerNotice(
        `${applied.toLocaleString('pt-BR')} ${applied === 1 ? 'fala repetida preenchida' : 'falas repetidas preenchidas'} (nenhuma tradução existente foi sobrescrita).`
      );
      playAppSound('apply', soundPrefs);
    }
  }, [collabMap, strings, translatorName, soundPrefs]);

  const filteredStrings = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return strings.filter((s) => {
      if (statusFilter === 'pending' && s.translation.trim() !== '') return false;
      if (statusFilter === 'translated' && s.translation.trim() === '') return false;
      if (statusFilter === 'reviewed' && collabMap[s.id]?.status !== 'reviewed') return false;
      if (statusFilter === 'approved' && collabMap[s.id]?.status !== 'approved') return false;
      if (statusFilter === 'overflow') {
        if (isStructuredBin) return false;
        const st = byteStatsById.get(s.id);
        if (!st || st.diff <= 0) return false;
      }
      if (q) {
        const inOrig = s.original.toLowerCase().includes(q);
        const inTrans = s.translation.toLowerCase().includes(q);
        const inLoc = formatEntryLocation(s, isBinary).toLowerCase().includes(q);
        if (!inOrig && !inTrans && !inLoc) return false;
      }
      return true;
    });
  }, [strings, statusFilter, searchQuery, byteStatsById, collabMap, isBinary, isStructuredBin]);

  const totalPages = Math.max(1, Math.ceil(filteredStrings.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const pageItems = useMemo(
    () => filteredStrings.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE),
    [filteredStrings, safePage]
  );

  // Core API caller returning Map<id, translation>
  const callTranslateApi = useCallback(
    async (
      items: Array<{
        id: string;
        text: string;
        maxBytes: number;
        currentTranslation?: string;
        currentBytes?: number;
      }>,
      opts: { shortenMode?: boolean; encoding?: string } = {}
    ): Promise<Map<string, string>> => {
      const waitAbortable = (ms: number, signal?: AbortSignal) =>
        new Promise<void>((resolve) => {
          if (signal?.aborted || cancelAutoRef.current) {
            resolve();
            return;
          }
          const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
          }, ms);
          const onAbort = () => {
            clearTimeout(timer);
            resolve();
          };
          signal?.addEventListener('abort', onAbort, { once: true });
        });

      const signal = abortControllerRef.current?.signal;

      // Use browser-side Google Translate when selected (never for shortenMode, which requires AI)
      if (!opts.shortenMode && translateEngine !== 'gemini') {
        if (cancelAutoRef.current || signal?.aborted) {
          throw new DOMException('Operação cancelada pelo usuário.', 'AbortError');
        }
        return await translateBatchWithGoogle(items, {
          glossary,
          signal,
          targetLang: targetLang.googleCode,
        });
      }

      let lastErr: Error | null = null;

      for (let attempt = 0; attempt < 3; attempt++) {
        if (cancelAutoRef.current || signal?.aborted) {
          throw new DOMException('Operação cancelada pelo usuário.', 'AbortError');
        }
        try {
          const res = await fetch('/api/translate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal,
            body: JSON.stringify({
              strings: items,
              targetLang: targetLang.aiName,
              gameContext: gameContext.trim(),
              stripAccents,
              strictLimit: opts.shortenMode ? true : strictLimit,
              shortenMode: Boolean(opts.shortenMode),
              encoding: opts.encoding || 'utf8',
              glossary: glossary.length > 0
                ? glossary.map((g) => ({
                    source: g.source,
                    target: g.target,
                    doNotTranslate: g.doNotTranslate,
                  }))
                : undefined,
            }),
          });

          if (cancelAutoRef.current || signal?.aborted) {
            throw new DOMException('Operação cancelada pelo usuário.', 'AbortError');
          }

          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            const msg = data?.error || `Erro HTTP ${res.status}`;
            const isHardQuota = /Cota diária|Settings > Secrets|401|403/i.test(msg);
            if (!isHardQuota && (res.status === 429 || res.status >= 500) && attempt < 1) {
              await waitAbortable(res.status === 429 ? 1500 : 800, signal);
              lastErr = new Error(msg);
              continue;
            }
            throw new Error(msg);
          }

          const returned: Array<{ id: string; translation: string }> = data.translations || [];
          const map = new Map<string, string>();
          for (const r of returned) {
            if (r && typeof r.id === 'string' && typeof r.translation === 'string') {
              map.set(r.id, r.translation);
            }
          }
          return map;
        } catch (err) {
          if (
            cancelAutoRef.current ||
            signal?.aborted ||
            (err instanceof Error && err.name === 'AbortError')
          ) {
            throw new DOMException('Operação cancelada pelo usuário.', 'AbortError');
          }
          lastErr = err instanceof Error ? err : new Error(String(err));
          const isFatal = /Chave da API|Cota diária|Settings > Secrets|Limite temporário|429|401|403/i.test(lastErr.message);
          if (attempt < 1 && !isFatal) {
            await waitAbortable(800, signal);
            continue;
          }
          throw lastErr;
        }
      }

      throw lastErr || new Error('Falha ao traduzir.');
    },
    [gameContext, glossary, stripAccents, strictLimit, translateEngine, targetLang]
  );

  // Shorten overflowing entries using deduplication + parallel AI workers (up to 2 passes)
  const runShortenPass = useCallback(
    async (
      entries: StructuredEntry[],
      currentTranslations: Map<string, string>,
      onProgress?: (done: number, total: number, fixedSoFar: number) => void
    ): Promise<{ fixed: number; remaining: StructuredEntry[] }> => {
      const { batchSize, workers } = SPEED_CONFIGS[speedMode];
      let fixed = 0;
      let toFix = entries.filter((e) => {
        const trans = currentTranslations.get(e.id) ?? e.translation;
        if (!trans) return false;
        return encodeString(trans, e.encoding, stripAccents).bytes.length > e.byteLength;
      });
      const initialTotal = toFix.length;

      for (let attempt = 0; attempt < 2 && toFix.length > 0; attempt++) {
        if (cancelAutoRef.current) break;

        // Group identical (original + current translation + byte limit + encoding) so duplicates run once
        const groups = new Map<string, StructuredEntry[]>();
        for (const e of toFix) {
          const cur = currentTranslations.get(e.id) ?? e.translation;
          const key = `${e.original}\0${cur}\0${e.byteLength}\0${e.encoding}`;
          const list = groups.get(key);
          if (list) list.push(e);
          else groups.set(key, [e]);
        }

        const reps = Array.from(groups.values()).map((g) => g[0]);
        const chunks: StructuredEntry[][] = [];
        for (let i = 0; i < reps.length; i += batchSize) {
          chunks.push(reps.slice(i, i + batchSize));
        }

        const stillOverflow: StructuredEntry[] = [];
        let processedInPass = 0;
        let nextIdx = 0;
        let firstErr: unknown = null;

        const runShortenWorker = async () => {
          while (!cancelAutoRef.current && !firstErr) {
            const idx = nextIdx++;
            if (idx >= chunks.length) break;
            const chunk = chunks[idx];
            const payload = chunk.map((e) => {
              const cur = currentTranslations.get(e.id) ?? e.translation;
              return {
                id: e.id,
                text: e.original,
                maxBytes: e.byteLength,
                currentTranslation: cur,
                currentBytes: encodeString(cur, e.encoding, stripAccents).bytes.length,
              };
            });

            const encHint = chunk[0]?.encoding || 'utf8';
            let shortenedMap: Map<string, string>;
            try {
              shortenedMap = await callTranslateApi(payload, {
                shortenMode: true,
                encoding: encHint,
              });
            } catch (err) {
              if (
                cancelAutoRef.current ||
                (err instanceof Error && err.name === 'AbortError')
              ) {
                break;
              }
              firstErr = err;
              break;
            }

            if (cancelAutoRef.current) break;

            const updates = new Map<string, string>();
            let chunkMembersCount = 0;

            for (const rep of chunk) {
              const cur = currentTranslations.get(rep.id) ?? rep.translation;
              const key = `${rep.original}\0${cur}\0${rep.byteLength}\0${rep.encoding}`;
              const group = groups.get(key) || [rep];
              chunkMembersCount += group.length;
              const candidate = shortenedMap.get(rep.id);
              if (!candidate) {
                stillOverflow.push(...group);
                continue;
              }
              const prevLen = encodeString(cur, rep.encoding, stripAccents).bytes.length;
              const newLen = encodeString(candidate, rep.encoding, stripAccents).bytes.length;
              if (newLen < prevLen) {
                for (const member of group) {
                  currentTranslations.set(member.id, candidate);
                  updates.set(member.id, candidate);
                  if (newLen <= member.byteLength) fixed++;
                  else stillOverflow.push(member);
                }
              } else {
                stillOverflow.push(...group);
              }
            }

            if (updates.size > 0) {
              setStrings((prev) =>
                prev.map((s) => (updates.has(s.id) ? { ...s, translation: updates.get(s.id)! } : s))
              );
            }

            processedInPass += chunkMembersCount;
            onProgress?.(
              attempt === 0 ? Math.min(processedInPass, initialTotal) : initialTotal,
              initialTotal,
              fixed
            );
          }
        };

        const workerCount = Math.min(workers, chunks.length);
        await Promise.all(Array.from({ length: workerCount }, () => runShortenWorker()));

        if (firstErr && !cancelAutoRef.current) throw firstErr;
        if (cancelAutoRef.current) return { fixed, remaining: toFix };
        toFix = stillOverflow;
      }

      return { fixed, remaining: toFix };
    },
    [callTranslateApi, speedMode, stripAccents]
  );

  // Translate single item or current page
  const translateBatch = useCallback(
    async (items: StructuredEntry[]) => {
      if (items.length === 0) return;
      setBannerError(null);
      setBannerNotice(null);

      const ids = items.map((i) => i.id);
      setTranslatingIds((prev) => {
        const next = new Set(prev);
        ids.forEach((id) => next.add(id));
        return next;
      });
      if (items.length > 1) setIsTranslatingBatch(true);

      try {
        const encHint = items[0]?.encoding || 'utf8';
        const map = await callTranslateApi(
          items.map((i) => ({
            id: i.id,
            text: i.original,
            maxBytes: i.byteLength,
          })),
          { encoding: encHint }
        );

        const shouldAutoShorten = strictLimit && translateEngine !== 'google';
        if (shouldAutoShorten) {
          setStrings((prev) =>
            prev.map((s) => (map.has(s.id) ? { ...s, translation: map.get(s.id)! } : s))
          );
          cancelAutoRef.current = false;
          const { fixed, remaining } = await runShortenPass(items, map);
          let keptOriginal = 0;
          if (keepOriginalIfOver && remaining.length > 0) {
            const revertIds = new Set(remaining.map((r) => r.id));
            setStrings((prev) =>
              prev.map((s) => (revertIds.has(s.id) ? { ...s, translation: '' } : s))
            );
            keptOriginal = remaining.length;
          }
          if (items.length > 1 || keptOriginal > 0) {
            const stillOver = keepOriginalIfOver ? 0 : remaining.length;
            setBannerNotice(
              `${Math.max(0, map.size - keptOriginal)} traduzidas${
                fixed > 0 ? ` · ${fixed} encurtadas para caber` : ''
              }${keptOriginal > 0 ? ` · ${keptOriginal} mantidas no original (passaram do limite)` : ''}${
                stillOver > 0 ? ` · ${stillOver} ainda acima do limite` : ''
              }.`
            );
          }
        } else if (keepOriginalIfOver) {
          const filteredMap = new Map<string, string>();
          let keptOriginal = 0;
          for (const item of items) {
            const val = map.get(item.id);
            if (val === undefined) continue;
            const len = encodeString(val, item.encoding, stripAccents).bytes.length;
            if (len > item.byteLength) keptOriginal++;
            else filteredMap.set(item.id, val);
          }
          if (filteredMap.size > 0) {
            setStrings((prev) =>
              prev.map((s) =>
                filteredMap.has(s.id) ? { ...s, translation: filteredMap.get(s.id)! } : s
              )
            );
          }
          if (items.length > 1) {
            setBannerNotice(
              `${filteredMap.size} strings traduzidas nesta página${
                keptOriginal > 0 ? ` · ${keptOriginal} mantidas no original (passaram do limite)` : ''
              }.`
            );
          } else if (keptOriginal > 0) {
            setBannerNotice('Tradução descartada por passar do limite; texto original mantido.');
          }
        } else {
          setStrings((prev) =>
            prev.map((s) => (map.has(s.id) ? { ...s, translation: map.get(s.id)! } : s))
          );
          if (map.size > 0 && items.length > 1) {
            setBannerNotice(`${map.size} strings traduzidas nesta página.`);
          }
        }
        if (items.length > 1 && map.size > 0) {
          playAppSound('complete', soundPrefs);
        }
      } catch (err: unknown) {
        setBannerError(
          err instanceof Error ? err.message : 'Erro inesperado ao traduzir as strings.'
        );
        playAppSound('error', soundPrefs);
      } finally {
        setTranslatingIds((prev) => {
          const next = new Set(prev);
          ids.forEach((id) => next.delete(id));
          return next;
        });
        if (items.length > 1) setIsTranslatingBatch(false);
      }
    },
    [callTranslateApi, runShortenPass, strictLimit, keepOriginalIfOver, stripAccents, translateEngine, soundPrefs]
  );

  // Auto-translate ALL pending entries across entire file, strictly respecting original limits
  const handleTranslateAll = useCallback(async () => {
    const targetList = strings.filter((s) => !s.translation.trim());
    if (targetList.length === 0) {
      setBannerNotice('Todas as strings já estão traduzidas.');
      return;
    }

    const isGoogleMode = translateEngine !== 'gemini';
    const { batchSize, workers } = isGoogleMode
      ? { batchSize: 20, workers: 1 }
      : SPEED_CONFIGS[speedMode];
    const startedAt = Date.now();
    cancelAutoRef.current = false;
    abortControllerRef.current?.abort();
    abortControllerRef.current = new AbortController();
    setBannerError(null);
    setBannerNotice(null);
    setAutoProgress({
      active: true,
      phase: 'translating',
      done: 0,
      total: targetList.length,
      shortenedFixed: 0,
      stillOverflow: 0,
      startedAt,
    });

    const latestMap = new Map<string, string>();
    const overflowCandidates: StructuredEntry[] = [];
    let completed = 0;
    let reusedCount = 0;
    let keptOriginalCount = 0;

    // 1. Seed deduplication cache from saved Translation Memory AND already-translated strings
    const textCache = new Map<string, string>();
    for (const m of Object.values(memory)) {
      if (m.original && m.translation) textCache.set(m.original, m.translation);
    }
    for (const s of strings) {
      if (s.translation && s.translation.trim() !== '') {
        textCache.set(s.original, s.translation);
      }
    }

    // 2. Group pending strings by identical original text so duplicates are translated only once
    const instantUpdates = new Map<string, string>();
    const uniqueGroups = new Map<string, StructuredEntry[]>();
    let cachedInstantDone = 0;

    for (const item of targetList) {
      const cached = textCache.get(item.original);
      if (cached !== undefined) {
        const len = encodeString(cached, item.encoding, stripAccents).bytes.length;
        if (keepOriginalIfOver && !strictLimit && len > item.byteLength) {
          keptOriginalCount++;
        } else {
          instantUpdates.set(item.id, cached);
          latestMap.set(item.id, cached);
          reusedCount++;
          if (len > item.byteLength) overflowCandidates.push(item);
        }
        cachedInstantDone++;
      } else {
        const list = uniqueGroups.get(item.original);
        if (list) list.push(item);
        else uniqueGroups.set(item.original, [item]);
      }
    }

    if (cachedInstantDone > 0) {
      if (instantUpdates.size > 0) {
        setStrings((prev) =>
          prev.map((s) => (instantUpdates.has(s.id) ? { ...s, translation: instantUpdates.get(s.id)! } : s))
        );
      }
      completed += cachedInstantDone;
      setAutoProgress({
        active: true,
        phase: 'translating',
        done: completed,
        total: targetList.length,
        shortenedFixed: 0,
        stillOverflow: overflowCandidates.length,
        startedAt,
      });
    }

    const representatives = Array.from(uniqueGroups.values()).map((g) => g[0]);
    const chunks: StructuredEntry[][] = [];
    for (let i = 0; i < representatives.length; i += batchSize) {
      chunks.push(representatives.slice(i, i + batchSize));
    }

    let nextChunkIdx = 0;
    let firstError: unknown = null;

    let failedCount = 0;

    // Resiliently translate a chunk; if it fails (e.g. truncated JSON), split in half and retry
    const translateChunkResilient = async (
      chunk: StructuredEntry[]
    ): Promise<Map<string, string>> => {
      if (cancelAutoRef.current) return new Map();
      const encHint = chunk[0]?.encoding || 'utf8';
      try {
        return await callTranslateApi(
          chunk.map((item) => ({
            id: item.id,
            text: item.original,
            maxBytes: item.byteLength,
          })),
          { encoding: encHint }
        );
      } catch (err) {
        if (
          cancelAutoRef.current ||
          (err instanceof Error && err.name === 'AbortError')
        ) {
          return new Map();
        }
        // Hard auth, quota, rate-limit, or Google block errors must stop immediately instead of splitting down to 1 item
        const msg = err instanceof Error ? err.message : String(err);
        if (
          /Chave da API|Cota diária|Settings > Secrets|Limite temporário|Google Tradutor|bloqueou|CAPTCHA|Google Web|429|401|403/i.test(
            msg
          )
        ) {
          throw err;
        }
        if (chunk.length <= 1) {
          failedCount += chunk.length;
          return new Map();
        }
        const mid = Math.ceil(chunk.length / 2);
        const left = await translateChunkResilient(chunk.slice(0, mid));
        if (cancelAutoRef.current) return left;
        const right = await translateChunkResilient(chunk.slice(mid));
        const merged = new Map<string, string>(left);
        right.forEach((v, k) => merged.set(k, v));
        return merged;
      }
    };

    const runWorker = async () => {
      while (!cancelAutoRef.current && !firstError) {
        const idx = nextChunkIdx++;
        if (idx >= chunks.length) break;
        const chunk = chunks[idx];

        try {
          const map = await translateChunkResilient(chunk);

          const batchUpdates = new Map<string, string>();
          let chunkDone = 0;

          for (const rep of chunk) {
            const val = map.get(rep.id);
            if (val === undefined) continue;
            textCache.set(rep.original, val);
            const group = uniqueGroups.get(rep.original) || [rep];
            if (group.length > 1) reusedCount += group.length - 1;
            for (const member of group) {
              const len = encodeString(val, member.encoding, stripAccents).bytes.length;
              if (keepOriginalIfOver && !strictLimit && len > member.byteLength) {
                keptOriginalCount++;
              } else {
                batchUpdates.set(member.id, val);
                latestMap.set(member.id, val);
                if (len > member.byteLength) overflowCandidates.push(member);
              }
              chunkDone++;
            }
          }

          if (batchUpdates.size > 0) {
            setStrings((prev) =>
              prev.map((s) => (batchUpdates.has(s.id) ? { ...s, translation: batchUpdates.get(s.id)! } : s))
            );
          }

          completed += chunkDone;
          setAutoProgress({
            active: true,
            phase: 'translating',
            done: Math.min(completed + failedCount, targetList.length),
            total: targetList.length,
            shortenedFixed: 0,
            stillOverflow: overflowCandidates.length,
            startedAt,
          });
        } catch (err) {
          firstError = err;
          cancelAutoRef.current = true;
          break;
        }
      }
    };

    try {
      if (chunks.length > 0) {
        const workerCount = Math.min(workers, chunks.length);
        await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
      }

      if (firstError) throw firstError;

      let fixedCount = 0;
      let remainingCount = overflowCandidates.length;

      const shouldAutoShortenAll = strictLimit && translateEngine !== 'google';
      if (!cancelAutoRef.current && shouldAutoShortenAll && overflowCandidates.length > 0) {
        const shortenStartedAt = Date.now();
        setAutoProgress({
          active: true,
          phase: 'shortening',
          done: 0,
          total: overflowCandidates.length,
          shortenedFixed: 0,
          stillOverflow: overflowCandidates.length,
          startedAt: shortenStartedAt,
        });
        const res = await runShortenPass(overflowCandidates, latestMap, (done, total, fixedSoFar) => {
          setAutoProgress({
            active: true,
            phase: 'shortening',
            done,
            total,
            shortenedFixed: fixedSoFar,
            stillOverflow: Math.max(0, total - fixedSoFar),
            startedAt: shortenStartedAt,
          });
        });
        fixedCount = res.fixed;
        remainingCount = res.remaining.length;
        if (keepOriginalIfOver && res.remaining.length > 0) {
          const revertIds = new Set(res.remaining.map((r) => r.id));
          setStrings((prev) =>
            prev.map((s) => (revertIds.has(s.id) ? { ...s, translation: '' } : s))
          );
          keptOriginalCount += res.remaining.length;
          remainingCount = 0;
        }
      }

      const appliedCount = Math.max(0, completed - keptOriginalCount);
      const dupNote = reusedCount > 0 ? ` (${reusedCount} repetidas instantâneas)` : '';
      const keptNote =
        keptOriginalCount > 0
          ? ` · ${keptOriginalCount} mantidas no original (passaram do limite)`
          : '';
      const failNote =
        failedCount > 0 ? ` · ${failedCount} falharam (clique em Traduzir tudo para tentar novamente)` : '';
      if (cancelAutoRef.current) {
        setBannerNotice(`Tradução automática pausada (${appliedCount} de ${targetList.length} concluídas${dupNote}${keptNote}).`);
      } else if (!strictLimit) {
        setBannerNotice(
          `Concluído: ${appliedCount} strings traduzidas${dupNote}${keptNote}${
            remainingCount > 0
              ? ` · ${remainingCount} passaram do limite (pronto para exportar inteiro ou usar "Corrigir limite")`
              : keptOriginalCount === 0
                ? ' · todas couberam no limite original!'
                : ''
          }${failNote}.`
        );
      } else {
        setBannerNotice(
          `Concluído: ${appliedCount} strings traduzidas${dupNote}${
            fixedCount > 0 ? ` · ${fixedCount} ajustadas para caber no limite` : ''
          }${keptNote}${remainingCount > 0 ? ` · ${remainingCount} ainda passaram do limite` : ''}${failNote}.`
        );
      }
      if (!cancelAutoRef.current && appliedCount > 0) {
        playAppSound('complete', soundPrefs);
      }
    } catch (err: unknown) {
      setBannerError(
        err instanceof Error
          ? `${err.message} (${completed} strings já foram salvas.)`
          : 'Erro durante a tradução automática.'
      );
      playAppSound('error', soundPrefs);
    } finally {
      abortControllerRef.current = null;
      setAutoProgress(null);
    }
  }, [strings, memory, speedMode, callTranslateApi, runShortenPass, strictLimit, keepOriginalIfOver, stripAccents, translateEngine, soundPrefs]);

  const handleShortenOverflowing = useCallback(async () => {
    const overItems = strings.filter((s) => {
      const st = byteStatsById.get(s.id);
      return st && st.diff > 0;
    });
    if (overItems.length === 0) return;

    const shortenStartedAt = Date.now();
    cancelAutoRef.current = false;
    abortControllerRef.current?.abort();
    abortControllerRef.current = new AbortController();
    setBannerError(null);
    setBannerNotice(null);
    setAutoProgress({
      active: true,
      phase: 'shortening',
      done: 0,
      total: overItems.length,
      shortenedFixed: 0,
      stillOverflow: overItems.length,
      startedAt: shortenStartedAt,
    });

    try {
      const currentMap = new Map<string, string>();
      overItems.forEach((o) => currentMap.set(o.id, o.translation));
      const { fixed, remaining } = await runShortenPass(overItems, currentMap, (done, total, fixedSoFar) => {
        setAutoProgress({
          active: true,
          phase: 'shortening',
          done,
          total,
          shortenedFixed: fixedSoFar,
          stillOverflow: Math.max(0, total - fixedSoFar),
          startedAt: shortenStartedAt,
        });
      });
      if (cancelAutoRef.current) {
        setBannerNotice(
          `Correção de limite pausada (${fixed} ${fixed === 1 ? 'frase corrigida' : 'frases corrigidas'} antes de parar).`
        );
      } else {
        setBannerNotice(
          `${fixed} ${fixed === 1 ? 'frase corrigida' : 'frases corrigidas'} para caber no limite original${
            remaining.length > 0 ? ` · ${remaining.length} ainda acima do limite` : ''
          }.`
        );
        playAppSound('complete', soundPrefs);
      }
    } catch (err: unknown) {
      if (cancelAutoRef.current || (err instanceof Error && err.name === 'AbortError')) {
        setBannerNotice('Correção de limite pausada.');
      } else {
        setBannerError(err instanceof Error ? err.message : 'Erro ao corrigir o limite das traduções.');
        playAppSound('error', soundPrefs);
      }
    } finally {
      abortControllerRef.current = null;
      setAutoProgress(null);
    }
  }, [strings, byteStatsById, runShortenPass, soundPrefs]);

  const handleTranslatePage = () => {
    const untranslated = pageItems.filter((i) => !i.translation.trim());
    const target = untranslated.length > 0 ? untranslated : pageItems;
    translateBatch(target);
  };

  const handleImportTranslations = async (file: File | null | undefined) => {
    if (!file) return;
    try {
      const content = await file.text();
      if (file.name.toLowerCase().endsWith('.json')) {
        try {
          const maybePack = JSON.parse(content) as CommunityProjectPack;
          if (maybePack?.kind === 'bintext-community-pack' && Array.isArray(maybePack.entries)) {
            handleImportCommunityPack(maybePack);
            return;
          }
        } catch {
          // fall through to standard parser
        }
      }

      const map = parseImportedTranslations(content, file.name);
      if (map.size === 0) {
        setBannerError('Nenhuma tradução válida encontrada neste arquivo JSON, CSV ou TXT em blocos.');
        return;
      }
      // Compute updated list and count outside setStrings so React batching never reports 0
      let applied = 0;
      const updated = strings.map((s) => {
        const found = map.get(s.id) ?? map.get(`orig:${s.original}`);
        if (found !== undefined) {
          applied++;
          return { ...s, translation: found };
        }
        return s;
      });
      if (applied > 0) {
        setStrings(updated);
        playAppSound('export', soundPrefs);
      }
      setBannerNotice(`${applied} traduções importadas de ${file.name}.`);
      setBannerError(null);
    } catch {
      setBannerError('Não foi possível ler o arquivo de traduções. Use um JSON, CSV ou blocos TXT exportado aqui.');
      playAppSound('error', soundPrefs);
    }
  };

  const handleInspectInHex = (item: StructuredEntry) => {
    if (!isBinary) return;
    setSelectedForHex(item);
    setHexJumpOffset(item.offset);
    setActiveTab('hex');
  };

  const openClearModal = useCallback(() => {
    setClearMemoryToo(false);
    setClearCollabToo(false);
    setShowClearModal(true);
  }, []);

  const handleClearAllTranslations = useCallback(() => {
    if (!analysis) return;
    cancelAutoRef.current = true;
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setAutoProgress(null);

    const clearedCount = summary.translated;
    setStrings((prev) => prev.map((s) => (s.translation ? { ...s, translation: '' } : s)));
    byteStatsCacheRef.current.clear();
    try {
      localStorage.removeItem(analysis.fingerprint);
    } catch {
      // ignore
    }

    let nextCollab: Record<string, LineCollabMeta> = {};
    if (!clearCollabToo) {
      for (const [id, meta] of Object.entries(collabMap)) {
        if ((meta.comments && meta.comments.length > 0) || (meta.suggestions && meta.suggestions.length > 0)) {
          nextCollab[id] = {
            ...meta,
            status: 'pending',
            author: undefined,
            updatedAt: Date.now(),
          };
        }
      }
    }
    setCollabMap(nextCollab);
    saveCollabMap(analysis.fingerprint, nextCollab);

    if (clearMemoryToo) {
      setMemory({});
      saveTranslationMemory({});
    }

    setStatusFilter('all');
    setPage(0);
    setShowClearModal(false);
    setBannerError(null);
    const extras: string[] = [];
    if (clearMemoryToo) extras.push('memória de tradução limpa');
    if (clearCollabToo) extras.push('notas e sugestões limpas');
    setBannerNotice(
      `Traduções limpas (${clearedCount.toLocaleString('pt-BR')} ${
        clearedCount === 1 ? 'frase' : 'frases'
      }${extras.length > 0 ? ` · ${extras.join(' · ')}` : ''}). Pronto para começar do zero.`
    );
  }, [analysis, clearCollabToo, clearMemoryToo, collabMap, summary.translated]);

  const handleApplyGoogleWebBatch = useCallback(
    (updates: Map<string, string>) => {
      if (updates.size === 0) return;
      setStrings((prev) =>
        prev.map((s) => (updates.has(s.id) ? { ...s, translation: updates.get(s.id)! } : s))
      );
      const author = translatorName.trim() || 'Google Web';
      setCollabMap((prev) => {
        const next = { ...prev };
        updates.forEach((_, id) => {
          const cur = ensureCollabMeta(next[id], true);
          next[id] = {
            ...cur,
            status: cur.status === 'pending' ? 'translated' : cur.status,
            author: cur.author || author,
            updatedAt: Date.now(),
          };
        });
        return next;
      });
      setBannerError(null);
      setBannerNotice(
        `${updates.size.toLocaleString('pt-BR')} traduções aplicadas pelo Google Tradutor Web.`
      );
    },
    [translatorName]
  );

  const handleApplyCatalogEntries = useCallback(
    (entries: CatalogPackEntry[], gameTitle: string) => {
      if (entries.length === 0 || strings.length === 0) return 0;
      const byId = new Map<string, string>();
      const byOrig = new Map<string, string>();
      for (const e of entries) {
        if (!e.translation) continue;
        if (e.id) byId.set(e.id, e.translation);
        if (e.original) byOrig.set(e.original, e.translation);
      }
      let applied = 0;
      const updated = strings.map((s) => {
        const found = byId.get(s.id) ?? byOrig.get(s.original);
        if (found !== undefined) {
          applied++;
          return { ...s, translation: found };
        }
        return s;
      });
      if (applied > 0) {
        setStrings(updated);
        const updatedIds = new Set(
          updated.filter((s, idx) => s.translation !== strings[idx]?.translation).map((s) => s.id)
        );
        if (updatedIds.size > 0) {
          setCollabMap((prev) => {
            const next = { ...prev };
            updatedIds.forEach((id) => {
              const cur = ensureCollabMeta(next[id], true);
              next[id] = {
                ...cur,
                status: cur.status === 'pending' ? 'translated' : cur.status,
                author: cur.author || 'Catálogo',
                updatedAt: Date.now(),
              };
            });
            return next;
          });
        }
        setBannerError(null);
        setBannerNotice(`${applied.toLocaleString('pt-BR')} traduções de "${gameTitle}" aplicadas ao arquivo aberto.`);
        setActiveTab('strings');
      } else {
        setBannerError(`Nenhuma frase de "${gameTitle}" coincidiu com o arquivo aberto.`);
      }
      return applied;
    },
    [strings]
  );

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    handleFilePicked(file);
  };

  const handleSelectWorkspaceMode = useCallback((mode: WorkspaceMode) => {
    setWorkspaceMode(mode);
    try {
      localStorage.setItem('bintext:mode', mode);
    } catch {
      // ignore
    }
    if (mode === 'ai') {
      setTranslateEngine('gemini');
      try {
        localStorage.setItem('bintext:engine', 'gemini');
      } catch {
        // ignore
      }
    } else if (mode === 'google') {
      setTranslateEngine((prev) => {
        const next = prev === 'google-hybrid' ? 'google-hybrid' : 'google';
        try {
          localStorage.setItem('bintext:engine', next);
        } catch {
          // ignore
        }
        return next;
      });
    }
  }, []);

  const handleCopyOriginal = useCallback(async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedRowId(id);
      setTimeout(() => {
        setCopiedRowId((cur) => (cur === id ? null : cur));
      }, 1400);
    } catch {
      setBannerError('Não foi possível copiar automaticamente. Selecione o texto original e use Ctrl+C.');
    }
  }, []);

  const handleJumpNextPending = useCallback(
    (afterId?: string) => {
      if (filteredStrings.length === 0) return;
      const startIdx = afterId
        ? Math.max(0, filteredStrings.findIndex((s) => s.id === afterId) + 1)
        : 0;

      let targetIdx = -1;
      for (let i = startIdx; i < filteredStrings.length; i++) {
        if (!filteredStrings[i].translation.trim()) {
          targetIdx = i;
          break;
        }
      }
      if (targetIdx === -1) {
        for (let i = 0; i < startIdx; i++) {
          if (!filteredStrings[i].translation.trim()) {
            targetIdx = i;
            break;
          }
        }
      }
      if (targetIdx === -1) {
        setBannerNotice('Todas as frases visíveis já estão preenchidas!');
        return;
      }

      const targetPage = Math.floor(targetIdx / PAGE_SIZE);
      const targetId = filteredStrings[targetIdx].id;
      if (targetPage !== safePage) {
        setPage(targetPage);
      }
      setPendingFocusId(targetId);
    },
    [filteredStrings, safePage]
  );

  useEffect(() => {
    if (!pendingFocusId) return;
    const raf = requestAnimationFrame(() => {
      const el = rowTextareaRefs.current.get(pendingFocusId);
      if (el) {
        el.focus();
        el.scrollIntoView({ block: 'center', behavior: 'smooth' });
        setPendingFocusId(null);
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [pendingFocusId, safePage]);

  const hasFile = Boolean(rawData && analysis);
  const autoBusy = Boolean(autoProgress?.active);

  const hexDisplayData = useMemo(() => {
    if (!rawData) return null;
    if (!isBinary || !showPatchedHex || activeTab !== 'hex') return rawData;
    if (summary.translated === 0) return rawData;
    return buildPatchedBinary(rawData, strings, {
      truncateOverflow: true,
      stripAccents,
    }).data;
  }, [rawData, isBinary, showPatchedHex, activeTab, summary.translated, strings, stripAccents]);

  return (
    <div
      className="min-h-screen flex flex-col bg-[#0F1115] text-[#E8ECF1]"
      onDragOver={(e) => {
        e.preventDefault();
        if (!isDragging) setIsDragging(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node)) return;
        setIsDragging(false);
      }}
      onDrop={handleDrop}
    >
      <input
        ref={fileInputRef}
        type="file"
        className="hidden"
        onChange={(e) => {
          handleFilePicked(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
      <input
        ref={importInputRef}
        type="file"
        accept=".json,.csv,.txt"
        className="hidden"
        onChange={(e) => {
          handleImportTranslations(e.target.files?.[0]);
          e.target.value = '';
        }}
      />

      {/* Top Bar Contract: 3 zones separated by gap-8 */}
      <header className="sticky top-0 z-30 flex items-center justify-between gap-8 px-6 h-14 border-b border-[#242934] bg-[#0F1115]/95 backdrop-blur-xs">
        <button
          type="button"
          onClick={() => {
            if (!hasFile) return;
            setActiveTab('strings');
          }}
          className="text-base font-bold tracking-tight text-[#F8FAFC] whitespace-nowrap shrink-0 cursor-pointer"
        >
          BinText
        </button>

        <nav className="flex items-center gap-6 text-sm">
          {hasFile ? (
            <>
              <button
                type="button"
                onClick={() => setActiveTab('strings')}
                className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  activeTab === 'strings'
                    ? 'border-[#3B82F6] text-[#F8FAFC] font-medium'
                    : 'border-transparent text-[#94A0B2] hover:text-[#E8ECF1]'
                }`}
              >
                {t.tabStrings}
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('hex')}
                className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  activeTab === 'hex'
                    ? 'border-[#3B82F6] text-[#F8FAFC] font-medium'
                    : 'border-transparent text-[#94A0B2] hover:text-[#E8ECF1]'
                }`}
              >
                {t.tabHex}
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('diagnostics')}
                className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  activeTab === 'diagnostics'
                    ? 'border-[#3B82F6] text-[#F8FAFC] font-medium'
                    : 'border-transparent text-[#94A0B2] hover:text-[#E8ECF1]'
                }`}
              >
                {t.tabDiagnostics}
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('catalog')}
                className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  activeTab === 'catalog'
                    ? 'border-[#3B82F6] text-[#F8FAFC] font-medium'
                    : 'border-transparent text-[#94A0B2] hover:text-[#E8ECF1]'
                }`}
              >
                {t.tabCatalog}
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('community')}
                className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  activeTab === 'community'
                    ? 'border-[#3B82F6] text-[#F8FAFC] font-medium'
                    : 'border-transparent text-[#94A0B2] hover:text-[#E8ECF1]'
                }`}
              >
                {t.tabCommunity}
              </button>
            </>
          ) : (
            <div className="flex items-center gap-6">
              <button
                type="button"
                onClick={() => setActiveTab('strings')}
                className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  activeTab !== 'community' && activeTab !== 'catalog'
                    ? 'border-[#3B82F6] text-[#F8FAFC] font-medium'
                    : 'border-transparent text-[#94A0B2] hover:text-[#E8ECF1]'
                }`}
              >
                {uiLang === 'en' ? 'Home' : uiLang === 'es' ? 'Inicio' : 'Início'}
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('catalog')}
                className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  activeTab === 'catalog'
                    ? 'border-[#3B82F6] text-[#F8FAFC] font-medium'
                    : 'border-transparent text-[#94A0B2] hover:text-[#E8ECF1]'
                }`}
              >
                {t.tabCatalog}
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('community')}
                className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  activeTab === 'community'
                    ? 'border-[#3B82F6] text-[#F8FAFC] font-medium'
                    : 'border-transparent text-[#94A0B2] hover:text-[#E8ECF1]'
                }`}
              >
                {t.tabCommunity}
              </button>
            </div>
          )}
        </nav>

        <div className="flex items-center gap-2.5 shrink-0">
          <div className="relative">
            <button
              type="button"
              data-sound-toggle="true"
              onClick={() => setShowSoundMenu((v) => !v)}
              title={
                uiLang === 'en'
                  ? 'Audio & alert settings'
                  : uiLang === 'es'
                    ? 'Opciones de audio y avisos'
                    : 'Configurações de áudio e avisos'
              }
              aria-label={
                uiLang === 'en'
                  ? 'Audio settings'
                  : uiLang === 'es'
                    ? 'Opciones de audio'
                    : 'Configurações de áudio'
              }
              aria-expanded={showSoundMenu}
              className={`p-1.5 rounded-md border transition-colors cursor-pointer ${
                soundPrefs.enabled && soundPrefs.volume > 0
                  ? 'bg-[#151820] border-[#2A303D] text-[#60A5FA] hover:text-[#93C5FD]'
                  : 'bg-[#151820] border-[#242934] text-[#6B768A] hover:text-[#CBD5E1]'
              }`}
            >
              {soundPrefs.enabled && soundPrefs.volume > 0 ? (
                <Volume2 className="w-3.5 h-3.5" />
              ) : (
                <VolumeX className="w-3.5 h-3.5" />
              )}
            </button>

            {showSoundMenu && (
              <SoundSettingsPopover
                prefs={soundPrefs}
                uiLang={uiLang}
                onChange={handleUpdateSoundPrefs}
                onClose={() => setShowSoundMenu(false)}
              />
            )}
          </div>

          <select
            aria-label={t.uiLangAria}
            value={uiLang}
            onChange={(e) => {
              const next = e.target.value as UiLang;
              setUiLang(next);
              try {
                localStorage.setItem('bintext:ui-lang', next);
              } catch {
                // ignore
              }
            }}
            className="px-2 py-1.5 text-xs font-mono bg-[#151820] border border-[#2A303D] rounded-md text-[#CBD5E1] focus:border-[#3B82F6] outline-none cursor-pointer"
          >
            {(['pt', 'en', 'es'] as UiLang[]).map((code) => (
              <option key={code} value={code}>
                {UI_LANG_LABELS[code]}
              </option>
            ))}
          </select>

          {hasFile ? (
            <button
              type="button"
              onClick={() => setShowExportModal(true)}
              className="px-4 py-2 text-xs font-medium rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {t.exportBtn}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="px-4 py-2 text-xs font-medium rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {uiLang === 'en' ? 'Open file' : uiLang === 'es' ? 'Abrir archivo' : 'Abrir arquivo'}
            </button>
          )}
        </div>
      </header>

      {/* Drag Overlay */}
      {isDragging && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-[#0F1115]/85 backdrop-blur-xs pointer-events-none">
          <div className="px-10 py-8 rounded-lg border-2 border-dashed border-[#3B82F6] bg-[#151820] text-center">
            <FileUp className="w-8 h-8 text-[#60A5FA] mx-auto mb-3" />
            <p className="text-base font-semibold text-[#F8FAFC]">
              Solte o arquivo do jogo para analisar
            </p>
            <p className="text-xs text-[#94A0B2] mt-1">
              BIN, JSON, XML, CSV, PO, INI, Ren’Py, SRT, TXT e mais
            </p>
          </div>
        </div>
      )}

      {/* Main Content */}
      {activeTab === 'catalog' && !hasFile ? (
        <main className="flex-1 flex flex-col min-h-0">
          {(bannerError || bannerNotice) && (
            <div className="px-6 pt-3 space-y-2">
              {bannerError && (
                <div className="flex items-center justify-between gap-3 px-4 py-2.5 rounded-md bg-[#DC2626]/10 border border-[#DC2626]/30 text-xs text-[#FCA5A5]">
                  <span>{bannerError}</span>
                  <button type="button" onClick={() => setBannerError(null)} className="hover:text-white cursor-pointer" aria-label="Fechar erro">
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
              {bannerNotice && (
                <div className="flex items-center justify-between gap-3 px-4 py-2.5 rounded-md bg-[#16A34A]/10 border border-[#16A34A]/30 text-xs text-[#86EFAC]">
                  <span>{bannerNotice}</span>
                  <button type="button" onClick={() => setBannerNotice(null)} className="hover:text-white cursor-pointer" aria-label="Fechar aviso">
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </div>
          )}
          <CatalogHub
            hasFile={false}
            fileName=""
            fileFormat={fileFormat}
            strings={[]}
            translatedCount={0}
            defaultAuthor={translatorName}
            defaultMethod={
              (workspaceMode === 'manual'
                ? 'manual'
                : translateEngine === 'google-hybrid'
                  ? 'hybrid'
                  : translateEngine === 'google'
                    ? 'google'
                    : 'ai') as CatalogMethod
            }
            onApplyEntries={handleApplyCatalogEntries}
            onNotify={(msg) => {
              setBannerError(null);
              setBannerNotice(msg);
            }}
            onError={(msg) => {
              setBannerNotice(null);
              setBannerError(msg);
            }}
          />
        </main>
      ) : activeTab === 'community' && !hasFile ? (
        <main className="flex-1 flex flex-col min-h-0">
          {(bannerError || bannerNotice) && (
            <div className="px-6 pt-3 space-y-2">
              {bannerError && (
                <div className="flex items-center justify-between gap-3 px-4 py-2.5 rounded-md bg-[#DC2626]/10 border border-[#DC2626]/30 text-xs text-[#FCA5A5]">
                  <span>{bannerError}</span>
                  <button type="button" onClick={() => setBannerError(null)} className="hover:text-white cursor-pointer" aria-label="Fechar erro">
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
              {bannerNotice && (
                <div className="flex items-center justify-between gap-3 px-4 py-2.5 rounded-md bg-[#16A34A]/10 border border-[#16A34A]/30 text-xs text-[#86EFAC]">
                  <span>{bannerNotice}</span>
                  <button type="button" onClick={() => setBannerNotice(null)} className="hover:text-white cursor-pointer" aria-label="Fechar aviso">
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </div>
          )}
          <CommunityHub
            hasFile={false}
            fileName=""
            fileFormat={fileFormat}
            encodingMode={encodingMode}
            minLength={minLength}
            filterNoise={filterNoise}
            onlyNullTerminated={onlyNullTerminated}
            stripAccents={stripAccents}
            strictLimit={strictLimit}
            keepOriginalIfOver={keepOriginalIfOver}
            gameContext={gameContext}
            strings={[]}
            collabMap={{}}
            translatorName={translatorName}
            onChangeTranslatorName={handleChangeTranslatorName}
            profiles={profiles}
            onSaveProfiles={handleUpdateProfiles}
            onApplyProfile={handleApplyProfile}
            glossary={glossary}
            onSaveGlossary={handleUpdateGlossary}
            memory={memory}
            onSaveMemory={handleUpdateMemory}
            onApplyMemoryToFile={handleApplyMemoryToFile}
            onSaveCurrentToMemory={handleSaveCurrentToMemory}
            onExportPack={handleExportCommunityPack}
            onImportPack={handleImportCommunityPack}
            onNotify={(msg) => {
              setBannerError(null);
              setBannerNotice(msg);
            }}
            onError={(msg) => {
              setBannerNotice(null);
              setBannerError(msg);
            }}
          />
        </main>
      ) : !hasFile ? (
        <main className="flex-1 flex flex-col justify-center px-6 py-12 md:py-16">
          <div className="w-full max-w-3xl mx-auto">
            <div className="text-center mb-10">
              <h1
                className="text-3xl md:text-4xl font-semibold tracking-tight text-[#F8FAFC]"
                style={{ textWrap: 'balance' }}
              >
                {t.heroTitle}
              </h1>
              <p className="mt-3 text-sm md:text-base text-[#94A0B2] max-w-xl mx-auto leading-relaxed">
                {t.heroDesc}
              </p>
            </div>

            {bannerError && (
              <div className="mb-6 flex items-center justify-between gap-3 p-3.5 rounded-md bg-[#DC2626]/10 border border-[#DC2626]/35 text-sm text-[#FCA5A5]">
                <div className="flex items-center gap-2.5">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>{bannerError}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setBannerError(null)}
                  className="text-[#FCA5A5] hover:text-white cursor-pointer"
                  aria-label="Fechar aviso"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="w-full flex flex-col items-center justify-center px-6 py-14 rounded-lg border border-dashed border-[#363E4F] hover:border-[#3B82F6] bg-[#151820] hover:bg-[#181C26] transition-colors cursor-pointer group"
            >
              <Upload className="w-7 h-7 text-[#60A5FA] mb-4 transition-transform group-hover:-translate-y-0.5" />
              <span className="text-base font-medium text-[#F1F5F9]">
                {t.dropzoneCta}
              </span>
              <span className="mt-2 text-xs text-[#94A0B2] max-w-2xl leading-relaxed">
                Binários: .bin · .bim · .dat · .locres · .msbt · .bmg · .fmg · CosmosTextDB<br />
                Texto & Scripts: .json · .arb · .xcstrings · .xml · .xliff · .resx · .tmx · .ts (Qt) · .csv · .tsv · .po · .yaml · .toml · .ini · .lang · .strings · .lua · .rpy · .ks · .dlg · .srt · .ass · .vtt · .tbl · .txt
              </span>
            </button>

            <div className="mt-5 flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-xs text-[#94A0B2]">
              <button
                type="button"
                onClick={() => {
                  const s = createSampleGameBin();
                  loadGameBuffer(s.fileName, s.data);
                }}
                className="text-[#60A5FA] hover:text-[#93C5FD] underline underline-offset-4 transition-colors cursor-pointer"
              >
                {t.sampleBin}
              </button>
              <span aria-hidden="true">·</span>
              <button
                type="button"
                onClick={() => {
                  const s = createSampleUniversalJson();
                  loadGameBuffer(s.fileName, s.data);
                }}
                className="text-[#60A5FA] hover:text-[#93C5FD] underline underline-offset-4 transition-colors cursor-pointer"
              >
                {t.sampleJson}
              </button>
              <span aria-hidden="true">·</span>
              <span>{t.extractRarHint}</span>
            </div>

            <div className="mt-14 pt-8 border-t border-[#242934] grid grid-cols-1 sm:grid-cols-3 gap-6 text-left">
              <div>
                <p className="text-sm font-medium text-[#F1F5F9]">{t.feat1Title}</p>
                <p className="mt-1.5 text-xs text-[#94A0B2] leading-relaxed">
                  {t.feat1Desc}
                </p>
              </div>
              <div>
                <p className="text-sm font-medium text-[#F1F5F9]">{t.feat2Title}</p>
                <p className="mt-1.5 text-xs text-[#94A0B2] leading-relaxed">
                  {t.feat2Desc}
                </p>
              </div>
              <div>
                <p className="text-sm font-medium text-[#F1F5F9]">{t.feat3Title}</p>
                <p className="mt-1.5 text-xs text-[#94A0B2] leading-relaxed">
                  {t.feat3Desc}
                </p>
              </div>
            </div>
          </div>
        </main>
      ) : (
        <main className="flex-1 flex flex-col min-h-0">
          {/* File Metadata Bar */}
          <div className="flex flex-wrap items-center justify-between gap-4 px-6 py-2.5 border-b border-[#242934] bg-[#13161D] text-xs text-[#94A0B2]">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 min-w-0">
              <span className="font-mono font-medium text-[#E8ECF1] truncate max-w-[240px]">
                {analysis!.fileName}
              </span>
              <span aria-hidden="true">·</span>
              <span>{FORMAT_LABELS[fileFormat]}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">{formatBytes(analysis!.fileSize)}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">
                {summary.translated.toLocaleString()} / {summary.total.toLocaleString()} {t.translatedLabel}
              </span>
              {summary.overflow > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums text-[#FBBF24]">
                    {summary.overflow} {t.overflowLabel}
                  </span>
                </>
              )}
            </div>

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="text-[#CBD5E1] hover:text-white underline underline-offset-4 whitespace-nowrap shrink-0 cursor-pointer"
            >
              {t.changeFile}
            </button>
          </div>

          {/* Live Auto-Translate Progress Strip */}
          {autoProgress && (
            <div className="px-6 py-3 border-b border-[#242934] bg-[#161B26] flex flex-wrap items-center justify-between gap-4">
              <div className="flex-1 min-w-[220px]">
                <div className="flex items-center justify-between text-xs mb-1.5">
                  <span className="text-[#DBEAFE] font-medium inline-flex items-center gap-2">
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[#60A5FA]" />
                    {autoProgress.phase === 'translating'
                      ? `Traduzindo arquivo... (${autoProgress.done} / ${autoProgress.total})`
                      : `Corrigindo limite... (${autoProgress.done} / ${autoProgress.total}${
                          autoProgress.shortenedFixed > 0 ? ` · ${autoProgress.shortenedFixed} já couberam` : ''
                        })`}
                  </span>
                  <span className="font-mono tabular-nums text-[#94A0B2]">
                    {(() => {
                      const pct =
                        autoProgress.total > 0
                          ? Math.round((autoProgress.done / autoProgress.total) * 100)
                          : 0;
                      const elapsedSec = Math.max(1, (Date.now() - autoProgress.startedAt) / 1000);
                      if (autoProgress.done < 10 || elapsedSec < 2) return `${pct}%`;
                      const ratePerSec = autoProgress.done / elapsedSec;
                      const ratePerMin = Math.round(ratePerSec * 60);
                      const remainingSec = Math.max(
                        0,
                        Math.round((autoProgress.total - autoProgress.done) / ratePerSec)
                      );
                      const eta =
                        remainingSec >= 60
                          ? `${Math.floor(remainingSec / 60)}m${String(remainingSec % 60).padStart(2, '0')}s`
                          : `${remainingSec}s`;
                      return `${ratePerMin}/min · falta ~${eta} · ${pct}%`;
                    })()}
                  </span>
                </div>
                <div className="h-1.5 w-full bg-[#0F1115] rounded-full overflow-hidden">
                  <div
                    className="h-full bg-[#2563EB] transition-all duration-300"
                    style={{
                      width: `${
                        autoProgress.total > 0
                          ? Math.min(100, (autoProgress.done / autoProgress.total) * 100)
                          : 0
                      }%`,
                    }}
                  />
                </div>
              </div>

              <button
                type="button"
                disabled={Boolean(autoProgress.stopping)}
                onClick={stopAutoProcess}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-[#2A303D] hover:bg-[#373F50] disabled:opacity-60 text-[#F8FAFC] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Square className="w-3 h-3 fill-current" />
                {autoProgress.stopping ? 'Parando...' : 'Parar'}
              </button>
            </div>
          )}

          {/* Alerts / Compression Banner */}
          {(bannerError || bannerNotice || analysis!.signature.warning || compressionMode) && (
            <div className="px-6 pt-3 space-y-2">
              {compressionMode && !wasDecompressed && (
                <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 rounded-md bg-[#2563EB]/10 border border-[#3B82F6]/35 text-xs text-[#DBEAFE]">
                  <span>
                    Detectada compressão {compressionMode === 'gzip' ? 'GZIP' : 'Zlib'}. Descomprima para revelar os textos internos do arquivo.
                  </span>
                  <button
                    type="button"
                    disabled={isDecompressing}
                    onClick={handleDecompress}
                    className="px-3 py-1 rounded bg-[#2563EB] hover:bg-[#1D4ED8] text-white font-medium whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                  >
                    {isDecompressing ? 'Descomprimindo...' : 'Descomprimir agora'}
                  </button>
                </div>
              )}

              {analysis!.signature.warning && !compressionMode && activeTab === 'strings' && (
                <div className="flex items-center justify-between gap-3 px-4 py-2.5 rounded-md bg-[#D97706]/10 border border-[#D97706]/30 text-xs text-[#FDE68A]">
                  <div className="flex items-center gap-2 min-w-0">
                    <AlertTriangle className="w-4 h-4 shrink-0 text-[#FBBF24]" />
                    <span className="truncate">{analysis!.signature.warning}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveTab('diagnostics')}
                    className="underline underline-offset-2 whitespace-nowrap shrink-0 text-[#FEF3C7] cursor-pointer"
                  >
                    Ver diagnóstico
                  </button>
                </div>
              )}

              {bannerError && (
                <div className="flex items-center justify-between gap-3 px-4 py-2.5 rounded-md bg-[#DC2626]/10 border border-[#DC2626]/30 text-xs text-[#FCA5A5]">
                  <span>{bannerError}</span>
                  <button
                    type="button"
                    onClick={() => setBannerError(null)}
                    className="hover:text-white cursor-pointer"
                    aria-label="Fechar erro"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {bannerNotice && (
                <div className="flex items-center justify-between gap-3 px-4 py-2.5 rounded-md bg-[#16A34A]/10 border border-[#16A34A]/30 text-xs text-[#86EFAC]">
                  <span>{bannerNotice}</span>
                  <button
                    type="button"
                    onClick={() => setBannerNotice(null)}
                    className="hover:text-white cursor-pointer"
                    aria-label="Fechar aviso"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Active Workspace Tab */}
          <div className="flex-1 min-h-0 flex flex-col">
            {activeTab === 'hex' ? (
              <HexViewer
                data={hexDisplayData!}
                highlightString={selectedForHex}
                jumpOffset={hexJumpOffset}
                canTogglePatched={isBinary && summary.translated > 0}
                showPatched={showPatchedHex}
                onTogglePatched={setShowPatchedHex}
              />
            ) : activeTab === 'diagnostics' ? (
              <DiagnosticsView
                analysis={analysis!}
                rawData={rawData!}
                extractedCount={summary.total}
                translatedCount={summary.translated}
                encoding={encodingMode === 'auto-multi' ? 'utf8' : encodingMode}
                onSelectEncoding={(enc) => {
                  setEncodingMode(enc);
                  setActiveTab('strings');
                }}
              />
            ) : activeTab === 'catalog' ? (
              <CatalogHub
                hasFile={true}
                fileName={analysis!.fileName}
                fileFormat={fileFormat}
                strings={strings}
                translatedCount={summary.translated}
                defaultAuthor={translatorName}
                defaultMethod={
                  (workspaceMode === 'manual'
                    ? 'manual'
                    : translateEngine === 'google-hybrid'
                      ? 'hybrid'
                      : translateEngine === 'google'
                        ? 'google'
                        : 'ai') as CatalogMethod
                }
                onApplyEntries={handleApplyCatalogEntries}
                onNotify={(msg) => {
                  setBannerError(null);
                  setBannerNotice(msg);
                }}
                onError={(msg) => {
                  setBannerNotice(null);
                  setBannerError(msg);
                }}
              />
            ) : activeTab === 'community' ? (
              <CommunityHub
                hasFile={true}
                fileName={analysis!.fileName}
                fileFormat={fileFormat}
                encodingMode={encodingMode}
                minLength={minLength}
                filterNoise={filterNoise}
                onlyNullTerminated={onlyNullTerminated}
                stripAccents={stripAccents}
                strictLimit={strictLimit}
                keepOriginalIfOver={keepOriginalIfOver}
                gameContext={gameContext}
                strings={strings}
                collabMap={collabMap}
                translatorName={translatorName}
                onChangeTranslatorName={handleChangeTranslatorName}
                profiles={profiles}
                onSaveProfiles={handleUpdateProfiles}
                onApplyProfile={handleApplyProfile}
                glossary={glossary}
                onSaveGlossary={handleUpdateGlossary}
                memory={memory}
                onSaveMemory={handleUpdateMemory}
                onApplyMemoryToFile={handleApplyMemoryToFile}
                onSaveCurrentToMemory={handleSaveCurrentToMemory}
                onExportPack={handleExportCommunityPack}
                onImportPack={handleImportCommunityPack}
                onNotify={(msg) => {
                  setBannerError(null);
                  setBannerNotice(msg);
                }}
                onError={(msg) => {
                  setBannerNotice(null);
                  setBannerError(msg);
                }}
              />
            ) : (
              <div className="flex-1 flex flex-col min-h-0">
                {/* Toolbar */}
                <div className="px-6 py-3 border-b border-[#242934] flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-[#6B768A] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        value={searchQuery}
                        onChange={(e) => {
                          setSearchQuery(e.target.value);
                          setPage(0);
                        }}
                        placeholder={isBinary ? t.searchBin : t.searchText}
                        className="w-52 pl-8 pr-3 py-1.5 text-xs bg-[#151820] border border-[#2A303D] rounded-md text-[#E8ECF1] placeholder:text-[#6B768A] focus:border-[#3B82F6] outline-none"
                      />
                    </div>

                    <div className="flex items-center p-0.5 bg-[#151820] border border-[#2A303D] rounded-md">
                      {(
                        [
                          { id: 'all', label: t.filterAll },
                          { id: 'pending', label: t.filterPending },
                          { id: 'translated', label: t.filterTranslated },
                          { id: 'reviewed', label: `${t.filterReviewed} (${summary.reviewed})` },
                          { id: 'approved', label: `${t.filterApproved} (${summary.approved})` },
                          { id: 'overflow', label: `${t.filterOverflow} (${summary.overflow})` },
                        ] as { id: StatusFilter; label: string }[]
                      ).map((tab) => (
                        <button
                          type="button"
                          key={tab.id}
                          onClick={() => {
                            setStatusFilter(tab.id);
                            setPage(0);
                          }}
                          className={`px-2.5 py-1 text-xs rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                            statusFilter === tab.id
                              ? 'bg-[#252B38] text-[#F8FAFC] font-medium'
                              : 'text-[#94A0B2] hover:text-[#E8ECF1]'
                          }`}
                        >
                          {tab.label}
                        </button>
                      ))}
                    </div>

                    {isBinary && (
                      <>
                        <select
                          aria-label="Codificação"
                          value={encodingMode}
                          onChange={(e) => setEncodingMode(e.target.value as BinaryScanMode)}
                          className="px-2.5 py-1.5 text-xs bg-[#151820] border border-[#2A303D] rounded-md text-[#E8ECF1] focus:border-[#3B82F6] outline-none cursor-pointer"
                        >
                          <option value="auto-multi">Auto (UTF-8 + UTF-16 LE)</option>
                          {(Object.keys(ENCODING_LABELS) as SupportedEncoding[]).map((enc) => (
                            <option key={enc} value={enc}>
                              {ENCODING_LABELS[enc]}
                            </option>
                          ))}
                        </select>

                        <select
                          aria-label="Tamanho mínimo"
                          value={minLength}
                          onChange={(e) => setMinLength(Number(e.target.value))}
                          className="px-2.5 py-1.5 text-xs bg-[#151820] border border-[#2A303D] rounded-md text-[#E8ECF1] focus:border-[#3B82F6] outline-none cursor-pointer"
                        >
                          <option value={2}>Mín. 2</option>
                          <option value={4}>Mín. 4</option>
                          <option value={6}>Mín. 6</option>
                          <option value={10}>Mín. 10</option>
                        </select>

                        <label className="flex items-center gap-1.5 text-xs text-[#94A0B2] cursor-pointer whitespace-nowrap px-1">
                          <input
                            type="checkbox"
                            checked={filterNoise}
                            onChange={(e) => setFilterNoise(e.target.checked)}
                            className="accent-[#2563EB] cursor-pointer"
                          />
                          Filtrar ruído
                        </label>

                        <label className="flex items-center gap-1.5 text-xs text-[#94A0B2] cursor-pointer whitespace-nowrap px-1">
                          <input
                            type="checkbox"
                            checked={onlyNullTerminated}
                            onChange={(e) => setOnlyNullTerminated(e.target.checked)}
                            className="accent-[#2563EB] cursor-pointer"
                          />
                          Só \0
                        </label>
                      </>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label={t.targetLangLabel}
                      title={t.targetLangLabel}
                      value={targetLangCode}
                      onChange={(e) => {
                        const next = e.target.value;
                        setTargetLangCode(next);
                        try {
                          localStorage.setItem('bintext:target-lang', next);
                        } catch {
                          // ignore
                        }
                      }}
                      className="px-2.5 py-1.5 text-xs bg-[#151820] border border-[#2A303D] rounded-md text-[#E8ECF1] focus:border-[#3B82F6] outline-none cursor-pointer"
                    >
                      {TARGET_LANGUAGES.map((lang) => (
                        <option key={lang.code} value={lang.code}>
                          → {lang.label}
                        </option>
                      ))}
                    </select>

                    <div
                      role="group"
                      aria-label={t.modeAi}
                      className="flex items-center p-0.5 bg-[#151820] border border-[#2A303D] rounded-md"
                    >
                      {(
                        [
                          { id: 'ai', label: t.modeAi },
                          { id: 'google', label: t.modeGoogle },
                          { id: 'manual', label: t.modeManual },
                        ] as { id: WorkspaceMode; label: string }[]
                      ).map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => handleSelectWorkspaceMode(m.id)}
                          className={`px-2.5 py-1 text-xs rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                            workspaceMode === m.id
                              ? 'bg-[#2563EB] text-white font-medium'
                              : 'text-[#94A0B2] hover:text-[#E8ECF1]'
                          }`}
                        >
                          {m.label}
                        </button>
                      ))}
                    </div>

                    {workspaceMode === 'ai' && (
                      <select
                        aria-label="Velocidade da tradução"
                        value={speedMode}
                        onChange={(e) => {
                          const mode = e.target.value as SpeedMode;
                          setSpeedMode(mode);
                          try {
                            localStorage.setItem('bintext:speed', mode);
                          } catch {
                            // ignore
                          }
                        }}
                        className="px-2.5 py-1.5 text-xs bg-[#151820] border border-[#2A303D] rounded-md text-[#E8ECF1] focus:border-[#3B82F6] outline-none cursor-pointer"
                      >
                        {(Object.keys(SPEED_CONFIGS) as SpeedMode[]).map((mode) => (
                          <option key={mode} value={mode}>
                            {SPEED_CONFIGS[mode].label}
                          </option>
                        ))}
                      </select>
                    )}

                    {workspaceMode === 'google' && (
                      <label
                        title="O Google traduz tudo e a IA só entra para encurtar frases que passarem do limite de bytes"
                        className="flex items-center gap-1.5 text-xs text-[#CBD5E1] cursor-pointer whitespace-nowrap px-1"
                      >
                        <input
                          type="checkbox"
                          checked={translateEngine === 'google-hybrid'}
                          onChange={(e) => {
                            const next: TranslateEngine = e.target.checked ? 'google-hybrid' : 'google';
                            setTranslateEngine(next);
                            try {
                              localStorage.setItem('bintext:engine', next);
                            } catch {
                              // ignore
                            }
                          }}
                          className="accent-[#2563EB] cursor-pointer"
                        />
                        + IA no limite
                      </label>
                    )}

                    {(workspaceMode === 'google' || workspaceMode === 'manual') && (
                      <button
                        type="button"
                        onClick={() => setShowGoogleModal(true)}
                        title="Traduzir usando o site oficial do Google Tradutor (sem cota de API)"
                        className="px-2.5 py-1.5 text-xs font-medium rounded-md bg-[#151820] hover:bg-[#1E232E] border border-[#2A303D] text-[#CBD5E1] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        Google Web
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => setShowContextRow((v) => !v)}
                      className="px-2.5 py-1.5 text-xs font-medium rounded-md bg-[#151820] hover:bg-[#1E232E] border border-[#2A303D] text-[#CBD5E1] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      {t.optionsBtn}
                    </button>

                    <button
                      type="button"
                      onClick={() => importInputRef.current?.click()}
                      className="px-2.5 py-1.5 text-xs font-medium rounded-md bg-[#151820] hover:bg-[#1E232E] border border-[#2A303D] text-[#CBD5E1] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      {t.importBtn}
                    </button>

                    {(summary.translated > 0 || Object.keys(collabMap).length > 0) && (
                      <button
                        type="button"
                        disabled={autoBusy || isTranslatingBatch}
                        onClick={openClearModal}
                        title={t.clearBtn}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md bg-[#151820] hover:bg-[#DC2626]/15 border border-[#2A303D] hover:border-[#DC2626]/45 text-[#CBD5E1] hover:text-[#FCA5A5] disabled:opacity-45 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        {t.clearBtn}
                      </button>
                    )}

                    {duplicateFillableCount > 0 && (
                      <button
                        type="button"
                        disabled={autoBusy || isTranslatingBatch}
                        onClick={handlePropagateDuplicates}
                        title={t.replicateBtn}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md bg-[#16A34A]/15 hover:bg-[#16A34A]/25 border border-[#16A34A]/40 text-[#86EFAC] disabled:opacity-45 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Copy className="w-3.5 h-3.5" />
                        {t.replicateBtn} ({duplicateFillableCount.toLocaleString()})
                      </button>
                    )}

                    {summary.overflow > 0 && workspaceMode !== 'manual' && (
                      <button
                        type="button"
                        disabled={autoBusy || isTranslatingBatch}
                        onClick={handleShortenOverflowing}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-[#D97706]/20 hover:bg-[#D97706]/30 border border-[#D97706]/45 text-[#FEF3C7] disabled:opacity-45 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Minimize2 className="w-3.5 h-3.5" />
                        {t.fixLimitBtn} ({summary.overflow})
                      </button>
                    )}

                    {workspaceMode === 'manual' ? (
                      <button
                        type="button"
                        onClick={() => handleJumpNextPending()}
                        disabled={summary.pending === 0}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-45 disabled:cursor-not-allowed text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                        {t.nextPendingBtn} ({summary.pending})
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={handleTranslatePage}
                          disabled={autoBusy || isTranslatingBatch || pageItems.length === 0}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-[#1E232E] hover:bg-[#272D3B] border border-[#2A303D] text-[#E8ECF1] disabled:opacity-45 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          {isTranslatingBatch ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Languages className="w-3.5 h-3.5" />
                          )}
                          {t.translatePageBtn}
                        </button>

                        <button
                          type="button"
                          onClick={handleTranslateAll}
                          disabled={autoBusy || isTranslatingBatch || summary.pending === 0}
                          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-45 disabled:cursor-not-allowed text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          {autoBusy ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Languages className="w-3.5 h-3.5" />
                          )}
                          {t.translateAllBtn} ({summary.pending})
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {workspaceMode === 'manual' && (
                  <div className="px-6 py-2 border-b border-[#242934] bg-[#13161D] flex flex-wrap items-center justify-between gap-2 text-xs text-[#94A0B2]">
                    <span>
                      Modo manual ativo — digite cada tradução na tabela e pressione{' '}
                      <kbd className="px-1.5 py-0.5 rounded bg-[#1E232E] border border-[#2A303D] text-[#E2E8F0] font-mono text-[11px]">
                        Ctrl+Enter
                      </kbd>{' '}
                      para pular para a próxima frase pendente.
                    </span>
                    <button
                      type="button"
                      onClick={() => handleJumpNextPending()}
                      disabled={summary.pending === 0}
                      className="text-[#60A5FA] hover:text-[#93C5FD] underline underline-offset-2 disabled:opacity-40 cursor-pointer"
                    >
                      Ir para pendente
                    </button>
                  </div>
                )}

                {showContextRow && (
                  <div className="px-6 py-2.5 border-b border-[#242934] bg-[#13161D] flex flex-wrap items-center gap-x-5 gap-y-2">
                    <div className="flex items-center gap-2.5 flex-1 min-w-[240px]">
                      <label
                        htmlFor="game-context-input"
                        className="text-xs text-[#94A0B2] whitespace-nowrap"
                      >
                        Contexto do jogo
                      </label>
                      <input
                        id="game-context-input"
                        type="text"
                        value={gameContext}
                        onChange={(e) => setGameContext(e.target.value)}
                        placeholder="Ex: RPG medieval, FPS militar, visual novel"
                        className="flex-1 max-w-md px-3 py-1.5 text-xs bg-[#0F1115] border border-[#2A303D] rounded-md text-[#E8ECF1] placeholder:text-[#6B768A] focus:border-[#3B82F6] outline-none"
                      />
                    </div>

                    <label className="flex items-center gap-1.5 text-xs text-[#E2E8F0] cursor-pointer whitespace-nowrap">
                      <input
                        type="checkbox"
                        checked={strictLimit}
                        onChange={(e) => setStrictLimit(e.target.checked)}
                        className="accent-[#2563EB] cursor-pointer"
                      />
                      Já tentar caber no limite durante a tradução
                    </label>

                    <label className="flex items-center gap-1.5 text-xs text-[#E2E8F0] cursor-pointer whitespace-nowrap">
                      <input
                        type="checkbox"
                        checked={keepOriginalIfOver}
                        onChange={(e) => setKeepOriginalIfOver(e.target.checked)}
                        className="accent-[#2563EB] cursor-pointer"
                      />
                      Se passar do limite, manter o original
                    </label>

                    <label className="flex items-center gap-1.5 text-xs text-[#94A0B2] cursor-pointer whitespace-nowrap">
                      <input
                        type="checkbox"
                        checked={stripAccents}
                        onChange={(e) => setStripAccents(e.target.checked)}
                        className="accent-[#2563EB] cursor-pointer"
                      />
                      Sem acentos (ASCII)
                    </label>
                  </div>
                )}

                {extractTruncated && (
                  <div className="px-6 py-2 border-b border-[#242934] bg-[#151820] text-xs text-[#94A0B2]">
                    Mostrando as primeiras 12.000 strings encontradas. Aumente o tamanho mínimo ou ative &ldquo;Só \0&rdquo; para refinar.
                  </div>
                )}

                {/* Strings Table */}
                <div className="flex-1 overflow-auto bg-[#0F1115]">
                  {pageItems.length === 0 ? (
                    <div className="flex flex-col items-center justify-center h-72 px-6 text-center">
                      <p className="text-sm font-medium text-[#E8ECF1]">
                        Nenhuma string encontrada com esses filtros
                      </p>
                      <p className="mt-1.5 text-xs text-[#94A0B2] max-w-md leading-relaxed">
                        {strings.length === 0
                          ? 'Desative "Filtrar ruído", reduza o tamanho mínimo ou troque a codificação. Se for comprimido, confira a aba Diagnóstico.'
                          : 'Limpe a busca ou troque o filtro de status para ver todas as entradas.'}
                      </p>
                      <div className="mt-4 flex items-center gap-3">
                        {strings.length === 0 ? (
                          <button
                            type="button"
                            onClick={() => setActiveTab('diagnostics')}
                            className="px-3.5 py-2 text-xs font-medium rounded-md bg-[#1E232E] hover:bg-[#272D3B] border border-[#2A303D] text-[#E8ECF1] transition-colors cursor-pointer"
                          >
                            Abrir diagnóstico
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setSearchQuery('');
                              setStatusFilter('all');
                            }}
                            className="px-3.5 py-2 text-xs font-medium rounded-md bg-[#1E232E] hover:bg-[#272D3B] border border-[#2A303D] text-[#E8ECF1] transition-colors cursor-pointer"
                          >
                            Limpar filtros
                          </button>
                        )}
                      </div>
                    </div>
                  ) : (
                    <table className="w-full min-w-[820px] border-collapse text-left">
                      <thead className="sticky top-0 z-10 bg-[#13161D] border-b border-[#242934] text-xs font-medium text-[#94A0B2]">
                        <tr>
                          <th className="py-2.5 pl-6 pr-3 w-[150px]">
                            {isBinary ? t.colOffset : t.colKey}
                          </th>
                          <th className="py-2.5 px-3 w-[36%]">{t.colOriginal}</th>
                          <th className="py-2.5 px-3 w-[38%]">
                            {t.colTranslation} ({targetLang.code})
                          </th>
                          <th className="py-2.5 px-3 w-[124px] text-right">{t.colBytes}</th>
                          <th className="py-2.5 pl-3 pr-6 w-[122px] text-right">{t.colActions}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#1C202A]">
                        {pageItems.map((item) => {
                          const stat = byteStatsById.get(item.id);
                          const isBusy = translatingIds.has(item.id);
                          const hasTrans = item.translation.trim().length > 0;
                          const isOver = stat ? stat.diff > 0 : false;
                          const isExact = stat ? stat.diff === 0 : false;
                          const meta = collabMap[item.id];
                          const reviewStatus = meta?.status ?? (hasTrans ? 'translated' : 'pending');
                          const collabCount = (meta?.comments?.length ?? 0) + (meta?.suggestions?.length ?? 0);
                          const safetyCheck = hasTrans
                            ? analyzePhraseSafety(
                                item.original,
                                item.translation,
                                item.encoding,
                                item.byteLength,
                                stripAccents,
                                isStructuredBin
                              )
                            : null;

                          return (
                            <tr
                              key={item.id}
                              className="align-top hover:bg-[#141720] transition-colors"
                            >
                              <td className="py-3 pl-6 pr-3">
                                {isBinary ? (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => handleInspectInHex(item)}
                                      title="Ver no hexadecimal"
                                      className="font-mono text-xs tabular-nums text-[#60A5FA] hover:text-[#93C5FD] underline-offset-2 hover:underline cursor-pointer"
                                    >
                                      {formatHexOffset(item.offset, 6)}
                                    </button>
                                    <div className="mt-1 font-mono text-[11px] tabular-nums text-[#6B768A]">
                                      {ENCODING_LABELS[item.encoding].split(' ')[0]}
                                      {item.nullTerminated ? ' · \\0' : ''}
                                    </div>
                                  </>
                                ) : (
                                  <span
                                    title={item.keyLabel}
                                    className="block font-mono text-xs text-[#94A0B2] truncate max-w-[138px]"
                                  >
                                    {item.keyLabel}
                                  </span>
                                )}
                                <button
                                  type="button"
                                  onClick={() => handleCycleStatus(item)}
                                  title="Clique para avançar o status de revisão"
                                  className={`mt-1.5 text-[11px] underline-offset-2 hover:underline cursor-pointer ${
                                    reviewStatus === 'approved'
                                      ? 'text-[#4ADE80]'
                                      : reviewStatus === 'reviewed'
                                        ? 'text-[#FBBF24]'
                                        : reviewStatus === 'translated'
                                          ? 'text-[#60A5FA]'
                                          : 'text-[#6B768A]'
                                  }`}
                                >
                                  {REVIEW_STATUS_LABELS[reviewStatus]}
                                </button>
                              </td>

                              <td className="py-3 px-3">
                                <p className="text-[13px] leading-relaxed text-[#E2E8F0] whitespace-pre-wrap break-words font-sans">
                                  {item.original}
                                </p>
                                {item.placeholders.length > 0 && (
                                  <p className="mt-1.5 text-[11px] text-[#6B768A] font-mono">
                                    Tokens: {item.placeholders.join(' · ')}
                                  </p>
                                )}
                              </td>

                              <td className="py-2.5 px-3">
                                <textarea
                                  ref={(el) => {
                                    if (el) rowTextareaRefs.current.set(item.id, el);
                                    else rowTextareaRefs.current.delete(item.id);
                                  }}
                                  rows={Math.max(
                                    1,
                                    Math.min(5, Math.ceil((item.translation || item.original).length / 52))
                                  )}
                                  value={item.translation}
                                  onChange={(e) => updateTranslation(item.id, e.target.value)}
                                  onKeyDown={(e) => {
                                    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                                      e.preventDefault();
                                      handleJumpNextPending(item.id);
                                    }
                                  }}
                                  placeholder={t.translationPlaceholder}
                                  className={`w-full px-2.5 py-1.5 text-[13px] leading-relaxed rounded-md bg-[#0F1115] border transition-colors resize-y outline-none text-[#F1F5F9] placeholder:text-[#4F5869] ${
                                    isOver
                                      ? 'border-[#DC2626]/70 focus:border-[#EF4444]'
                                      : 'border-[#262C38] focus:border-[#3B82F6]'
                                  }`}
                                />
                                {stat && stat.missing.length > 0 && (
                                  <p className="mt-1 text-[11px] text-[#FBBF24]">
                                    Falta token: {stat.missing.join(', ')}
                                  </p>
                                )}
                                {stat && stat.unmappable && (
                                  <p className="mt-1 text-[11px] text-[#FBBF24]">
                                    Caracteres fora de {ENCODING_LABELS[item.encoding]}.
                                  </p>
                                )}
                                {safetyCheck &&
                                  stat &&
                                  stat.missing.length === 0 &&
                                  (safetyCheck.brokenTags.length > 0 ||
                                    safetyCheck.hasWidthWarning ||
                                    (safetyCheck.hasLineBreakMismatch && isStructuredBin)) && (
                                    <p className="mt-1 text-[11px] text-[#FBBF24]">
                                      {safetyCheck.warningMessage}
                                    </p>
                                  )}
                              </td>

                              <td className="py-3 px-3 text-right font-mono tabular-nums">
                                <div className="text-xs text-[#CBD5E1]">
                                  {stat ? `${stat.used} / ${item.byteLength}` : `— / ${item.byteLength}`}
                                </div>
                                {hasTrans && stat && (
                                  <div
                                    className={`mt-1 text-[11px] ${
                                      isOver
                                        ? 'text-[#F87171]'
                                        : isExact
                                          ? 'text-[#60A5FA]'
                                          : 'text-[#4ADE80]'
                                    }`}
                                  >
                                    {isOver
                                      ? `Passou +${stat.diff} B`
                                      : isExact
                                        ? 'No limite'
                                        : `Sobra ${Math.abs(stat.diff)} B`}
                                  </div>
                                )}
                              </td>

                              <td className="py-3 pl-3 pr-6 text-right">
                                <div className="inline-flex items-center justify-end gap-1">
                                  <button
                                    type="button"
                                    onClick={() => setAdaptModalEntry(item)}
                                    title="Adaptar frase com segurança (offline grátis + IA opcional)"
                                    className="p-1.5 rounded-md text-[#94A0B2] hover:text-[#60A5FA] hover:bg-[#1E232E] transition-colors cursor-pointer"
                                    aria-label="Adaptar frase"
                                  >
                                    <Wand2 className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setCollabModalEntry(item)}
                                    title="Revisão, sugestões, votos e notas"
                                    className={`inline-flex items-center gap-0.5 p-1.5 rounded-md hover:bg-[#1E232E] transition-colors cursor-pointer ${
                                      collabCount > 0
                                        ? 'text-[#60A5FA]'
                                        : 'text-[#94A0B2] hover:text-[#E8ECF1]'
                                    }`}
                                    aria-label="Notas e sugestões"
                                  >
                                    <MessageSquare className="w-3.5 h-3.5" />
                                    {collabCount > 0 && (
                                      <span className="text-[10px] font-mono tabular-nums">
                                        {collabCount}
                                      </span>
                                    )}
                                  </button>
                                  {workspaceMode === 'manual' ? (
                                    <button
                                      type="button"
                                      onClick={() => handleCopyOriginal(item.id, item.original)}
                                      title="Copiar texto original"
                                      className={`p-1.5 rounded-md hover:bg-[#1E232E] transition-colors cursor-pointer ${
                                        copiedRowId === item.id
                                          ? 'text-[#4ADE80]'
                                          : 'text-[#94A0B2] hover:text-[#60A5FA]'
                                      }`}
                                      aria-label="Copiar texto original"
                                    >
                                      {copiedRowId === item.id ? (
                                        <Check className="w-3.5 h-3.5" />
                                      ) : (
                                        <Copy className="w-3.5 h-3.5" />
                                      )}
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      disabled={isBusy || autoBusy}
                                      onClick={() => translateBatch([item])}
                                      title={
                                        workspaceMode === 'google'
                                          ? 'Traduzir esta linha com Google'
                                          : 'Traduzir esta linha com IA'
                                      }
                                      className="p-1.5 rounded-md text-[#94A0B2] hover:text-[#60A5FA] hover:bg-[#1E232E] disabled:opacity-40 transition-colors cursor-pointer"
                                      aria-label="Traduzir linha"
                                    >
                                      {isBusy ? (
                                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                      ) : (
                                        <Languages className="w-3.5 h-3.5" />
                                      )}
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    disabled={!hasTrans || autoBusy}
                                    onClick={() => updateTranslation(item.id, '')}
                                    title="Limpar tradução"
                                    className="p-1.5 rounded-md text-[#94A0B2] hover:text-[#F87171] hover:bg-[#1E232E] disabled:opacity-25 disabled:cursor-not-allowed transition-colors cursor-pointer"
                                    aria-label="Limpar tradução"
                                  >
                                    <RotateCcw className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  )}
                </div>

                {/* Pagination Bar */}
                <div className="flex items-center justify-between gap-4 px-6 py-2.5 border-t border-[#242934] bg-[#13161D] text-xs text-[#94A0B2]">
                  <span className="font-mono tabular-nums">
                    {filteredStrings.length === 0
                      ? '0 resultados'
                      : `${safePage * PAGE_SIZE + 1}–${Math.min(
                          (safePage + 1) * PAGE_SIZE,
                          filteredStrings.length
                        )} de ${filteredStrings.length.toLocaleString('pt-BR')}`}
                  </span>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setPage((p) => Math.max(0, p - 1))}
                      disabled={safePage === 0}
                      className="p-1.5 rounded-md border border-[#2A303D] bg-[#1A1E27] hover:bg-[#232936] disabled:opacity-35 disabled:cursor-not-allowed transition-colors cursor-pointer"
                      aria-label="Página anterior"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </button>
                    <span className="font-mono tabular-nums min-w-[78px] text-center text-[#CBD5E1]">
                      {safePage + 1} / {totalPages}
                    </span>
                    <button
                      type="button"
                      onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
                      disabled={safePage >= totalPages - 1}
                      className="p-1.5 rounded-md border border-[#2A303D] bg-[#1A1E27] hover:bg-[#232936] disabled:opacity-35 disabled:cursor-not-allowed transition-colors cursor-pointer"
                      aria-label="Próxima página"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </main>
      )}

      {showExportModal && hasFile && (
        <ExportModal
          fileName={analysis!.fileName}
          format={fileFormat}
          structuredResult={structuredResult}
          originalData={rawData!}
          strings={strings}
          stripAccents={stripAccents}
          wasDecompressed={wasDecompressed}
          originalCompressionMode={originalCompressionMode}
          targetLangSuffix={targetLang.fileSuffix}
          uiLang={uiLang}
          onToggleStripAccents={setStripAccents}
          onClose={() => setShowExportModal(false)}
        />
      )}

      {collabModalEntry && (
        <LineCollabModal
          entry={collabModalEntry}
          meta={collabMap[collabModalEntry.id]}
          authorName={translatorName}
          stripAccents={stripAccents}
          glossary={glossary}
          memoryEntry={memory[collabModalEntry.original.trim()]}
          onUpdateMeta={handleUpdateCollabMeta}
          onApplyTranslation={updateTranslation}
          onClose={() => setCollabModalEntry(null)}
        />
      )}

      {adaptModalEntry && (
        <AdaptPhraseModal
          entry={adaptModalEntry}
          stripAccents={stripAccents}
          isStructuredBin={isStructuredBin}
          gameContext={gameContext}
          targetLang={targetLang}
          uiLang={uiLang}
          onApply={(id, newText) => {
            updateTranslation(id, newText);
            playAppSound('apply', soundPrefs);
          }}
          onClose={() => setAdaptModalEntry(null)}
        />
      )}

      {showClearModal && hasFile && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-xs"
          onClick={() => setShowClearModal(false)}
        >
          <div
            className="w-full max-w-md rounded-lg border border-[#2A303D] bg-[#151820] shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-[#242934]">
              <h2 className="text-sm font-semibold text-[#F8FAFC]">
                Limpar traduções deste arquivo?
              </h2>
              <button
                type="button"
                onClick={() => setShowClearModal(false)}
                className="text-[#94A0B2] hover:text-white cursor-pointer"
                aria-label="Fechar"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="px-5 py-4 space-y-4">
              <p className="text-xs leading-relaxed text-[#CBD5E1]">
                Isso vai apagar{' '}
                <strong className="text-[#F8FAFC]">
                  {summary.translated.toLocaleString('pt-BR')}{' '}
                  {summary.translated === 1 ? 'tradução feita' : 'traduções feitas'}
                </strong>{' '}
                em <span className="font-mono text-[#E8ECF1]">{analysis!.fileName}</span> para você
                começar do zero. O arquivo original não será alterado.
              </p>

              <div className="space-y-2.5 pt-1">
                {Object.keys(memory).length > 0 && (
                  <label className="flex items-start gap-2.5 text-xs text-[#CBD5E1] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={clearMemoryToo}
                      onChange={(e) => setClearMemoryToo(e.target.checked)}
                      className="mt-0.5 accent-[#DC2626] cursor-pointer"
                    />
                    <span>
                      Limpar também a Memória de Tradução ({Object.keys(memory).length.toLocaleString('pt-BR')}{' '}
                      salvas) para não reaproveitar frases antigas ao traduzir tudo
                    </span>
                  </label>
                )}

                {Object.keys(collabMap).length > 0 && (
                  <label className="flex items-start gap-2.5 text-xs text-[#CBD5E1] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={clearCollabToo}
                      onChange={(e) => setClearCollabToo(e.target.checked)}
                      className="mt-0.5 accent-[#DC2626] cursor-pointer"
                    />
                    <span>
                      Limpar também notas, sugestões e votos deste arquivo (se desmarcado, apenas o
                      status volta para Pendente)
                    </span>
                  </label>
                )}
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5 px-5 py-3.5 border-t border-[#242934] bg-[#13161D]">
              <button
                type="button"
                onClick={() => setShowClearModal(false)}
                className="px-3.5 py-1.5 text-xs font-medium rounded-md border border-[#2A303D] bg-[#1A1E27] hover:bg-[#232936] text-[#CBD5E1] transition-colors cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleClearAllTranslations}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-md bg-[#DC2626] hover:bg-[#B91C1C] text-white transition-colors cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Limpar tudo
              </button>
            </div>
          </div>
        </div>
      )}
      {showGoogleModal && hasFile && (
        <GoogleBatchModal
          fileName={analysis!.fileName}
          strings={strings}
          glossary={glossary}
          targetLangCode={targetLang.googleCode}
          targetLangLabel={targetLang.label}
          onApplyBatch={handleApplyGoogleWebBatch}
          onClose={() => setShowGoogleModal(false)}
        />
      )}
    </div>
  );
}
