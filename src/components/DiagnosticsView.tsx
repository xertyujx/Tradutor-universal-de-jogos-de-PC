import { AlertTriangle, CheckCircle2, Info } from 'lucide-react';
import {
  ENCODING_LABELS,
  formatBytes,
  type FileAnalysis,
  type SupportedEncoding,
} from '../lib/binEngine';

interface DiagnosticsViewProps {
  analysis: FileAnalysis;
  rawData: Uint8Array;
  extractedCount: number;
  translatedCount: number;
  encoding: SupportedEncoding;
  onSelectEncoding: (enc: SupportedEncoding) => void;
}

export function DiagnosticsView({
  analysis,
  rawData,
  extractedCount,
  translatedCount,
  encoding,
  onSelectEncoding,
}: DiagnosticsViewProps) {
  const entropyPct = Math.min(100, Math.round((analysis.entropy / 8) * 100));
  const printablePct = Math.round(analysis.printableRatio * 100);
  const headBytes = rawData.slice(0, Math.min(128, rawData.length));

  const entropyTone =
    analysis.entropy >= 7.55
      ? { color: 'bg-[#DC2626]', text: 'text-[#F87171]' }
      : analysis.entropy >= 6.4
        ? { color: 'bg-[#D97706]', text: 'text-[#FBBF24]' }
        : { color: 'bg-[#16A34A]', text: 'text-[#4ADE80]' };

  return (
    <div className="h-full overflow-auto p-6 md:p-8 bg-[#0F1115]">
      <div className="max-w-5xl mx-auto space-y-8">
        <div>
          <h2 className="text-xl font-semibold text-[#F1F5F9] tracking-tight">
            Diagnóstico do arquivo
          </h2>
          <p className="mt-1.5 text-sm text-[#94A0B2]">
            Leitura feita localmente no seu navegador para verificar se este .bin guarda texto aberto ou comprimido.
          </p>
        </div>

        {analysis.signature.warning && (
          <div className="flex items-start gap-3 p-4 rounded-lg bg-[#D97706]/10 border border-[#D97706]/35">
            <AlertTriangle className="w-5 h-5 text-[#FBBF24] shrink-0 mt-0.5" />
            <div className="text-sm leading-relaxed text-[#FDE68A]">
              <p className="font-medium text-[#FEF3C7]">{analysis.signature.name}</p>
              <p className="mt-1 text-[#FDE68A]/90">{analysis.signature.warning}</p>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-4 gap-px bg-[#242934] border border-[#242934] rounded-lg overflow-hidden">
          <div className="bg-[#151820] p-5">
            <p className="text-xs text-[#94A0B2]">Formato detectado</p>
            <p className="mt-2 text-sm font-semibold text-[#F1F5F9]">
              {analysis.signature.name}
            </p>
          </div>
          <div className="bg-[#151820] p-5">
            <p className="text-xs text-[#94A0B2]">Tamanho</p>
            <p className="mt-2 text-lg font-semibold font-mono tabular-nums text-[#F1F5F9]">
              {formatBytes(analysis.fileSize)}
            </p>
          </div>
          <div className="bg-[#151820] p-5">
            <p className="text-xs text-[#94A0B2]">Bytes imprimíveis</p>
            <p className="mt-2 text-lg font-semibold font-mono tabular-nums text-[#F1F5F9]">
              {printablePct}%
            </p>
          </div>
          <div className="bg-[#151820] p-5">
            <p className="text-xs text-[#94A0B2]">Strings encontradas</p>
            <p className="mt-2 text-lg font-semibold font-mono tabular-nums text-[#F1F5F9]">
              {extractedCount.toLocaleString('pt-BR')}
            </p>
            <p className="mt-0.5 text-xs text-[#94A0B2] tabular-nums">
              {translatedCount.toLocaleString('pt-BR')} traduzidas
            </p>
          </div>
        </div>

        <section className="p-6 rounded-lg bg-[#151820] border border-[#242934] space-y-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-[#F1F5F9]">Entropia dos dados</h3>
              <p className="text-xs text-[#94A0B2] mt-0.5">
                Escala de 0.00 (muito repetitivo) até 8.00 (comprimido ou criptografado)
              </p>
            </div>
            <div className="flex items-center gap-2">
              <span className={`text-lg font-semibold font-mono tabular-nums ${entropyTone.text}`}>
                {analysis.entropy.toFixed(2)}
              </span>
              <span className="text-xs text-[#94A0B2]">· {analysis.entropyLabel}</span>
            </div>
          </div>

          <div className="h-2 w-full bg-[#0F1115] rounded-full overflow-hidden border border-[#242934]">
            <div
              className={`h-full transition-all duration-300 ${entropyTone.color}`}
              style={{ width: `${entropyPct}%` }}
            />
          </div>

          <p className="text-sm text-[#CBD5E1] leading-relaxed">{analysis.entropyAdvice}</p>
        </section>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <section className="p-6 rounded-lg bg-[#151820] border border-[#242934] space-y-4">
            <h3 className="text-sm font-semibold text-[#F1F5F9]">Cabeçalho inicial (128 bytes)</h3>
            <div className="p-4 rounded-md bg-[#0F1115] border border-[#242934] font-mono text-xs leading-6 text-[#CBD5E1] overflow-x-auto tabular-nums">
              {Array.from({ length: Math.ceil(headBytes.length / 16) }).map((_, rowIdx) => {
                const start = rowIdx * 16;
                const slice = headBytes.slice(start, start + 16);
                const hex = Array.from(slice)
                  .map((b) => b.toString(16).toUpperCase().padStart(2, '0'))
                  .join(' ');
                const ascii = Array.from(slice)
                  .map((b) => (b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : '.'))
                  .join('');
                return (
                  <div key={rowIdx} className="flex items-center gap-4 whitespace-pre">
                    <span className="text-[#5B6577]">
                      {start.toString(16).toUpperCase().padStart(4, '0')}
                    </span>
                    <span className="text-[#93C5FD] min-w-[360px]">{hex}</span>
                    <span className="text-[#94A0B2]">{ascii}</span>
                  </div>
                );
              })}
            </div>
            <p className="text-xs text-[#94A0B2]">
              Se o arquivo não tiver textos legíveis, esses primeiros bytes ajudam a identificar qual ferramenta de extração do jogo usar.
            </p>
          </section>

          <section className="p-6 rounded-lg bg-[#151820] border border-[#242934] space-y-4">
            <h3 className="text-sm font-semibold text-[#F1F5F9]">Codificação sugerida</h3>
            <p className="text-sm text-[#94A0B2] leading-relaxed">
              Jogos de PC costumam usar UTF-8, Windows-1252 ou UTF-16 LE. Se os diálogos parecerem cortados ou estranhos, teste trocar abaixo:
            </p>
            <div className="grid grid-cols-2 gap-2">
              {(Object.keys(ENCODING_LABELS) as SupportedEncoding[]).map((enc) => {
                const active = enc === encoding;
                const isSuggested = enc === analysis.detectedEncoding;
                return (
                  <button
                    type="button"
                    key={enc}
                    onClick={() => onSelectEncoding(enc)}
                    className={`flex items-center justify-between px-3 py-2.5 rounded-md text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap ${
                      active
                        ? 'bg-[#2563EB]/15 border-[#3B82F6] text-[#93C5FD]'
                        : 'bg-[#0F1115] border-[#2A303D] text-[#CBD5E1] hover:border-[#3D4657]'
                    }`}
                  >
                    <span className="truncate">{ENCODING_LABELS[enc]}</span>
                    {isSuggested && (
                      <CheckCircle2 className="w-3.5 h-3.5 text-[#4ADE80] shrink-0 ml-2" />
                    )}
                  </button>
                );
              })}
            </div>

            <div className="pt-2 flex items-start gap-2.5 text-xs text-[#94A0B2] leading-relaxed">
              <Info className="w-4 h-4 shrink-0 mt-0.5 text-[#64748B]" />
              <span>
                Dica de segurança: sempre mantenha uma cópia do .bin original antes de substituir na pasta do jogo. O modo padrão preenche bytes sobressalentes com 0x00 para não quebrar ponteiros.
              </span>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
