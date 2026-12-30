import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Loader2,
  ShieldCheck,
  Sparkles,
  Wand2,
  X,
} from 'lucide-react';
import {
  ENCODING_LABELS,
  encodeString,
  findMissingPlaceholders,
} from '../lib/binEngine';
import type { StructuredEntry } from '../lib/universalEngine';
import {
  analyzePhraseSafety,
  buildOfflineAdaptations,
  findBrokenTags,
  type AdaptationOption,
} from '../lib/phraseAdapter';
import {
  UI_STRINGS,
  type TargetLanguageOption,
  type UiLang,
} from '../lib/i18n';

interface AdaptPhraseModalProps {
  entry: StructuredEntry;
  stripAccents: boolean;
  isStructuredBin: boolean;
  gameContext: string;
  targetLang: TargetLanguageOption;
  uiLang: UiLang;
  onApply: (id: string, newText: string) => void;
  onClose: () => void;
}

const CLIENT_ADAPT_CACHE_MAX = 200;
const clientAdaptCache = new Map<string, AdaptationOption[]>();

function setClientAdaptCache(key: string, value: AdaptationOption[]): void {
  if (clientAdaptCache.size >= CLIENT_ADAPT_CACHE_MAX) {
    const oldest = clientAdaptCache.keys().next().value;
    if (oldest !== undefined) clientAdaptCache.delete(oldest);
  }
  clientAdaptCache.set(key, value);
}

