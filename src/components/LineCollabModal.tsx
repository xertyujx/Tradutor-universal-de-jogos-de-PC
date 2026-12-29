import { useMemo, useState } from 'react';
import { Check, MessageSquare, ThumbsUp, Trash2, X } from 'lucide-react';
import { encodeString } from '../lib/binEngine';
import type { StructuredEntry } from '../lib/universalEngine';
import {
  REVIEW_STATUS_LABELS,
  ensureCollabMeta,
  makeId,
  type CommunityGlossaryTerm,
  type LineCollabMeta,
  type ReviewStatus,
  type TranslationMemoryEntry,
} from '../lib/communityStore';

interface LineCollabModalProps {
  entry: StructuredEntry;
  meta: LineCollabMeta | undefined;
  authorName: string;
  stripAccents: boolean;
  glossary: CommunityGlossaryTerm[];
  memoryEntry?: TranslationMemoryEntry;
  onUpdateMeta: (id: string, next: LineCollabMeta) => void;
  onApplyTranslation: (id: string, text: string, author?: string) => void;
  onClose: () => void;
}

const STATUS_OPTIONS: ReviewStatus[] = ['pending', 'translated', 'reviewed', 'approved'];

export function LineCollabModal({
  entry,
  meta,
  authorName,
  stripAccents,
  glossary,
  memoryEntry,
  onUpdateMeta,
  onApplyTranslation,
  onClose,
}: LineCollabModalProps) {
  const [suggestionText, setSuggestionText] = useState(entry.translation || '');
  const [commentText, setCommentText] = useState('');

  const activeAuthor = authorName.trim() || 'Anônimo';
  const current = ensureCollabMeta(meta, entry.translation.trim().length > 0);

  const glossaryMatches = useMemo(() => {
    const lower = entry.original.toLowerCase();
    return glossary.filter((g) => lower.includes(g.source.toLowerCase()));
  }, [entry.original, glossary]);

  const sortedSuggestions = useMemo(
    () => [...current.suggestions].sort((a, b) => b.votes - a.votes || b.createdAt - a.createdAt),
    [current.suggestions]
  );

  const handleSetStatus = (status: ReviewStatus) => {
    onUpdateMeta(entry.id, {
      ...current,
      status,
      author: current.author || activeAuthor,
      updatedAt: Date.now(),
    });
  };

  const handleAddSuggestion = () => {
    const text = suggestionText.trim();
    if (!text) return;
    onUpdateMeta(entry.id, {
      ...current,
      suggestions: [
        {
          id: makeId('sug'),
          author: activeAuthor,
          text,
          votes: 1,
          voters: [activeAuthor],
          createdAt: Date.now(),
        },
        ...current.suggestions,
      ],
      updatedAt: Date.now(),
    });
    setSuggestionText('');
  };

  const handleToggleVote = (sugId: string) => {
    onUpdateMeta(entry.id, {
      ...current,
      suggestions: current.suggestions.map((s) => {
        if (s.id !== sugId) return s;
        const hasVoted = s.voters.includes(activeAuthor);
        const voters = hasVoted
          ? s.voters.filter((v) => v !== activeAuthor)
          : [...s.voters, activeAuthor];
        return { ...s, voters, votes: voters.length };
      }),
      updatedAt: Date.now(),
    });
  };

  const handleRemoveSuggestion = (sugId: string) => {
    onUpdateMeta(entry.id, {
      ...current,
      suggestions: current.suggestions.filter((s) => s.id !== sugId),
      updatedAt: Date.now(),
    });
  };

  const handleAddComment = () => {
    const text = commentText.trim();
    if (!text) return;
    onUpdateMeta(entry.id, {
      ...current,
      comments: [
        ...current.comments,
        {
          id: makeId('cmt'),
          author: activeAuthor,
          text,
          createdAt: Date.now(),
        },
      ],
      updatedAt: Date.now(),
    });
    setCommentText('');
  };

  const handleDeleteComment = (cmtId: string) => {
    onUpdateMeta(entry.id, {
      ...current,
      comments: current.comments.filter((c) => c.id !== cmtId),
      updatedAt: Date.now(),
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="collab-modal-title"
    >
      <div className="w-full max-w-xl rounded-lg bg-[#151820] border border-[#2A303D] shadow-2xl overflow-hidden max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between px-5 py-4 border-b border-[#242934] shrink-0">
          <div>
            <h2 id="collab-modal-title" className="text-sm font-semibold text-[#F1F5F9]">
              Revisão, sugestões e notas
            </h2>
            <p className="text-xs font-mono text-[#94A0B2] mt-0.5 truncate max-w-md">
              {entry.keyLabel} · limite {entry.byteLength} B
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-md text-[#94A0B2] hover:text-white hover:bg-[#222733] cursor-pointer"
            aria-label="Fechar"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-5 overflow-y-auto text-xs">
          {/* Original & Review status */}
          <div className="space-y-3">
            <div className="p-3 rounded-md bg-[#0F1115] border border-[#242934] text-[#E2E8F0] whitespace-pre-wrap break-words leading-relaxed">
              {entry.original}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[#94A0B2]">Status de revisão</span>
              <div className="flex flex-wrap items-center gap-1 p-0.5 rounded-md bg-[#0F1115] border border-[#242934]">
                {STATUS_OPTIONS.map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => handleSetStatus(st)}
                    className={`px-2.5 py-1 rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      current.status === st
                        ? 'bg-[#2563EB] text-white font-medium'
                        : 'text-[#94A0B2] hover:text-[#E8ECF1]'
                    }`}
                  >
                    {REVIEW_STATUS_LABELS[st]}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Glossary & TM hits */}
          {(glossaryMatches.length > 0 || memoryEntry) && (
            <div className="p-3 rounded-md bg-[#13161D] border border-[#242934] space-y-2">
              {glossaryMatches.length > 0 && (
                <div className="space-y-1">
                  <p className="text-[11px] text-[#94A0B2]">Termos do glossário encontrados</p>
                  {glossaryMatches.map((g) => (
                    <p key={g.id} className="text-xs text-[#CBD5E1]">
                      <span className="font-mono text-[#E8ECF1]">{g.source}</span> →{' '}
                      <span className="text-[#60A5FA]">
                        {g.doNotTranslate ? 'Manter original' : g.target}
                      </span>
                    </p>
                  ))}
                </div>
              )}
              {memoryEntry && (
                <div className="flex items-center justify-between gap-3 pt-1">
                  <div className="min-w-0">
                    <p className="text-[11px] text-[#94A0B2]">
                      Sugestão da memória ({memoryEntry.author})
                    </p>
                    <p className="text-[#E8ECF1] truncate">{memoryEntry.translation}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      onApplyTranslation(entry.id, memoryEntry.translation, memoryEntry.author);
                      onClose();
                    }}
                    className="px-2.5 py-1 rounded bg-[#1E232E] hover:bg-[#272D3B] border border-[#2A303D] text-[#E8ECF1] whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Usar
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Suggestions & Voting */}
          <div className="space-y-2.5">
            <p className="font-medium text-[#E8ECF1]">Sugestões e votação</p>
            <div className="flex gap-2">
              <input
                type="text"
                value={suggestionText}
                onChange={(e) => setSuggestionText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleAddSuggestion();
                }}
                placeholder="Propor alternativa de tradução..."
                className="flex-1 px-3 py-1.5 bg-[#0F1115] border border-[#2A303D] rounded-md text-[#E8ECF1] placeholder:text-[#6B768A] focus:border-[#3B82F6] outline-none"
              />
              <button
                type="button"
                onClick={handleAddSuggestion}
                className="px-3 py-1.5 font-medium rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] text-white whitespace-nowrap shrink-0 cursor-pointer"
              >
                Propor
              </button>
            </div>

            {sortedSuggestions.length > 0 && (
              <div className="divide-y divide-[#242934] border border-[#242934] rounded-md bg-[#0F1115]">
                {sortedSuggestions.map((s) => {
                  const usedBytes = encodeString(s.text, entry.encoding, stripAccents).bytes.length;
                  const fits = usedBytes <= entry.byteLength;
                  const voted = s.voters.includes(activeAuthor);
                  return (
                    <div key={s.id} className="p-3 flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1 space-y-1">
                        <p className="text-[#F1F5F9] break-words">{s.text}</p>
                        <p className="text-[11px] font-mono tabular-nums text-[#6B768A]">
                          {s.author} ·{' '}
                          <span className={fits ? 'text-[#4ADE80]' : 'text-[#F87171]'}>
                            {usedBytes}/{entry.byteLength} B
                          </span>
                        </p>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleToggleVote(s.id)}
                          className={`inline-flex items-center gap-1 px-2 py-1 rounded border text-[11px] font-mono tabular-nums cursor-pointer ${
                            voted
                              ? 'bg-[#2563EB]/20 border-[#3B82F6]/50 text-[#93C5FD]'
                              : 'bg-[#151820] border-[#2A303D] text-[#94A0B2] hover:text-[#E8ECF1]'
                          }`}
                          aria-label="Votar nesta sugestão"
                        >
                          <ThumbsUp className="w-3 h-3" />
                          {s.votes}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            onApplyTranslation(entry.id, s.text, s.author);
                            onClose();
                          }}
                          title="Aplicar esta tradução"
                          className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#16A34A]/15 hover:bg-[#16A34A]/25 border border-[#16A34A]/40 text-[#86EFAC] cursor-pointer"
                        >
                          <Check className="w-3 h-3" />
                          Usar
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRemoveSuggestion(s.id)}
                          className="p-1 rounded text-[#6B768A] hover:text-[#F87171] cursor-pointer"
                          aria-label="Excluir sugestão"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Comments / Notes */}
          <div className="space-y-2.5">
            <p className="inline-flex items-center gap-1.5 font-medium text-[#E8ECF1]">
              <MessageSquare className="w-3.5 h-3.5 text-[#94A0B2]" />
              Comentários e notas ({current.comments.length})
            </p>
            <div className="flex gap-2">
              <input
                type="text"
                value={commentText}
                onChange={(e) => setCommentText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleAddComment();
                }}
                placeholder="Ex: piada do original, manter tom informal..."
                className="flex-1 px-3 py-1.5 bg-[#0F1115] border border-[#2A303D] rounded-md text-[#E8ECF1] placeholder:text-[#6B768A] focus:border-[#3B82F6] outline-none"
              />
              <button
                type="button"
                onClick={handleAddComment}
                className="px-3 py-1.5 rounded-md bg-[#1E232E] hover:bg-[#272D3B] border border-[#2A303D] text-[#E8ECF1] whitespace-nowrap shrink-0 cursor-pointer"
              >
                Comentar
              </button>
            </div>

            {current.comments.length > 0 && (
              <div className="space-y-2">
                {current.comments.map((c) => (
                  <div
                    key={c.id}
                    className="p-2.5 rounded-md bg-[#0F1115] border border-[#242934] flex items-start justify-between gap-2"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="text-[#E2E8F0] break-words">{c.text}</p>
                      <p className="text-[11px] text-[#6B768A] mt-0.5">{c.author}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleDeleteComment(c.id)}
                      className="p-1 rounded text-[#6B768A] hover:text-[#F87171] cursor-pointer shrink-0"
                      aria-label="Excluir comentário"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
