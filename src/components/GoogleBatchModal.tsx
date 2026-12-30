import { useMemo, useRef, useState } from 'react';
import { Check, Copy, Download, ExternalLink, Upload, X } from 'lucide-react';
import type { CommunityGlossaryTerm } from '../lib/communityStore';
import type { StructuredEntry } from '../lib/universalEngine';
import {
  buildWebTranslateChunks,
  maskProtectedTokens,
  parseIndexedGoogleOutput,
  restoreProtectedTokens,
} from '../lib/externalTranslate';

interface GoogleBatchModalProps {
  fileName: string;
  strings: StructuredEntry[];
  glossary: CommunityGlossaryTerm[];
  targetLangCode?: string;
  targetLangLabel?: string;
  onApplyBatch: (updates: Map<string, string>) => void;
  onClose: () => void;
}

export function GoogleBatchModal({
  fileName,
  strings,
  glossary,
  targetLangCode = 'pt',
  targetLangLabel,
  onApplyBatch,
  onClose,
}: GoogleBatchModalProps) {
  const txtInputRef = useRef<HTMLInputElement>(null);
  const [onlyPending, setOnlyPending] = useState(true);
  const [chunkIndex, setChunkIndex] = useState(0);
  const [pastedText, setPastedText] = useState('');
  const [copied, setCopied] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // Deduplicate by original text so repeated lines translate once and fill all matches at once
  const groupedSource = useMemo(() => {
    const base = onlyPending ? strings.filter((s) => !s.translation.trim()) : strings;
    const byOrig = new Map<string, StructuredEntry[]>();
    for (const s of base) {
      const list = byOrig.get(s.original);
      if (list) list.push(s);
      else byOrig.set(s.original, [s]);
    }
    const representatives = Array.from(byOrig.values()).map((g) => g[0]);
    return { baseCount: base.length, byOrig, representatives };
  }, [strings, onlyPending]);

  const chunks = useMemo(
    () => buildWebTranslateChunks(groupedSource.representatives, glossary, 4200),
    [groupedSource.representatives, glossary]
  );

  const safeIdx = Math.min(chunkIndex, Math.max(0, chunks.length - 1));
  const activeChunk = chunks[safeIdx];

  const handleCopyChunk = async () => {
    if (!activeChunk) return;
    try {
      await navigator.clipboard.writeText(activeChunk.formattedText);
      setCopied(true);
      setFeedback(null);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setFeedback({
        kind: 'err',
        text: 'Não foi possível copiar automaticamente. Selecione o texto no campo acima e copie (Ctrl+C).',
      });
    }
  };

  const handleApplyPasted = () => {
    if (!activeChunk) return;
    if (!pastedText.trim()) {
      setFeedback({ kind: 'err', text: 'Cole primeiro o texto traduzido pelo Google Tradutor.' });
      return;
    }

    const parsed = parseIndexedGoogleOutput(pastedText, activeChunk.entries.length);
    if (parsed.size === 0) {
      setFeedback({
        kind: 'err',
        text: 'Não encontrei os marcadores [[0]], [[1]]... no texto colado. Copie o bloco inteiro do site do Google Tradutor.',
      });
      return;
    }

    const updates = new Map<string, string>();
    let matchedReps = 0;

    for (let i = 0; i < activeChunk.entries.length; i++) {
      const translatedLine = parsed.get(i);
      if (translatedLine === undefined) continue;
      matchedReps++;
      const rep = activeChunk.entries[i];
      const restored = restoreProtectedTokens(
        translatedLine,
        activeChunk.maskedList[i].tokens
      ).trim();
      const group = groupedSource.byOrig.get(rep.original) || [rep];
      for (const member of group) {
        updates.set(member.id, restored);
      }
    }

    if (updates.size === 0) {
      setFeedback({ kind: 'err', text: 'Nenhuma linha correspondente foi encontrada.' });
      return;
    }

    onApplyBatch(updates);
    setPastedText('');
    setFeedback({
      kind: 'ok',
      text: `${updates.size.toLocaleString('pt-BR')} frases preenchidas (${matchedReps} únicas neste bloco).`,
    });

    if (onlyPending) {
      setChunkIndex(0);
    } else if (safeIdx + 1 < chunks.length) {
      setChunkIndex(safeIdx + 1);
    }
  };

  const handleDownloadTxt = () => {
    if (groupedSource.representatives.length === 0) return;
    const lines = groupedSource.representatives.map((entry, idx) => {
      const masked = maskProtectedTokens(entry.original, glossary);
      return `[[${idx}]] ${masked.masked}`;
    });
    const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const base = fileName.replace(/\.[^.]+$/, '');
    a.href = url;
    a.download = `${base}_para_google_tradutor.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    setFeedback({
      kind: 'ok',
      text: 'Arquivo .txt baixado. Envie na aba "Documentos" do Google Tradutor e depois importe o arquivo traduzido aqui.',
    });
  };

  const handleImportTxt = async (file: File | null | undefined) => {
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseIndexedGoogleOutput(text, groupedSource.representatives.length);
      if (parsed.size === 0) {
        setFeedback({
          kind: 'err',
          text: 'O arquivo .txt não contém os marcadores [[0]], [[1]]... esperados.',
        });
        return;
      }

      const updates = new Map<string, string>();
      for (let i = 0; i < groupedSource.representatives.length; i++) {
        const line = parsed.get(i);
        if (line === undefined) continue;
        const rep = groupedSource.representatives[i];
        const masked = maskProtectedTokens(rep.original, glossary);
        const restored = restoreProtectedTokens(line, masked.tokens).trim();
        const group = groupedSource.byOrig.get(rep.original) || [rep];
        for (const member of group) {
          updates.set(member.id, restored);
        }
      }

      if (updates.size === 0) {
        setFeedback({ kind: 'err', text: 'Nenhuma tradução válida encontrada no .txt.' });
        return;
      }

      onApplyBatch(updates);
      setFeedback({
        kind: 'ok',
        text: `${updates.size.toLocaleString('pt-BR')} frases importadas do arquivo traduzido!`,
      });
    } catch {
      setFeedback({ kind: 'err', text: 'Não foi possível ler o arquivo .txt selecionado.' });
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl max-h-[90vh] flex flex-col rounded-lg border border-[#2A303D] bg-[#151820] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <input
          ref={txtInputRef}
          type="file"
          accept=".txt"
          className="hidden"
          onChange={(e) => {
            handleImportTxt(e.target.files?.[0]);
            e.target.value = '';
          }}
        />

        <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-[#242934]">
          <div>
            <h2 className="text-sm font-semibold text-[#F8FAFC]">
              Google Tradutor Web (sem cota de API)
            </h2>
            <p className="mt-0.5 text-xs text-[#94A0B2]">
              Mantém variáveis ({`{0}`}, %s, \n) e glossário protegidos enquanto você traduz no site oficial.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-[#94A0B2] hover:text-white cursor-pointer"
            aria-label="Fechar"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-auto px-5 py-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
            <label className="flex items-center gap-2 text-[#CBD5E1] cursor-pointer">
              <input
                type="checkbox"
                checked={onlyPending}
                onChange={(e) => {
                  setOnlyPending(e.target.checked);
                  setChunkIndex(0);
                }}
                className="accent-[#2563EB] cursor-pointer"
              />
              Somente pendentes ({groupedSource.baseCount.toLocaleString('pt-BR')} ·{' '}
              {groupedSource.representatives.length.toLocaleString('pt-BR')} únicas)
            </label>

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={groupedSource.representatives.length === 0}
                onClick={handleDownloadTxt}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-[#2A303D] bg-[#1A1E27] hover:bg-[#232936] text-[#CBD5E1] disabled:opacity-40 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                Baixar .txt
              </button>
              <button
                type="button"
                disabled={groupedSource.representatives.length === 0}
                onClick={() => txtInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-[#2A303D] bg-[#1A1E27] hover:bg-[#232936] text-[#CBD5E1] disabled:opacity-40 cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" />
                Importar .txt
              </button>
            </div>
          </div>

          {feedback && (
            <div
              className={`px-3.5 py-2 rounded-md text-xs border ${
                feedback.kind === 'ok'
                  ? 'bg-[#16A34A]/10 border-[#16A34A]/30 text-[#86EFAC]'
                  : 'bg-[#DC2626]/10 border-[#DC2626]/30 text-[#FCA5A5]'
              }`}
            >
              {feedback.text}
            </div>
          )}

          {chunks.length === 0 ? (
            <div className="py-10 text-center text-xs text-[#94A0B2]">
              Todas as strings já estão traduzidas! Desmarque &ldquo;Somente pendentes&rdquo; se quiser retraduzir.
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#94A0B2]">
                <span>
                  Bloco <strong className="text-[#F8FAFC]">{safeIdx + 1}</strong> de{' '}
                  <strong className="text-[#F8FAFC]">{chunks.length}</strong> ({activeChunk.entries.length}{' '}
                  frases únicas · {activeChunk.formattedText.length.toLocaleString('pt-BR')} chars)
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={safeIdx === 0}
                    onClick={() => setChunkIndex((i) => Math.max(0, i - 1))}
                    className="px-2 py-1 rounded border border-[#2A303D] bg-[#1A1E27] hover:bg-[#232936] disabled:opacity-35 cursor-pointer"
                  >
                    Anterior
                  </button>
                  <button
                    type="button"
                    disabled={safeIdx >= chunks.length - 1}
                    onClick={() => setChunkIndex((i) => Math.min(chunks.length - 1, i + 1))}
                    className="px-2 py-1 rounded border border-[#2A303D] bg-[#1A1E27] hover:bg-[#232936] disabled:opacity-35 cursor-pointer"
                  >
                    Próximo
                  </button>
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-[#E2E8F0]">
                    1. Copie este bloco
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleCopyChunk}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] text-white cursor-pointer"
                    >
                      {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      {copied ? 'Copiado!' : 'Copiar bloco'}
                    </button>
                    <a
                      href={`https://translate.google.com/?sl=auto&tl=${encodeURIComponent(targetLangCode)}&op=translate`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md border border-[#2A303D] bg-[#1E232E] hover:bg-[#272D3B] text-[#E8ECF1]"
                    >
                      {targetLangLabel ? `Google Tradutor (${targetLangLabel})` : 'Abrir Google Tradutor'}
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>
                </div>
                <textarea
                  readOnly
                  rows={5}
                  value={activeChunk.formattedText}
                  onFocus={(e) => e.currentTarget.select()}
                  className="w-full px-3 py-2 text-xs font-mono rounded-md bg-[#0F1115] border border-[#262C38] text-[#CBD5E1] outline-none resize-y"
                />
              </div>

              <div className="space-y-2">
                <span className="block text-xs font-medium text-[#E2E8F0]">
                  2. Cole aqui o resultado traduzido pelo Google Tradutor
                </span>
                <textarea
                  rows={6}
                  value={pastedText}
                  onChange={(e) => setPastedText(e.target.value)}
                  placeholder="[[0]] Novo Jogo&#10;[[1]] Continuar&#10;..."
                  className="w-full px-3 py-2 text-xs font-mono rounded-md bg-[#0F1115] border border-[#262C38] focus:border-[#3B82F6] text-[#F1F5F9] placeholder:text-[#4F5869] outline-none resize-y"
                />
              </div>
            </>
          )}
        </div>

        <div className="flex items-center justify-end gap-2.5 px-5 py-3.5 border-t border-[#242934] bg-[#13161D]">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 text-xs font-medium rounded-md border border-[#2A303D] bg-[#1A1E27] hover:bg-[#232936] text-[#CBD5E1] cursor-pointer"
          >
            Fechar
          </button>
          {chunks.length > 0 && (
            <button
              type="button"
              onClick={handleApplyPasted}
              disabled={!pastedText.trim()}
              className="px-3.5 py-1.5 text-xs font-medium rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-40 text-white cursor-pointer"
            >
              Aplicar traduções
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