export function AdaptPhraseModal({
  entry,
  stripAccents,
  isStructuredBin,
  gameContext,
  targetLang,
  uiLang,
  onApply,
  onClose,
}: AdaptPhraseModalProps) {
  const t = UI_STRINGS[uiLang];
  const cacheKey = useMemo(
    () =>
      JSON.stringify([
        entry.original,
        entry.translation,
        entry.byteLength,
        entry.encoding,
        stripAccents,
        isStructuredBin,
        targetLang.code,
        gameContext,
      ]),
    [entry.original, entry.translation, entry.byteLength, entry.encoding, stripAccents, isStructuredBin, targetLang.code, gameContext]
  );

  const [aiOptions, setAiOptions] = useState<AdaptationOption[]>(
    () => clientAdaptCache.get(cacheKey) ?? []
  );
  const [isLoadingAi, setIsLoadingAi] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [cooldownSec, setCooldownSec] = useState(0);
  const cooldownTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (cooldownTimerRef.current !== null) {
        window.clearInterval(cooldownTimerRef.current);
      }
    };
  }, []);

  const safety = useMemo(
    () =>
      analyzePhraseSafety(
        entry.original,
        entry.translation,
        entry.encoding,
        entry.byteLength,
        stripAccents,
        isStructuredBin
      ),
    [entry.original, entry.translation, entry.encoding, entry.byteLength, stripAccents, isStructuredBin]
  );

  const offlineOptions = useMemo(
    () =>
      buildOfflineAdaptations(
        entry.original,
        entry.translation,
        entry.byteLength,
        entry.encoding,
        stripAccents,
        isStructuredBin,
        targetLang.code
      ),
    [entry.original, entry.translation, entry.byteLength, entry.encoding, stripAccents, isStructuredBin, targetLang.code]
  );

  const offlineHasFit = useMemo(
    () => isStructuredBin || offlineOptions.some((o) => o.fitsLimit),
    [isStructuredBin, offlineOptions]
  );

  const startCooldown = (seconds: number) => {
    if (cooldownTimerRef.current !== null) {
      window.clearInterval(cooldownTimerRef.current);
    }
    setCooldownSec(seconds);
    cooldownTimerRef.current = window.setInterval(() => {
      setCooldownSec((prev) => {
        if (prev <= 1) {
          if (cooldownTimerRef.current !== null) {
            window.clearInterval(cooldownTimerRef.current);
            cooldownTimerRef.current = null;
          }
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
  };

  const handleGenerateAi = async () => {
    if (isLoadingAi || cooldownSec > 0) return;

    const cached = clientAdaptCache.get(cacheKey);
    if (cached && cached.length > 0) {
      setAiOptions(cached);
      setAiError(null);
      return;
    }

    setIsLoadingAi(true);
    setAiError(null);
    try {
      const res = await fetch('/api/adapt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          original: entry.original,
          translation: entry.translation,
          maxBytes: entry.byteLength,
          encoding: entry.encoding,
          stripAccents,
          gameContext,
          isStructuredBin,
          targetLang: targetLang.aiName,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (res.status === 429) {
          startCooldown(data?.isDailyQuota ? 60 : 15);
        }
        setAiError(data?.error || 'Não foi possível gerar sugestões com IA.');
        return;
      }
      const list = Array.isArray(data?.options) ? data.options : [];
      const mapped: AdaptationOption[] = list
        .map(
          (o: { label: string; description?: string; text: string }, idx: number) => {
            const bytes = encodeString(o.text, entry.encoding, stripAccents).bytes.length;
            return {
              id: `ai-${idx}`,
              label: o.label,
              description: o.description || 'Versão adaptada pela IA preservando o sentido.',
              text: o.text,
              source: 'ai' as const,
              bytes,
              fitsLimit: isStructuredBin ? true : bytes <= entry.byteLength,
              missingTokens: findMissingPlaceholders(entry.original, o.text),
              brokenTags: findBrokenTags(o.text),
            };
          }
        )
        .sort((a: AdaptationOption, b: AdaptationOption) => {
          if (a.fitsLimit !== b.fitsLimit) return a.fitsLimit ? -1 : 1;
          return a.bytes - b.bytes;
        });
      setAiOptions(mapped);
      if (mapped.length > 0) setClientAdaptCache(cacheKey, mapped);
    } catch {
      setAiError('Erro de conexão ao gerar opções com IA. Use as opções offline gratuitas acima.');
    } finally {
      setIsLoadingAi(false);
    }
  };

  const renderOptionCard = (opt: AdaptationOption) => {
    const isSafe = opt.missingTokens.length === 0 && opt.brokenTags.length === 0;
    const delta = opt.bytes - entry.byteLength;
    return (
      <div
        key={opt.id}
        className={`rounded-md bg-[#0F1115] border p-3.5 space-y-2 ${
          !isStructuredBin && opt.fitsLimit
            ? 'border-[#16A34A]/40'
            : 'border-[#262C38]'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-xs font-semibold text-[#F1F5F9]">{opt.label}</span>
            <span className="text-[11px] font-mono text-[#6B768A]">
              {opt.source === 'ai' ? 'IA' : 'Offline grátis'}
            </span>
          </div>
          <div className="flex items-center gap-2 text-[11px] font-mono tabular-nums">
            <span
              className={
                isStructuredBin
                  ? 'text-[#94A0B2]'
                  : opt.fitsLimit
                    ? 'text-[#4ADE80]'
                    : 'text-[#FBBF24]'
              }
            >
              {isStructuredBin
                ? `${opt.bytes} B`
                : `${opt.bytes}/${entry.byteLength} B (${delta > 0 ? `+${delta}` : delta}) · ${
                    opt.fitsLimit ? 'Coube' : 'Acima'
                  }`}
            </span>
            {isSafe ? (
              <span className="inline-flex items-center gap-1 text-[#4ADE80]">
                <ShieldCheck className="w-3.5 h-3.5" />
                OK
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-[#FBBF24]">
                <AlertTriangle className="w-3.5 h-3.5" />
                Checar tags
              </span>
            )}
          </div>
        </div>

        <p className="text-[11px] text-[#94A0B2]">{opt.description}</p>
        <p className="text-[13px] leading-relaxed text-[#E2E8F0] whitespace-pre-wrap break-words bg-[#151820] border border-[#202531] rounded px-2.5 py-2">
          {opt.text}
        </p>

        {!isSafe && (
          <p className="text-[11px] text-[#FBBF24]">
            {opt.missingTokens.length > 0 && `Falta: ${opt.missingTokens.join(', ')}. `}
            {opt.brokenTags.length > 0 && opt.brokenTags.join(' · ')}
          </p>
        )}

        <div className="flex justify-end pt-1">
          <button
            type="button"
            onClick={() => {
              onApply(entry.id, opt.text);
              onClose();
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] text-white transition-colors cursor-pointer"
          >
            <Check className="w-3.5 h-3.5" />
            {t.adaptApplyBtn}
          </button>
        </div>
      </div>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="adapt-modal-title"
    >
      <div className="w-full max-w-2xl rounded-lg bg-[#151820] border border-[#2A303D] overflow-hidden shadow-2xl max-h-[92vh] flex flex-col">
        <div className="flex items-center justify-between px-6 py-4 border-b border-[#242934] shrink-0">
          <div className="flex items-center gap-2.5">
            <Wand2 className="w-4 h-4 text-[#60A5FA]" />
            <div>
              <h2 id="adapt-modal-title" className="text-base font-semibold text-[#F1F5F9]">
                {t.adaptTitle}
              </h2>
              <p className="text-xs text-[#94A0B2] mt-0.5 font-mono">
                {entry.keyLabel || `Offset ${entry.offset}`} · {ENCODING_LABELS[entry.encoding]} · {targetLang.label}
                {isStructuredBin ? '' : ` · ${entry.byteLength} B`}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-md text-[#94A0B2] hover:text-white hover:bg-[#222733] transition-colors cursor-pointer"
            aria-label={t.adaptCloseAria}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-5 overflow-y-auto">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div className="rounded-md bg-[#0F1115] border border-[#242934] p-3">
              <p className="text-[#94A0B2] mb-1">{t.colOriginal}</p>
              <p className="text-[#E2E8F0] whitespace-pre-wrap break-words leading-relaxed">
                {entry.original}
              </p>
            </div>
            <div className="rounded-md bg-[#0F1115] border border-[#242934] p-3">
              <p className="text-[#94A0B2] mb-1">{t.colTranslation}</p>
              <p className="text-[#F1F5F9] whitespace-pre-wrap break-words leading-relaxed">
                {entry.translation.trim() || '—'}
              </p>
            </div>
          </div>

          {(safety.missingTokens.length > 0 ||
            safety.brokenTags.length > 0 ||
            safety.hasWidthWarning ||
            safety.hasLineBreakMismatch ||
            safety.unmappable ||
            (!isStructuredBin && safety.byteDiff > 0)) && (
            <div className="rounded-md bg-[#D97706]/10 border border-[#D97706]/30 p-3 text-xs text-[#FDE68A] space-y-1">
              <div className="flex items-center gap-1.5 font-medium text-[#FBBF24]">
                <AlertTriangle className="w-3.5 h-3.5" />
                Pontos de atenção detectados
              </div>
              {safety.missingTokens.length > 0 && (
                <p>• Falta token/tag do original: {safety.missingTokens.join(', ')}</p>
              )}
              {safety.brokenTags.map((b) => (
                <p key={b}>• {b}</p>
              ))}
              {!isStructuredBin && safety.byteDiff > 0 && (
                <p>• Passou +{safety.byteDiff} bytes do tamanho original ({safety.byteUsed}/{entry.byteLength} B).</p>
              )}
              {safety.hasWidthWarning && (
                <p>
                  • Largura maior que o original ({safety.transMaxLineLen} chars vs {safety.origMaxLineLen} chars na maior linha) — pode vazar da caixa de diálogo.
                </p>
              )}
              {safety.hasLineBreakMismatch && (
                <p>
                  • Quantidade de quebras de linha diferente ({safety.transLineCount} vs {safety.origLineCount} no original).
                </p>
              )}
              {safety.unmappable && (
                <p>• Existem caracteres fora da codificação {ENCODING_LABELS[entry.encoding]}.</p>
              )}
            </div>
          )}

          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-[#94A0B2]">
                {t.adaptOfflineHeader}
              </h3>
              {!isStructuredBin && (
                <span
                  className={`text-[11px] font-mono ${
                    offlineHasFit ? 'text-[#4ADE80]' : 'text-[#FBBF24]'
                  }`}
                >
                  {offlineHasFit ? 'Opção no limite disponível' : 'Nenhuma coube sem cortar tags'}
                </span>
              )}
            </div>
            <div className="space-y-2.5">{offlineOptions.map(renderOptionCard)}</div>
          </div>

          <div className="space-y-2.5 pt-2 border-t border-[#242934]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-[#94A0B2]">
                {t.adaptAiHeader}
              </h3>
              <button
                type="button"
                disabled={isLoadingAi || cooldownSec > 0}
                onClick={handleGenerateAi}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-[#1E232E] hover:bg-[#272D3B] border border-[#2A303D] text-[#E8ECF1] disabled:opacity-45 cursor-pointer"
              >
                {isLoadingAi ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Sparkles className="w-3.5 h-3.5 text-[#60A5FA]" />
                )}
                {isLoadingAi
                  ? '...'
                  : cooldownSec > 0
                    ? `Aguarde ${cooldownSec}s`
                    : t.adaptGenerateBtn}
              </button>
            </div>

            {aiError && (
              <p className="text-xs text-[#FCA5A5] bg-[#DC2626]/10 border border-[#DC2626]/30 rounded-md px-3 py-2">
                {aiError}
              </p>
            )}

            {aiOptions.length > 0 ? (
              <div className="space-y-2.5">{aiOptions.map(renderOptionCard)}</div>
            ) : (
              !isLoadingAi && (
                <p className="text-xs text-[#6B768A]">
                  Clique no botão acima apenas quando quiser 3 versões reescritas pela IA (Natural, Curta e Compacta) mantendo o sentido original.
                </p>
              )
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
