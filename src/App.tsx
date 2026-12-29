import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  FileUp,
  Languages,
  Loader2,
  Minimize2,
  RotateCcw,
  Search,
  Square,
  Upload,
  X,
} from 'lucide-react';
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

type ActiveTab = 'strings' | 'hex' | 'diagnostics';
type StatusFilter = 'all' | 'pending' | 'translated' | 'overflow';
type BinaryScanMode = SupportedEncoding | 'auto-multi';

const PAGE_SIZE = 25;
const BATCH_SIZE = 20;

interface AutoProgress {
  active: boolean;
  phase: 'translating' | 'shortening';
  done: number;
  total: number;
  shortenedFixed: number;
  stillOverflow: number;
}

export default function App() {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const importInputRef = useRef<HTMLInputElement>(null);
  const cancelAutoRef = useRef(false);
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
  const [strictLimit, setStrictLimit] = useState(true);

  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [page, setPage] = useState(0);
  const [gameContext, setGameContext] = useState('');
  const [showContextRow, setShowContextRow] = useState(false);

  const [isDragging, setIsDragging] = useState(false);
  const [isTranslatingBatch, setIsTranslatingBatch] = useState(false);
  const [translatingIds, setTranslatingIds] = useState<Set<string>>(new Set());
  const [autoProgress, setAutoProgress] = useState<AutoProgress | null>(null);

  const [selectedForHex, setSelectedForHex] = useState<StructuredEntry | null>(null);
  const [hexJumpOffset, setHexJumpOffset] = useState<number | null>(null);
  const [showExportModal, setShowExportModal] = useState(false);

  const [bannerError, setBannerError] = useState<string | null>(null);
  const [bannerNotice, setBannerNotice] = useState<string | null>(null);

  const isBinary = fileFormat === 'binary';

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

  const loadGameBuffer = useCallback(
    (fileName: string, buffer: Uint8Array, decompressedFlag = false) => {
      cancelAutoRef.current = true;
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
      skipNextExtractRef.current = true;
      setEncodingMode(defaultMode);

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
    [filterNoise, loadTranslationsFromStorage, minLength, onlyNullTerminated, runBinaryExtraction]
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

  const updateTranslation = useCallback((id: string, value: string) => {
    setStrings((prev) =>
      prev.map((item) => (item.id === id ? { ...item, translation: value } : item))
    );
  }, []);

  const byteStatsById = useMemo(() => {
    const map = new Map<
      string,
      { used: number; diff: number; unmappable: boolean; missing: string[] }
    >();
    for (const s of strings) {
      if (!s.translation) continue;
      const encoded = encodeString(s.translation, s.encoding, stripAccents);
      const used = encoded.bytes.length;
      map.set(s.id, {
        used,
        diff: used - s.byteLength,
        unmappable: encoded.unmappable,
        missing: findMissingPlaceholders(s.original, s.translation),
      });
    }
    return map;
  }, [strings, stripAccents]);

  const summary = useMemo(() => {
    let translated = 0;
    let pending = 0;
    let overflow = 0;
    for (const s of strings) {
      if (s.translation && s.translation.trim() !== '') {
        translated++;
        const st = byteStatsById.get(s.id);
        if (st && st.diff > 0) overflow++;
      } else {
        pending++;
      }
    }
    return { total: strings.length, translated, pending, overflow };
  }, [strings, byteStatsById]);

  const filteredStrings = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return strings.filter((s) => {
      if (statusFilter === 'pending' && s.translation.trim() !== '') return false;
      if (statusFilter === 'translated' && s.translation.trim() === '') return false;
      if (statusFilter === 'overflow') {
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
  }, [strings, statusFilter, searchQuery, byteStatsById, isBinary]);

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
      const res = await fetch('/api/translate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          strings: items,
          targetLang: 'Português do Brasil (pt-BR)',
          gameContext: gameContext.trim(),
          stripAccents,
          strictLimit,
          shortenMode: Boolean(opts.shortenMode),
          encoding: opts.encoding || 'utf8',
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || 'Falha ao traduzir.');
      }

      const returned: Array<{ id: string; translation: string }> = data.translations || [];
      const map = new Map<string, string>();
      for (const r of returned) {
        if (r && typeof r.id === 'string' && typeof r.translation === 'string') {
          map.set(r.id, r.translation);
        }
      }
      return map;
    },
    [gameContext, stripAccents, strictLimit]
  );

  // Shorten a set of overflowing entries using targeted AI rewrite (up to 2 passes)
  const runShortenPass = useCallback(
    async (
      entries: StructuredEntry[],
      currentTranslations: Map<string, string>
    ): Promise<{ fixed: number; remaining: StructuredEntry[] }> => {
      let fixed = 0;
      let toFix = entries.filter((e) => {
        const trans = currentTranslations.get(e.id) ?? e.translation;
        if (!trans) return false;
        return encodeString(trans, e.encoding, stripAccents).bytes.length > e.byteLength;
      });

      for (let attempt = 0; attempt < 2 && toFix.length > 0; attempt++) {
        if (cancelAutoRef.current) break;
        const stillOverflow: StructuredEntry[] = [];

        for (let i = 0; i < toFix.length; i += BATCH_SIZE) {
          if (cancelAutoRef.current) break;
          const chunk = toFix.slice(i, i + BATCH_SIZE);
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
          const shortenedMap = await callTranslateApi(payload, {
            shortenMode: true,
            encoding: encHint,
          });

          const updates = new Map<string, string>();
          for (const entry of chunk) {
            const candidate = shortenedMap.get(entry.id);
            const prev = currentTranslations.get(entry.id) ?? entry.translation;
            if (!candidate) {
              stillOverflow.push(entry);
              continue;
            }
            const prevLen = encodeString(prev, entry.encoding, stripAccents).bytes.length;
            const newLen = encodeString(candidate, entry.encoding, stripAccents).bytes.length;
            if (newLen < prevLen) {
              currentTranslations.set(entry.id, candidate);
              updates.set(entry.id, candidate);
              if (newLen <= entry.byteLength) {
                fixed++;
              } else {
                stillOverflow.push(entry);
              }
            } else {
              stillOverflow.push(entry);
            }
          }

          if (updates.size > 0) {
            setStrings((prev) =>
              prev.map((s) => (updates.has(s.id) ? { ...s, translation: updates.get(s.id)! } : s))
            );
          }
        }

        toFix = stillOverflow;
      }

      return { fixed, remaining: toFix };
    },
    [callTranslateApi, stripAccents]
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

        setStrings((prev) =>
          prev.map((s) => (map.has(s.id) ? { ...s, translation: map.get(s.id)! } : s))
        );

        if (strictLimit) {
          cancelAutoRef.current = false;
          const { fixed, remaining } = await runShortenPass(items, map);
          if (items.length > 1) {
            setBannerNotice(
              `${map.size} traduzidas${fixed > 0 ? ` · ${fixed} encurtadas para caber` : ''}${
                remaining.length > 0 ? ` · ${remaining.length} ainda acima do limite` : ''
              }.`
            );
          }
        } else if (map.size > 0 && items.length > 1) {
          setBannerNotice(`${map.size} strings traduzidas nesta página.`);
        }
      } catch (err: unknown) {
        setBannerError(
          err instanceof Error ? err.message : 'Erro inesperado ao traduzir as strings.'
        );
      } finally {
        setTranslatingIds((prev) => {
          const next = new Set(prev);
          ids.forEach((id) => next.delete(id));
          return next;
        });
        if (items.length > 1) setIsTranslatingBatch(false);
      }
    },
    [callTranslateApi, runShortenPass, strictLimit]
  );

  // Auto-translate ALL pending entries across entire file, strictly respecting original limits
  const handleTranslateAll = useCallback(async () => {
    const targetList = strings.filter((s) => !s.translation.trim());
    if (targetList.length === 0) {
      setBannerNotice('Todas as strings já estão traduzidas.');
      return;
    }

    cancelAutoRef.current = false;
    setBannerError(null);
    setBannerNotice(null);
    setAutoProgress({
      active: true,
      phase: 'translating',
      done: 0,
      total: targetList.length,
      shortenedFixed: 0,
      stillOverflow: 0,
    });

    const latestMap = new Map<string, string>();
    const overflowCandidates: StructuredEntry[] = [];
    let completed = 0;

    try {
      for (let i = 0; i < targetList.length; i += BATCH_SIZE) {
        if (cancelAutoRef.current) break;
        const chunk = targetList.slice(i, i + BATCH_SIZE);
        const encHint = chunk[0]?.encoding || 'utf8';

        const map = await callTranslateApi(
          chunk.map((item) => ({
            id: item.id,
            text: item.original,
            maxBytes: item.byteLength,
          })),
          { encoding: encHint }
        );

        map.forEach((val, key) => {
          latestMap.set(key, val);
          const orig = chunk.find((c) => c.id === key);
          if (orig && strictLimit) {
            const len = encodeString(val, orig.encoding, stripAccents).bytes.length;
            if (len > orig.byteLength) overflowCandidates.push(orig);
          }
        });

        setStrings((prev) =>
          prev.map((s) => (map.has(s.id) ? { ...s, translation: map.get(s.id)! } : s))
        );

        completed += chunk.length;
        setAutoProgress({
          active: true,
          phase: 'translating',
          done: completed,
          total: targetList.length,
          shortenedFixed: 0,
          stillOverflow: overflowCandidates.length,
        });
      }

      let fixedCount = 0;
      let remainingCount = overflowCandidates.length;

      if (!cancelAutoRef.current && strictLimit && overflowCandidates.length > 0) {
        setAutoProgress({
          active: true,
          phase: 'shortening',
          done: completed,
          total: targetList.length,
          shortenedFixed: 0,
          stillOverflow: overflowCandidates.length,
        });
        const res = await runShortenPass(overflowCandidates, latestMap);
        fixedCount = res.fixed;
        remainingCount = res.remaining.length;
      }

      if (cancelAutoRef.current) {
        setBannerNotice(`Tradução automática pausada (${completed} de ${targetList.length} concluídas).`);
      } else {
        setBannerNotice(
          `Concluído: ${completed} strings traduzidas${
            strictLimit
              ? fixedCount > 0
                ? ` · ${fixedCount} ajustadas para caber no limite`
                : ' · todas verificadas no limite'
              : ''
          }${remainingCount > 0 ? ` · ${remainingCount} ainda passaram do limite` : ''}.`
        );
      }
    } catch (err: unknown) {
      setBannerError(
        err instanceof Error
          ? `${err.message} (${completed} strings já foram salvas.)`
          : 'Erro durante a tradução automática.'
      );
    } finally {
      setAutoProgress(null);
    }
  }, [strings, callTranslateApi, runShortenPass, strictLimit, stripAccents]);

  const handleShortenOverflowing = useCallback(async () => {
    const overItems = strings.filter((s) => {
      const st = byteStatsById.get(s.id);
      return st && st.diff > 0;
    });
    if (overItems.length === 0) return;

    cancelAutoRef.current = false;
    setBannerError(null);
    setBannerNotice(null);
    setAutoProgress({
      active: true,
      phase: 'shortening',
      done: 0,
      total: overItems.length,
      shortenedFixed: 0,
      stillOverflow: overItems.length,
    });

    try {
      const currentMap = new Map<string, string>();
      overItems.forEach((o) => currentMap.set(o.id, o.translation));
      const { fixed, remaining } = await runShortenPass(overItems, currentMap);
      setBannerNotice(
        `${fixed} ${fixed === 1 ? 'frase ajustada' : 'frases ajustadas'} para caber no limite original${
          remaining.length > 0 ? ` · ${remaining.length} ainda acima do limite` : ''
        }.`
      );
    } catch (err: unknown) {
      setBannerError(err instanceof Error ? err.message : 'Erro ao encurtar traduções.');
    } finally {
      setAutoProgress(null);
    }
  }, [strings, byteStatsById, runShortenPass]);

  const handleTranslatePage = () => {
    const untranslated = pageItems.filter((i) => !i.translation.trim());
    const target = untranslated.length > 0 ? untranslated : pageItems;
    translateBatch(target);
  };

  const handleImportTranslations = async (file: File | null | undefined) => {
    if (!file) return;
    try {
      const content = await file.text();
      const map = parseImportedTranslations(content, file.name);
      if (map.size === 0) {
        setBannerError('Nenhuma tradução válida encontrada neste arquivo JSON/CSV.');
        return;
      }
      let applied = 0;
      setStrings((prev) =>
        prev.map((s) => {
          const found = map.get(s.id) ?? map.get(`orig:${s.original}`);
          if (found !== undefined) {
            applied++;
            return { ...s, translation: found };
          }
          return s;
        })
      );
      setBannerNotice(`${applied} traduções importadas de ${file.name}.`);
      setBannerError(null);
    } catch {
      setBannerError('Não foi possível ler o arquivo de traduções. Use um JSON ou CSV exportado aqui.');
    }
  };

  const handleInspectInHex = (item: StructuredEntry) => {
    if (!isBinary) return;
    setSelectedForHex(item);
    setHexJumpOffset(item.offset);
    setActiveTab('hex');
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    handleFilePicked(file);
  };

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
        accept=".json,.csv"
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
                Strings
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
                Hexadecimal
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
                Diagnóstico
              </button>
            </>
          ) : (
            <span className="hidden sm:inline text-xs text-[#6B768A] whitespace-nowrap">
              Tradutor universal de arquivos de jogos de PC
            </span>
          )}
        </nav>

        <div className="shrink-0">
          {hasFile ? (
            <button
              type="button"
              onClick={() => setShowExportModal(true)}
              className="px-4 py-2 text-xs font-medium rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Exportar
            </button>
          ) : (
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="px-4 py-2 text-xs font-medium rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Abrir arquivo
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
      {!hasFile ? (
        <main className="flex-1 flex flex-col justify-center px-6 py-12 md:py-16">
          <div className="w-full max-w-3xl mx-auto">
            <div className="text-center mb-10">
              <h1
                className="text-3xl md:text-4xl font-semibold tracking-tight text-[#F8FAFC]"
                style={{ textWrap: 'balance' }}
              >
                Tradutor universal de jogos de PC
              </h1>
              <p className="mt-3 text-sm md:text-base text-[#94A0B2] max-w-xl mx-auto leading-relaxed">
                Arraste qualquer arquivo de texto ou binário do jogo. O app detecta o formato, traduz tudo automaticamente e ajusta frases para caber no limite original.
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
                Clique para escolher ou arraste o arquivo aqui
              </span>
              <span className="mt-2 text-xs text-[#94A0B2] max-w-lg leading-relaxed">
                .bin · .dat · .json · .xml · .resx · .csv · .tsv · .po · .ini · .cfg · .lang · .rpy · .srt · .vtt · .txt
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
                Testar com .bin de exemplo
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
                Testar com .json de exemplo
              </button>
              <span aria-hidden="true">·</span>
              <span>Extraia .rar antes de enviar</span>
            </div>

            <div className="mt-14 pt-8 border-t border-[#242934] grid grid-cols-1 sm:grid-cols-3 gap-6 text-left">
              <div>
                <p className="text-sm font-medium text-[#F1F5F9]">Todos os formatos de PC</p>
                <p className="mt-1.5 text-xs text-[#94A0B2] leading-relaxed">
                  Lê JSON, XML, CSV, PO, INI, Ren’Py, legendas SRT e binários (UTF-8 + UTF-16 LE juntos), exportando no mesmo formato.
                </p>
              </div>
              <div>
                <p className="text-sm font-medium text-[#F1F5F9]">Auto-tradução com limite</p>
                <p className="mt-1.5 text-xs text-[#94A0B2] leading-relaxed">
                  Traduz o arquivo inteiro em lotes e encurta automaticamente qualquer frase que passe do tamanho original em bytes.
                </p>
              </div>
              <div>
                <p className="text-sm font-medium text-[#F1F5F9]">Descompressão e hex</p>
                <p className="mt-1.5 text-xs text-[#94A0B2] leading-relaxed">
                  Detecta GZIP/Zlib para descomprimir no navegador, mantém tokens como %s e &#123;0&#125; e protege ponteiros com 0x00.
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
                {summary.translated.toLocaleString('pt-BR')} / {summary.total.toLocaleString('pt-BR')} traduzidas
              </span>
              {summary.overflow > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums text-[#FBBF24]">
                    {summary.overflow} acima do limite
                  </span>
                </>
              )}
            </div>

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="text-[#CBD5E1] hover:text-white underline underline-offset-4 whitespace-nowrap shrink-0 cursor-pointer"
            >
              Trocar arquivo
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
                      ? `Traduzindo tudo respeitando limite... (${autoProgress.done} / ${autoProgress.total})`
                      : `Encurtando frases que passaram do limite...`}
                  </span>
                  <span className="font-mono tabular-nums text-[#94A0B2]">
                    {autoProgress.total > 0
                      ? `${Math.round((autoProgress.done / autoProgress.total) * 100)}%`
                      : '0%'}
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
                onClick={() => {
                  cancelAutoRef.current = true;
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-[#2A303D] hover:bg-[#373F50] text-[#F8FAFC] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Square className="w-3 h-3 fill-current" />
                Parar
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
                        placeholder={isBinary ? 'Buscar texto ou offset...' : 'Buscar texto ou chave...'}
                        className="w-52 pl-8 pr-3 py-1.5 text-xs bg-[#151820] border border-[#2A303D] rounded-md text-[#E8ECF1] placeholder:text-[#6B768A] focus:border-[#3B82F6] outline-none"
                      />
                    </div>

                    <div className="flex items-center p-0.5 bg-[#151820] border border-[#2A303D] rounded-md">
                      {(
                        [
                          { id: 'all', label: 'Todas' },
                          { id: 'pending', label: 'Pendentes' },
                          { id: 'translated', label: 'Traduzidas' },
                          { id: 'overflow', label: `Excedeu (${summary.overflow})` },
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
                    <button
                      type="button"
                      onClick={() => setShowContextRow((v) => !v)}
                      className="px-2.5 py-1.5 text-xs font-medium rounded-md bg-[#151820] hover:bg-[#1E232E] border border-[#2A303D] text-[#CBD5E1] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      Opções
                    </button>

                    <button
                      type="button"
                      onClick={() => importInputRef.current?.click()}
                      className="px-2.5 py-1.5 text-xs font-medium rounded-md bg-[#151820] hover:bg-[#1E232E] border border-[#2A303D] text-[#CBD5E1] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      Importar
                    </button>

                    {summary.overflow > 0 && (
                      <button
                        type="button"
                        disabled={autoBusy || isTranslatingBatch}
                        onClick={handleShortenOverflowing}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-[#D97706]/15 hover:bg-[#D97706]/25 border border-[#D97706]/40 text-[#FDE68A] disabled:opacity-45 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Minimize2 className="w-3.5 h-3.5" />
                        Encurtar excedidas
                      </button>
                    )}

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
                      Traduzir página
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
                      Traduzir tudo ({summary.pending})
                    </button>
                  </div>
                </div>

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
                      Respeitar limite original (auto-encurtar)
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
                            {isBinary ? 'Offset' : 'Chave / Linha'}
                          </th>
                          <th className="py-2.5 px-3 w-[36%]">Original</th>
                          <th className="py-2.5 px-3 w-[38%]">Tradução (PT-BR)</th>
                          <th className="py-2.5 px-3 w-[124px] text-right">Bytes</th>
                          <th className="py-2.5 pl-3 pr-6 w-[92px] text-right">Ações</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#1C202A]">
                        {pageItems.map((item) => {
                          const stat = byteStatsById.get(item.id);
                          const isBusy = translatingIds.has(item.id);
                          const hasTrans = item.translation.trim().length > 0;
                          const isOver = stat ? stat.diff > 0 : false;
                          const isExact = stat ? stat.diff === 0 : false;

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
                                  rows={Math.max(
                                    1,
                                    Math.min(5, Math.ceil((item.translation || item.original).length / 52))
                                  )}
                                  value={item.translation}
                                  onChange={(e) => updateTranslation(item.id, e.target.value)}
                                  placeholder="Digite a tradução..."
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
                                    disabled={isBusy || autoBusy}
                                    onClick={() => translateBatch([item])}
                                    title="Traduzir esta linha"
                                    className="p-1.5 rounded-md text-[#94A0B2] hover:text-[#60A5FA] hover:bg-[#1E232E] disabled:opacity-40 transition-colors cursor-pointer"
                                    aria-label="Traduzir linha"
                                  >
                                    {isBusy ? (
                                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                    ) : (
                                      <Languages className="w-3.5 h-3.5" />
                                    )}
                                  </button>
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
          onToggleStripAccents={setStripAccents}
          onClose={() => setShowExportModal(false)}
        />
      )}
    </div>
  );
}
