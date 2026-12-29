import { useMemo, useState, useEffect } from 'react';
import { ChevronLeft, ChevronRight, CornerDownLeft } from 'lucide-react';
import { formatHexOffset, type ExtractedString } from '../lib/binEngine';

interface HexViewerProps {
  data: Uint8Array;
  highlightString: ExtractedString | null;
  jumpOffset: number | null;
  canTogglePatched?: boolean;
  showPatched?: boolean;
  onTogglePatched?: (patched: boolean) => void;
}

const BYTES_PER_ROW = 16;
const ROWS_PER_PAGE = 32;
const BYTES_PER_PAGE = BYTES_PER_ROW * ROWS_PER_PAGE;

export function HexViewer({
  data,
  highlightString,
  jumpOffset,
  canTogglePatched = false,
  showPatched = false,
  onTogglePatched,
}: HexViewerProps) {
  const totalPages = Math.max(1, Math.ceil(data.length / BYTES_PER_PAGE));
  const [page, setPage] = useState(0);
  const [offsetInput, setOffsetInput] = useState('');
  const [selectedByte, setSelectedByte] = useState<number | null>(null);

  useEffect(() => {
    if (jumpOffset !== null && jumpOffset >= 0 && jumpOffset < data.length) {
      const targetPage = Math.floor(jumpOffset / BYTES_PER_PAGE);
      setPage(targetPage);
      setSelectedByte(jumpOffset);
      setOffsetInput(formatHexOffset(jumpOffset, 6));
    }
  }, [jumpOffset, data.length]);

  const pageStart = page * BYTES_PER_PAGE;
  const pageEnd = Math.min(data.length, pageStart + BYTES_PER_PAGE);

  const rows = useMemo(() => {
    const list: { offset: number; bytes: number[] }[] = [];
    for (let off = pageStart; off < pageEnd; off += BYTES_PER_ROW) {
      const rowBytes: number[] = [];
      const rowEnd = Math.min(pageEnd, off + BYTES_PER_ROW);
      for (let i = off; i < rowEnd; i++) {
        rowBytes.push(data[i]);
      }
      list.push({ offset: off, bytes: rowBytes });
    }
    return list;
  }, [data, pageStart, pageEnd]);

  const handleJump = (e: React.FormEvent) => {
    e.preventDefault();
    const raw = offsetInput.trim().toLowerCase();
    if (!raw) return;
    const parsed = raw.startsWith('0x') ? parseInt(raw, 16) : /^[a-f0-9]+$/.test(raw) ? parseInt(raw, 16) : parseInt(raw, 10);
    if (!Number.isFinite(parsed) || parsed < 0) return;
    const clamped = Math.min(Math.max(0, parsed), Math.max(0, data.length - 1));
    setPage(Math.floor(clamped / BYTES_PER_PAGE));
    setSelectedByte(clamped);
  };

  const getByteState = (absOffset: number) => {
    if (highlightString) {
      const start = highlightString.offset;
      const end = start + highlightString.byteLength;
      const termEnd = end + highlightString.terminatorLength;
      if (absOffset >= start && absOffset < end) return 'string';
      if (absOffset >= end && absOffset < termEnd) return 'terminator';
    }
    if (selectedByte === absOffset) return 'selected';
    return 'none';
  };

  const inspectedValue =
    selectedByte !== null && selectedByte < data.length ? data[selectedByte] : null;

  return (
    <div className="flex flex-col h-full">
      <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-3 border-b border-[#242934] bg-[#13161D]">
        <div className="flex flex-wrap items-center gap-3">
          <form onSubmit={handleJump} className="flex items-center gap-2">
            <label htmlFor="hex-jump-input" className="text-xs text-[#94A0B2] whitespace-nowrap">
              Ir para offset
            </label>
            <input
              id="hex-jump-input"
              type="text"
              value={offsetInput}
              onChange={(e) => setOffsetInput(e.target.value)}
              placeholder="ex: 0x0040"
              className="w-32 px-2.5 py-1.5 text-xs font-mono tabular-nums bg-[#0F1115] border border-[#2A303D] rounded-md text-[#E8ECF1] placeholder:text-[#5B6577] focus:border-[#3B82F6] outline-none"
            />
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#1E232E] hover:bg-[#272D3B] text-[#E8ECF1] border border-[#2A303D] rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <CornerDownLeft className="w-3.5 h-3.5" />
              Ir
            </button>
          </form>

          {canTogglePatched && onTogglePatched && (
            <div className="flex items-center p-0.5 bg-[#0F1115] border border-[#2A303D] rounded-md">
              <button
                type="button"
                onClick={() => onTogglePatched(false)}
                className={`px-2.5 py-1 text-xs rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  !showPatched ? 'bg-[#252B38] text-[#F8FAFC] font-medium' : 'text-[#94A0B2] hover:text-[#E8ECF1]'
                }`}
              >
                Original
              </button>
              <button
                type="button"
                onClick={() => onTogglePatched(true)}
                className={`px-2.5 py-1 text-xs rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  showPatched ? 'bg-[#2563EB] text-white font-medium' : 'text-[#94A0B2] hover:text-[#E8ECF1]'
                }`}
              >
                Com tradução
              </button>
            </div>
          )}
        </div>

        <div className="flex items-center gap-4 text-xs text-[#94A0B2]">
          {highlightString && (
            <div className="hidden sm:flex items-center gap-2 font-mono tabular-nums">
              <span className="text-[#60A5FA]">
                Selecionada: {formatHexOffset(highlightString.offset, 6)} ({highlightString.byteLength} B)
              </span>
              <span aria-hidden="true">·</span>
              <span className="text-[#F59E0B]">Terminador</span>
            </div>
          )}

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setPage((p) => Math.max(0, p - 1))}
              disabled={page === 0}
              className="p-1.5 rounded-md border border-[#2A303D] bg-[#1A1E27] hover:bg-[#232936] disabled:opacity-35 disabled:cursor-not-allowed transition-colors cursor-pointer"
              aria-label="Página anterior"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <span className="font-mono tabular-nums min-w-[96px] text-center text-[#CBD5E1]">
              {page + 1} / {totalPages}
            </span>
            <button
              type="button"
              onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
              disabled={page >= totalPages - 1}
              className="p-1.5 rounded-md border border-[#2A303D] bg-[#1A1E27] hover:bg-[#232936] disabled:opacity-35 disabled:cursor-not-allowed transition-colors cursor-pointer"
              aria-label="Próxima página"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      <div className="flex-1 overflow-auto p-5 bg-[#0F1115]">
        <div className="min-w-[700px] font-mono text-[13px] leading-6 tabular-nums">
          <div className="grid grid-cols-[100px_1fr_180px] gap-6 pb-2 mb-2 border-b border-[#242934] text-xs text-[#6B768A] select-none">
            <span>Offset</span>
            <div className="grid grid-cols-16 gap-x-1.5 text-center">
              {Array.from({ length: 16 }).map((_, idx) => (
                <span key={idx}>{idx.toString(16).toUpperCase().padStart(2, '0')}</span>
              ))}
            </div>
            <span>ASCII</span>
          </div>

          {rows.map((row) => (
            <div
              key={row.offset}
              className="grid grid-cols-[100px_1fr_180px] gap-6 py-0.5 hover:bg-[#161922] rounded transition-colors"
            >
              <span className="text-[#6B768A] select-none pl-1">
                {row.offset.toString(16).toUpperCase().padStart(8, '0')}
              </span>

              <div className="grid grid-cols-16 gap-x-1.5 text-center">
                {row.bytes.map((b, col) => {
                  const abs = row.offset + col;
                  const state = getByteState(abs);
                  const isZero = b === 0;
                  let cls = isZero ? 'text-[#4B5565]' : 'text-[#CBD5E1]';
                  if (state === 'string') cls = 'bg-[#2563EB]/25 text-[#93C5FD] font-medium rounded-sm';
                  else if (state === 'terminator') cls = 'bg-[#D97706]/25 text-[#FCD34D] rounded-sm';
                  else if (state === 'selected') cls = 'bg-[#3B82F6] text-white rounded-sm';

                  return (
                    <button
                      type="button"
                      key={col}
                      onClick={() => setSelectedByte(abs)}
                      className={`cursor-pointer hover:bg-[#2A3140] rounded-sm transition-colors ${cls}`}
                    >
                      {b.toString(16).toUpperCase().padStart(2, '0')}
                    </button>
                  );
                })}
              </div>

              <div className="tracking-[0.06em] whitespace-pre overflow-hidden">
                {row.bytes.map((b, col) => {
                  const abs = row.offset + col;
                  const state = getByteState(abs);
                  const ch = b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : '.';
                  let cls = ch === '.' ? 'text-[#444D5D]' : 'text-[#94A0B2]';
                  if (state === 'string') cls = 'bg-[#2563EB]/25 text-[#DBEAFE]';
                  else if (state === 'terminator') cls = 'bg-[#D97706]/25 text-[#FDE68A]';
                  else if (state === 'selected') cls = 'bg-[#3B82F6] text-white';
                  return (
                    <span
                      key={col}
                      onClick={() => setSelectedByte(abs)}
                      className={`cursor-pointer ${cls}`}
                    >
                      {ch}
                    </span>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-2.5 border-t border-[#242934] bg-[#13161D] text-xs font-mono tabular-nums text-[#94A0B2]">
        <div className="flex items-center gap-3">
          <span>
            Faixa: {formatHexOffset(pageStart, 6)} – {formatHexOffset(Math.max(pageStart, pageEnd - 1), 6)}
          </span>
          <span aria-hidden="true">·</span>
          <span>Total: {data.length.toLocaleString('pt-BR')} bytes</span>
        </div>

        {selectedByte !== null && inspectedValue !== null && (
          <div className="flex items-center gap-3 text-[#CBD5E1]">
            <span>Offset {formatHexOffset(selectedByte, 6)}</span>
            <span aria-hidden="true">·</span>
            <span>Hex 0x{inspectedValue.toString(16).toUpperCase().padStart(2, '0')}</span>
            <span aria-hidden="true">·</span>
            <span>Dec {inspectedValue}</span>
            <span aria-hidden="true">·</span>
            <span>Bin {inspectedValue.toString(2).padStart(8, '0')}</span>
          </div>
        )}
      </div>
    </div>
  );
}
