import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Eye,
  FileJson,
  FileSpreadsheet,
  FileText,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  buildPatchedBinary,
  encodeString,
  exportStringsAsBlocksTxt,
  exportStringsAsCsv,
  exportStringsAsJson,
  extractCombinedBinaryStrings,
  formatBytes,
} from '../lib/binEngine';
import {
  FORMAT_LABELS,
  parseStructuredGameFile,
  rebuildStructuredBinary,
  rebuildStructuredFile,
  recompressStream,
  type GameFileFormat,
  type StructuredEntry,
  type UniversalParseResult,
} from '../lib/universalEngine';

import { UI_STRINGS, type UiLang } from '../lib/i18n';
import { playAppSound } from '../lib/sound';

interface ExportModalProps {
  fileName: string;
  format: GameFileFormat;
  structuredResult: UniversalParseResult | null;
  originalData: Uint8Array;
  strings: StructuredEntry[];
  stripAccents: boolean;
  wasDecompressed?: boolean;
  originalCompressionMode?: 'gzip' | 'deflate' | null;
  targetLangSuffix?: string;
  uiLang?: UiLang;
  onToggleStripAccents: (value: boolean) => void;
  onClose: () => void;
}

function triggerDownload(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ExportModal({
  fileName,
  format,
  structuredResult,
  originalData,
  strings,
  stripAccents,
  wasDecompressed = false,
  originalCompressionMode = null,
  targetLangSuffix = 'ptbr',
  uiLang = 'pt',
  onToggleStripAccents,
  onClose,
}: ExportModalProps) {
  const t = UI_STRINGS[uiLang];
  const [patchMode, setPatchMode] = useState<'expand' | 'fixed-truncate' | 'fixed-skip'>('expand');
  const [skipOverflowText, setSkipOverflowText] = useState(false);
  const [keepOriginalName, setKeepOriginalName] = useState(false);
  const [recompressOutput, setRecompressOutput] = useState(Boolean(originalCompressionMode));
  const [showPreview, setShowPreview] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [verifyReport, setVerifyReport] = useState<{ ok: boolean; message: string } | null>(null);
  const [lastFeedback, setLastFeedback] = useState<string | null>(null);

  const isBinary = format === 'binary' || !structuredResult;
  const isStructuredBin = Boolean(structuredResult?.isBinaryContainer);

  const preview = useMemo(() => {
    if (!isBinary && structuredResult && structuredResult.isBinaryContainer) {
      let totalTranslated = 0;
      for (const s of strings) {
        if (s.translation && s.translation !== s.original) totalTranslated++;
      }
      const rebuilt = rebuildStructuredBinary(structuredResult, originalData, strings, stripAccents);
      const rebuildFailed = rebuilt === null;
      const safeData = rebuilt || originalData;
      return {
        isBinary: true as const,
        isStructuredBin: true as const,
        rebuildFailed,
        skippedOverlapCount: 0,
        data: safeData,
        totalTranslated,
        withinLimit: rebuildFailed ? 0 : totalTranslated,
        overflow: 0,
        appliedCount: rebuildFailed ? 0 : totalTranslated,
        totalBytesChanged: Math.abs(safeData.length - originalData.length),
        sizeDelta: safeData.length - originalData.length,
      };
    }

    if (!isBinary && structuredResult) {
      let totalTranslated = 0;
      let withinLimit = 0;
      let overflow = 0;
      for (const s of strings) {
        if (!s.translation || s.translation === s.original) continue;
        totalTranslated++;
        const used = encodeString(s.translation, s.encoding, stripAccents).bytes.length;
        if (used <= s.byteLength) withinLimit++;
        else overflow++;
      }
      const effectiveStrings = skipOverflowText
        ? strings.map((s) => {
            if (!s.translation || s.translation === s.original) return s;
            const used = encodeString(s.translation, s.encoding, stripAccents).bytes.length;
            return used > s.byteLength ? { ...s, translation: '' } : s;
          })
        : strings;
      const rebuiltText = rebuildStructuredFile(structuredResult, effectiveStrings, stripAccents);
      return {
        isBinary: false as const,
        isStructuredBin: false as const,
        rebuiltText,
        totalTranslated,
        withinLimit,
        overflow,
        appliedCount: skipOverflowText ? withinLimit : totalTranslated,
      };
    }

    const patched = buildPatchedBinary(originalData, strings, {
      truncateOverflow: patchMode === 'fixed-truncate',
      expandOverflow: patchMode === 'expand',
      stripAccents,
    });
    const { stats } = patched;
    return {
      isBinary: true as const,
      isStructuredBin: false as const,
      rebuildFailed: false,
      skippedOverlapCount: patchMode === 'expand' ? stats.skippedOverflowCount : 0,
      data: patched.data,
      totalTranslated: stats.totalTranslated,
      withinLimit: stats.appliedExact + stats.appliedPadded,
      overflow:
        patchMode === 'fixed-skip' ? stats.skippedOverflowCount : stats.truncatedCount,
      appliedCount:
        patchMode === 'fixed-skip'
          ? stats.appliedExact + stats.appliedPadded
          : stats.appliedExact + stats.appliedPadded + stats.truncatedCount,
      totalBytesChanged: stats.totalBytesChanged,
      sizeDelta: patched.data.length - originalData.length,
    };
  }, [isBinary, structuredResult, originalData, strings, patchMode, skipOverflowText, stripAccents]);

  const baseName = fileName.replace(/\.[^.]+$/, '');
  const extMatch = fileName.match(/\.[^.]+$/);
  const ext = extMatch ? extMatch[0] : '.bin';

  const handleVerifyIntegrity = () => {
    if (!preview.isBinary && structuredResult) {
      const encoded = new TextEncoder().encode(preview.rebuiltText);
      if (format === 'json' || format === 'arb' || format === 'xcstrings') {
        try {
          JSON.parse(preview.rebuiltText);
        } catch {
          setVerifyReport({
            ok: false,
            message: `Falha ao validar ${FORMAT_LABELS[format]} gerado. Confira caracteres especiais ou aspas.`,
          });
          return;
        }
      }
      const reparsed = parseStructuredGameFile(fileName, encoded);
      if (!reparsed) {
        setVerifyReport({
          ok: false,
          message: 'O arquivo gerado não pôde ser relido no mesmo formato.',
        });
        return;
      }
      const translatedFound = strings.filter(
        (s) =>
          s.translation &&
          s.translation !== s.original &&
          preview.rebuiltText.includes(
            format === 'xml'
              ? s.translation.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
              : format === 'po'
                ? s.translation.replace(/\n/g, '\\n')
                : s.translation.split('\n')[0]
          )
      ).length;
      setVerifyReport({
        ok: true,
        message: `Integridade OK: estrutura ${FORMAT_LABELS[format]} válida (${formatBytes(encoded.length)}, ${translatedFound} traduções confirmadas no arquivo).`,
      });
      return;
    }

    if (preview.isBinary && isStructuredBin) {
      if (preview.rebuildFailed) {
        setVerifyReport({
          ok: false,
          message:
            'Erro ao reconstruir os ponteiros deste container binário. Salve seu backup em JSON/CSV para não perder as traduções.',
        });
        return;
      }
      const reparsed = parseStructuredGameFile(fileName, preview.data);
      if (!reparsed) {
        setVerifyReport({
          ok: false,
          message: 'O container binário reconstruído não pôde ser relido corretamente.',
        });
        return;
      }
      const delta = preview.data.length - originalData.length;
      setVerifyReport({
        ok: true,
        message: `Integridade OK: container ${FORMAT_LABELS[format]} válido (${formatBytes(preview.data.length)}, ${
          delta === 0 ? 'mesmo tamanho' : `${delta > 0 ? '+' : ''}${delta} B`
        }) com ${reparsed.entries.length.toLocaleString('pt-BR')} entradas relidas e ponteiros atualizados.`,
      });
      return;
    }

    if (preview.isBinary) {
      const sameSize = preview.data.length === originalData.length;
      let headerIntact = true;
      for (let i = 0; i < Math.min(8, originalData.length); i++) {
        if (preview.data[i] !== originalData[i]) {
          headerIntact = false;
          break;
        }
      }
      const reextracted = extractCombinedBinaryStrings(preview.data, {
        minLength: 2,
        filterNoise: false,
        onlyNullTerminated: false,
        maxResults: 12000,
      });
      if (!headerIntact) {
        setVerifyReport({
          ok: false,
          message: 'Aviso: os primeiros 8 bytes do cabeçalho foram alterados.',
        });
        return;
      }
      if (patchMode !== 'expand' && !sameSize) {
        setVerifyReport({
          ok: false,
          message: 'Aviso: o tamanho do arquivo mudou no modo tamanho fixo.',
        });
        return;
      }
      const delta = preview.data.length - originalData.length;
      setVerifyReport({
        ok: true,
        message: `Integridade OK: cabeçalho intacto, ${formatBytes(preview.data.length)} (${
          delta === 0 ? 'tamanho exato mantido' : `${delta > 0 ? '+' : ''}${delta} B`
        }) e ${reextracted.strings.length.toLocaleString('pt-BR')} strings legíveis confirmadas no binário final.`,
      });
    }
  };

  const targetFileName = keepOriginalName ? fileName : `${baseName}_${targetLangSuffix}${ext}`;

  const handleDownloadPrimary = async () => {
    setIsExporting(true);
    setLastFeedback(null);
    const outName = targetFileName;
    try {
      let bytesToSave: Uint8Array;
      let mime = 'application/octet-stream';

      if (!preview.isBinary && structuredResult) {
        bytesToSave = new TextEncoder().encode(preview.rebuiltText);
        mime = 'text/plain;charset=utf-8';
      } else if (preview.isBinary) {
        bytesToSave = new Uint8Array(preview.data.length);
        bytesToSave.set(preview.data);
      } else {
        return;
      }

      if (wasDecompressed && recompressOutput && originalCompressionMode) {
        const compressed = await recompressStream(bytesToSave, originalCompressionMode);
        if (!compressed) {
          setLastFeedback(
            'Não foi possível recompactar neste navegador; salve sem recompactar.'
          );
          return;
        }
        bytesToSave = compressed;
        mime = 'application/octet-stream';
      }

      const finalCopy = new Uint8Array(bytesToSave.length);
      finalCopy.set(bytesToSave);
      triggerDownload(new Blob([finalCopy], { type: mime }), outName);

      setLastFeedback(
        `Arquivo ${outName} salvo com ${preview.appliedCount} traduções aplicadas${
          wasDecompressed && recompressOutput && originalCompressionMode
            ? ` (recompactado em ${originalCompressionMode === 'gzip' ? 'GZIP' : 'Zlib'})`
            : ''
        }.`
      );
      playAppSound('export');
    } finally {
      setIsExporting(false);
    }
  };

  const handleDownloadJson = () => {
    const json = exportStringsAsJson(fileName, strings);
    triggerDownload(
      new Blob([json], { type: 'application/json;charset=utf-8' }),
      `${baseName}_traducao.json`
    );
    setLastFeedback('Backup em JSON exportado.');
    playAppSound('export');
  };

  const handleDownloadCsv = () => {
    const csv = exportStringsAsCsv(strings);
    triggerDownload(
      new Blob([csv], { type: 'text/csv;charset=utf-8' }),
      `${baseName}_traducao.csv`
    );
    setLastFeedback('Planilha CSV exportada.');
    playAppSound('export');
  };

  const handleDownloadBlocksTxt = () => {
    const txt = exportStringsAsBlocksTxt(fileName, strings);
    triggerDownload(
      new Blob([txt], { type: 'text/plain;charset=utf-8' }),
      `${baseName}_blocos.txt`
    );
    setLastFeedback('Blocos .txt exportados (edite após "TRAD:" e reimporte quando quiser).');
    playAppSound('export');
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="export-modal-title"
    >
      <div className="w-full max-w-xl rounded-lg bg-[#151820] border border-[#2A303D] overflow-hidden shadow-2xl max-h-[92vh] flex flex-col">
        <div className="flex items-center justify-between px-6 py-4 border-b border-[#242934] shrink-0">
          <div>
            <h2 id="export-modal-title" className="text-base font-semibold text-[#F1F5F9]">
              {t.exportModalTitle}
            </h2>
            <p className="text-xs text-[#94A0B2] mt-0.5">{FORMAT_LABELS[format]}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-md text-[#94A0B2] hover:text-white hover:bg-[#222733] transition-colors cursor-pointer"
            aria-label="Fechar janela"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-5 overflow-y-auto">
          <div className="grid grid-cols-3 gap-px bg-[#242934] border border-[#242934] rounded-md overflow-hidden">
            <div className="bg-[#0F1115] p-3.5">
              <p className="text-xs text-[#94A0B2]">Traduzidas</p>
              <p className="mt-1 text-lg font-semibold font-mono tabular-nums text-[#F1F5F9]">
                {preview.totalTranslated}
              </p>
            </div>
            <div className="bg-[#0F1115] p-3.5">
              <p className="text-xs text-[#94A0B2]">Dentro do limite</p>
              <p className="mt-1 text-lg font-semibold font-mono tabular-nums text-[#4ADE80]">
                {preview.withinLimit}
              </p>
            </div>
            <div className="bg-[#0F1115] p-3.5">
              <p className="text-xs text-[#94A0B2]">Acima do limite</p>
              <p
                className={`mt-1 text-lg font-semibold font-mono tabular-nums ${
                  preview.overflow > 0 ? 'text-[#FBBF24]' : 'text-[#94A0B2]'
                }`}
              >
                {preview.overflow}
              </p>
            </div>
          </div>

          <div className="space-y-3 text-sm">
            {isBinary && (
              <div className="space-y-2 pb-2 border-b border-[#242934]">
                <p className="text-xs font-medium text-[#94A0B2]">
                  Como aplicar traduções maiores que o limite original
                </p>

                <label className="flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="radio"
                    name="bin-patch-mode"
                    checked={patchMode === 'expand'}
                    onChange={() => {
                      setPatchMode('expand');
                      setVerifyReport(null);
                    }}
                    className="mt-0.5 accent-[#2563EB] cursor-pointer"
                  />
                  <div>
                    <p className="text-xs text-[#F1F5F9] font-medium">
                      Gravar tudo completo (sem cortar — pode mudar o tamanho)
                    </p>
                    <p className="text-[11px] text-[#94A0B2] mt-0.5">
                      Injeta 100% do texto traduzido para você testar direto no jogo. Se o jogo não abrir por ponteiros fixos, teste um dos modos abaixo ou use Corrigir limite.
                    </p>
                  </div>
                </label>

                <label className="flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="radio"
                    name="bin-patch-mode"
                    checked={patchMode === 'fixed-truncate'}
                    onChange={() => {
                      setPatchMode('fixed-truncate');
                      setVerifyReport(null);
                    }}
                    className="mt-0.5 accent-[#2563EB] cursor-pointer"
                  />
                  <div>
                    <p className="text-xs text-[#E8ECF1] font-medium">
                      Tamanho fixo — cortar excesso (seguro p/ ponteiros)
                    </p>
                    <p className="text-[11px] text-[#94A0B2] mt-0.5">
                      Mantém o tamanho exato do arquivo sem quebrar letras em UTF-8/UTF-16.
                    </p>
                  </div>
                </label>

                <label className="flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="radio"
                    name="bin-patch-mode"
                    checked={patchMode === 'fixed-skip'}
                    onChange={() => {
                      setPatchMode('fixed-skip');
                      setVerifyReport(null);
                    }}
                    className="mt-0.5 accent-[#2563EB] cursor-pointer"
                  />
                  <div>
                    <p className="text-xs text-[#E8ECF1] font-medium">
                      Tamanho fixo — manter original nas maiores (seguro p/ ponteiros)
                    </p>
                    <p className="text-[11px] text-[#94A0B2] mt-0.5">
                      Aplica só as que cabem e deixa o resto intacto no idioma original.
                    </p>
                  </div>
                </label>
              </div>
            )}

            {isStructuredBin && (
              <div className="pb-2 border-b border-[#242934] flex items-start gap-2.5 text-xs text-[#86EFAC]">
                <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5 text-[#4ADE80]" />
                <p className="leading-relaxed">
                  <strong>Reconstrução segura ativada:</strong> os ponteiros, offsets e tamanhos de seção deste formato ({FORMAT_LABELS[format]}) são recalculados automaticamente, então textos maiores que o original cabem sem cortar nada.
                </p>
              </div>
            )}

            {!isBinary && !isStructuredBin && (
              <label className="flex items-start gap-3 cursor-pointer pb-2 border-b border-[#242934]">
                <input
                  type="checkbox"
                  checked={skipOverflowText}
                  onChange={(e) => {
                    setSkipOverflowText(e.target.checked);
                    setVerifyReport(null);
                  }}
                  className="mt-1 accent-[#2563EB] w-4 h-4 cursor-pointer"
                />
                <div>
                  <p className="text-[#E8ECF1] font-medium">
                    Se passar do limite, manter o texto original
                  </p>
                  <p className="text-xs text-[#94A0B2] mt-0.5">
                    Opcional: aplica só as traduções que cabem no tamanho original em bytes e deixa as maiores no idioma original.
                  </p>
                </div>
              </label>
            )}

            <label className="flex items-start gap-3 cursor-pointer">
              <input
                type="checkbox"
                checked={stripAccents}
                onChange={(e) => {
                  onToggleStripAccents(e.target.checked);
                  setVerifyReport(null);
                }}
                className="mt-1 accent-[#2563EB] w-4 h-4 cursor-pointer"
              />
              <div>
                <p className="text-[#E8ECF1] font-medium">
                  Remover acentos e cedilha (ASCII seguro)
                </p>
                <p className="text-xs text-[#94A0B2] mt-0.5">
                  Útil em jogos antigos cuja fonte não desenha ã, ç, é — e economiza bytes em UTF-8.
                </p>
              </div>
            </label>

            <label className="flex items-start gap-3 cursor-pointer">
              <input
                type="checkbox"
                checked={keepOriginalName}
                onChange={(e) => setKeepOriginalName(e.target.checked)}
                className="mt-1 accent-[#2563EB] w-4 h-4 cursor-pointer"
              />
              <div>
                <p className="text-[#E8ECF1] font-medium">
                  Salvar com o mesmo nome original ({fileName})
                </p>
                <p className="text-xs text-[#94A0B2] mt-0.5">
                  Deixa o arquivo já pronto para substituir direto na pasta do jogo (lembre de guardar seu backup original).
                </p>
              </div>
            </label>

            {wasDecompressed && originalCompressionMode && (
              <label className="flex items-start gap-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={recompressOutput}
                  onChange={(e) => setRecompressOutput(e.target.checked)}
                  className="mt-1 accent-[#2563EB] w-4 h-4 cursor-pointer"
                />
                <div>
                  <p className="text-[#E8ECF1] font-medium">
                    Recompactar em {originalCompressionMode === 'gzip' ? 'GZIP' : 'Zlib'} ao baixar
                  </p>
                  <p className="text-xs text-[#94A0B2] mt-0.5">
                    Devolve o arquivo no mesmo formato comprimido que o jogo espera ler.
                  </p>
                </div>
              </label>
            )}
          </div>

          {!preview.isBinary && showPreview && (
            <div className="rounded-md bg-[#0F1115] border border-[#242934] p-3 font-mono text-[11px] leading-5 text-[#CBD5E1] max-h-48 overflow-auto whitespace-pre">
              {preview.rebuiltText.slice(0, 6000)}
              {preview.rebuiltText.length > 6000 ? '\n... (prévia limitada aos primeiros 6.000 caracteres)' : ''}
            </div>
          )}

          {preview.overflow > 0 && (
            <div className="flex items-start gap-2.5 p-3 rounded-md bg-[#D97706]/10 border border-[#D97706]/30 text-xs text-[#FDE68A]">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[#FBBF24]" />
              <span>
                {preview.overflow}{' '}
                {preview.overflow === 1 ? 'frase passou' : 'frases passaram'} do limite original em bytes.{' '}
                {(isBinary && patchMode === 'fixed-skip') || (!isBinary && !isStructuredBin && skipOverflowText)
                  ? 'Elas serão mantidas no texto original ao baixar.'
                  : 'Use "Corrigir limite" na tabela para ajustar antes de baixar.'}
              </span>
            </div>
          )}

          {preview.isBinary && preview.rebuildFailed && (
            <div className="flex items-start gap-2.5 p-3 rounded-md bg-[#DC2626]/10 border border-[#DC2626]/30 text-xs text-[#FCA5A5]">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[#F87171]" />
              <span>
                Falha ao recalcular os ponteiros deste arquivo. O download direto foi bloqueado para não gerar um arquivo corrompido ou sem tradução — exporte seu backup em JSON/CSV abaixo.
              </span>
            </div>
          )}

          {preview.isBinary && preview.skippedOverlapCount > 0 && (
            <div className="flex items-start gap-2.5 p-3 rounded-md bg-[#D97706]/10 border border-[#D97706]/30 text-xs text-[#FDE68A]">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[#FBBF24]" />
              <span>
                {preview.skippedOverlapCount}{' '}
                {preview.skippedOverlapCount === 1
                  ? 'entrada sobreposta foi ignorada'
                  : 'entradas sobrepostas foram ignoradas'}{' '}
                para evitar corromper bytes vizinhos.
              </span>
            </div>
          )}

          {verifyReport && (
            <div
              className={`flex items-start gap-2 p-3 rounded-md text-xs border ${
                verifyReport.ok
                  ? 'bg-[#16A34A]/10 border-[#16A34A]/30 text-[#86EFAC]'
                  : 'bg-[#DC2626]/10 border-[#DC2626]/30 text-[#FCA5A5]'
              }`}
            >
              {verifyReport.ok ? (
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-[#4ADE80]" />
              ) : (
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[#F87171]" />
              )}
              <span>{verifyReport.message}</span>
            </div>
          )}

          {lastFeedback && (
            <div className="flex items-center gap-2 p-3 rounded-md bg-[#16A34A]/10 border border-[#16A34A]/30 text-xs text-[#86EFAC]">
              <CheckCircle2 className="w-4 h-4 shrink-0 text-[#4ADE80]" />
              <span>{lastFeedback}</span>
            </div>
          )}

          <div className="pt-1 space-y-2.5">
            <button
              type="button"
              onClick={handleDownloadPrimary}
              disabled={
                preview.totalTranslated === 0 ||
                isExporting ||
                (preview.isBinary && preview.rebuildFailed)
              }
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-40 disabled:cursor-not-allowed text-white transition-colors cursor-pointer"
            >
              <Download className="w-4 h-4" />
              {isExporting ? 'Gerando arquivo...' : `Baixar ${targetFileName}`}
            </button>

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={handleVerifyIntegrity}
                disabled={preview.totalTranslated === 0}
                className="inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium rounded-md bg-[#1E232E] hover:bg-[#272D3B] border border-[#2A303D] text-[#E8ECF1] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                <ShieldCheck className="w-3.5 h-3.5 text-[#4ADE80]" />
                Verificar integridade
              </button>

              {!isBinary && !isStructuredBin ? (
                <button
                  type="button"
                  onClick={() => setShowPreview((v) => !v)}
                  className="inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium rounded-md bg-[#1E232E] hover:bg-[#272D3B] border border-[#2A303D] text-[#E8ECF1] transition-colors cursor-pointer"
                >
                  <Eye className="w-3.5 h-3.5" />
                  {showPreview ? 'Ocultar prévia' : 'Ver arquivo final'}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleDownloadJson}
                  className="inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium rounded-md bg-[#1E232E] hover:bg-[#272D3B] border border-[#2A303D] text-[#E8ECF1] transition-colors cursor-pointer"
                >
                  <FileJson className="w-3.5 h-3.5" />
                  Backup JSON
                </button>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              {!isBinary && !isStructuredBin && (
                <button
                  type="button"
                  onClick={handleDownloadJson}
                  className="inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium rounded-md bg-[#151820] hover:bg-[#1E232E] border border-[#242934] text-[#CBD5E1] transition-colors cursor-pointer"
                >
                  <FileJson className="w-3.5 h-3.5" />
                  Backup JSON
                </button>
              )}
              <button
                type="button"
                onClick={handleDownloadCsv}
                className="inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium rounded-md bg-[#151820] hover:bg-[#1E232E] border border-[#242934] text-[#CBD5E1] transition-colors cursor-pointer"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                Exportar planilha CSV
              </button>
              <button
                type="button"
                onClick={handleDownloadBlocksTxt}
                className={`inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium rounded-md bg-[#151820] hover:bg-[#1E232E] border border-[#242934] text-[#CBD5E1] transition-colors cursor-pointer ${
                  !isBinary && !isStructuredBin ? 'col-span-2' : ''
                }`}
              >
                <FileText className="w-3.5 h-3.5 text-[#60A5FA]" />
                Exportar blocos .txt
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
