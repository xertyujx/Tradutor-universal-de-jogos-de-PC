import { useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Check,
  Copy,
  Download,
  History,
  Plus,
  Share2,
  Trash2,
  Upload,
  Users,
} from 'lucide-react';
import { ENCODING_LABELS, type SupportedEncoding } from '../lib/binEngine';
import { FORMAT_LABELS, type GameFileFormat, type StructuredEntry } from '../lib/universalEngine';
import {
  computeContributorStats,
  generateCreditsMarkdown,
  makeId,
  triggerJsonDownload,
  type CommunityGlossaryTerm,
  type CommunityProjectPack,
  type GameProfile,
  type LineCollabMeta,
  type TranslationMemoryEntry,
} from '../lib/communityStore';

type CommunitySection = 'profiles' | 'glossary' | 'memory' | 'team';

interface CommunityHubProps {
  hasFile: boolean;
  fileName: string;
  fileFormat: GameFileFormat;
  encodingMode: SupportedEncoding | 'auto-multi';
  minLength: number;
  filterNoise: boolean;
  onlyNullTerminated: boolean;
  stripAccents: boolean;
  strictLimit: boolean;
  keepOriginalIfOver: boolean;
  gameContext: string;
  strings: StructuredEntry[];
  collabMap: Record<string, LineCollabMeta>;
  translatorName: string;
  onChangeTranslatorName: (name: string) => void;
  profiles: GameProfile[];
  onSaveProfiles: (next: GameProfile[]) => void;
  onApplyProfile: (profile: GameProfile) => void;
  glossary: CommunityGlossaryTerm[];
  onSaveGlossary: (next: CommunityGlossaryTerm[]) => void;
  memory: Record<string, TranslationMemoryEntry>;
  onSaveMemory: (next: Record<string, TranslationMemoryEntry>) => void;
  onApplyMemoryToFile: () => number;
  onSaveCurrentToMemory: () => number;
  onExportPack: () => void;
  onImportPack: (pack: CommunityProjectPack) => void;
  onNotify: (msg: string) => void;
  onError: (msg: string) => void;
}

export function CommunityHub({
  hasFile,
  fileName,
  fileFormat,
  encodingMode,
  minLength,
  filterNoise,
  onlyNullTerminated,
  stripAccents,
  strictLimit,
  keepOriginalIfOver,
  gameContext,
  strings,
  collabMap,
  translatorName,
  onChangeTranslatorName,
  profiles,
  onSaveProfiles,
  onApplyProfile,
  glossary,
  onSaveGlossary,
  memory,
  onSaveMemory,
  onApplyMemoryToFile,
  onSaveCurrentToMemory,
  onExportPack,
  onImportPack,
  onNotify,
  onError,
}: CommunityHubProps) {
  const [section, setSection] = useState<CommunitySection>('profiles');

  // Profile form
  const [profileName, setProfileName] = useState('');
  const [profileNotes, setProfileNotes] = useState('');
  const profileImportRef = useRef<HTMLInputElement>(null);

  // Glossary form
  const [termSource, setTermSource] = useState('');
  const [termTarget, setTermTarget] = useState('');
  const [termNoTrans, setTermNoTrans] = useState(false);
  const [termNote, setTermNote] = useState('');
  const glossaryImportRef = useRef<HTMLInputElement>(null);

  // Memory import
  const [memorySearch, setMemorySearch] = useState('');
  const memoryImportRef = useRef<HTMLInputElement>(null);

  // Team pack & credits
  const packImportRef = useRef<HTMLInputElement>(null);
  const [copiedCredits, setCopiedCredits] = useState(false);

  const memoryList = useMemo(() => {
    const all = Object.values(memory).sort((a, b) => b.updatedAt - a.updatedAt);
    const q = memorySearch.trim().toLowerCase();
    if (!q) return all.slice(0, 60);
    return all
      .filter(
        (m) =>
          m.original.toLowerCase().includes(q) ||
          m.translation.toLowerCase().includes(q) ||
          (m.gameName?.toLowerCase().includes(q) ?? false)
      )
      .slice(0, 60);
  }, [memory, memorySearch]);

  const memoryTotal = Object.keys(memory).length;

  const teamStats = useMemo(() => {
    let translated = 0;
    let reviewed = 0;
    let approved = 0;
    for (const s of strings) {
      if (s.translation.trim()) translated++;
      const meta = collabMap[s.id];
      if (meta?.status === 'reviewed') reviewed++;
      if (meta?.status === 'approved') approved++;
    }
    return {
      total: strings.length,
      translated,
      reviewed,
      approved,
      contributors: computeContributorStats(strings, collabMap),
    };
  }, [strings, collabMap]);

  const handleSaveCurrentProfile = () => {
    const name = profileName.trim() || (hasFile ? fileName.replace(/\.[^.]+$/, '') : 'Perfil de jogo');
    const created: GameProfile = {
      id: makeId('prof'),
      gameName: name,
      filePattern: hasFile ? fileName : undefined,
      format: fileFormat,
      encodingMode,
      minLength,
      filterNoise,
      onlyNullTerminated,
      stripAccents,
      strictLimit,
      keepOriginalIfOver,
      gameContext: gameContext.trim(),
      notes: profileNotes.trim(),
      author: translatorName.trim() || 'Anônimo',
      updatedAt: Date.now(),
    };
    onSaveProfiles([created, ...profiles]);
    setProfileName('');
    setProfileNotes('');
    onNotify(`Perfil "${name}" salvo com as configurações atuais.`);
  };

  const handleImportProfile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const incoming: GameProfile[] = Array.isArray(parsed)
        ? parsed
        : parsed?.kind === 'bintext-profile' && parsed.profile
          ? [parsed.profile]
          : parsed?.gameName
            ? [parsed]
            : [];
      if (incoming.length === 0) {
        onError('Arquivo de perfil inválido.');
        return;
      }
      const normalized = incoming.map((p) => ({
        ...p,
        id: p.id || makeId('prof'),
        updatedAt: Date.now(),
      }));
      onSaveProfiles([...normalized, ...profiles]);
      onNotify(`${normalized.length} ${normalized.length === 1 ? 'perfil importado' : 'perfis importados'}.`);
    } catch {
      onError('Não foi possível ler o perfil JSON.');
    }
  };

  const handleAddGlossaryTerm = () => {
    const src = termSource.trim();
    if (!src) return;
    const tgt = termNoTrans ? src : termTarget.trim();
    if (!termNoTrans && !tgt) {
      onError('Informe a tradução ou marque "Não traduzir".');
      return;
    }
    const nextTerm: CommunityGlossaryTerm = {
      id: makeId('term'),
      source: src,
      target: tgt,
      doNotTranslate: termNoTrans,
      note: termNote.trim() || undefined,
      author: translatorName.trim() || 'Anônimo',
    };
    const filtered = glossary.filter((g) => g.source.toLowerCase() !== src.toLowerCase());
    onSaveGlossary([nextTerm, ...filtered]);
    setTermSource('');
    setTermTarget('');
    setTermNoTrans(false);
    setTermNote('');
    onNotify(`Termo "${src}" adicionado ao glossário.`);
  };

  const handleImportGlossary = async (file: File | undefined) => {
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const list = Array.isArray(parsed) ? parsed : parsed?.terms;
      if (!Array.isArray(list)) {
        onError('Arquivo de glossário inválido.');
        return;
      }
      const bySrc = new Map<string, CommunityGlossaryTerm>();
      glossary.forEach((g) => bySrc.set(g.source.toLowerCase(), g));
      let added = 0;
      for (const item of list) {
        if (!item || typeof item.source !== 'string' || !item.source.trim()) continue;
        const src = item.source.trim();
        const doNotTranslate = Boolean(item.doNotTranslate);
        bySrc.set(src.toLowerCase(), {
          id: typeof item.id === 'string' ? item.id : makeId('term'),
          source: src,
          target: doNotTranslate
            ? src
            : typeof item.target === 'string' && item.target.trim()
              ? item.target.trim()
              : src,
          doNotTranslate,
          note: typeof item.note === 'string' ? item.note.trim() || undefined : undefined,
          author: typeof item.author === 'string' ? item.author : undefined,
        });
        added++;
      }
      onSaveGlossary(Array.from(bySrc.values()));
      onNotify(`${added} termos importados no glossário.`);
    } catch {
      onError('Não foi possível ler o glossário JSON.');
    }
  };

  const handleImportMemory = async (file: File | undefined) => {
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const entries = Array.isArray(parsed)
        ? parsed
        : parsed?.entries && Array.isArray(parsed.entries)
          ? parsed.entries
          : [];
      const next = { ...memory };
      let count = 0;
      for (const item of entries) {
        if (!item || typeof item.original !== 'string' || typeof item.translation !== 'string') continue;
        const orig = item.original.trim();
        const trans = item.translation.trim();
        if (!orig || !trans || orig === trans) continue;
        next[orig] = {
          original: orig,
          translation: trans,
          author: typeof item.author === 'string' ? item.author : 'Comunidade',
          gameName: typeof item.gameName === 'string' ? item.gameName : undefined,
          updatedAt: typeof item.updatedAt === 'number' ? item.updatedAt : Date.now(),
        };
        count++;
      }
      if (count === 0) {
        onError('Nenhuma entrada válida encontrada no arquivo de memória.');
        return;
      }
      onSaveMemory(next);
      onNotify(`${count} traduções importadas para a memória.`);
    } catch {
      onError('Não foi possível ler o arquivo de memória JSON.');
    }
  };

  const handleImportPackFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text()) as CommunityProjectPack;
      if (!parsed || !Array.isArray(parsed.entries)) {
        onError('Arquivo de pacote colaborativo inválido.');
        return;
      }
      onImportPack(parsed);
    } catch {
      onError('Não foi possível ler o pacote JSON.');
    }
  };

  const handleCopyCredits = async () => {
    const md = generateCreditsMarkdown(
      hasFile ? fileName : 'Projeto BinText',
      teamStats.contributors,
      teamStats
    );
    try {
      await navigator.clipboard.writeText(md);
      setCopiedCredits(true);
      onNotify('Créditos em Markdown copiados para a área de transferência.');
      setTimeout(() => setCopiedCredits(false), 1800);
    } catch {
      onError('Não foi possível copiar os créditos.');
    }
  };

  return (
    <div className="flex-1 overflow-auto bg-[#0F1115]">
      <div className="max-w-5xl mx-auto px-6 py-6 space-y-6">
        {/* Header + Author identity */}
        <div className="flex flex-wrap items-end justify-between gap-4 pb-4 border-b border-[#242934]">
          <div>
            <h1 className="text-lg font-semibold text-[#F8FAFC]">Comunidade e colaboração</h1>
            <p className="mt-1 text-xs text-[#94A0B2]">
              Perfis por jogo, glossário conectado à tradução, memória reutilizável e pacotes para traduzir em equipe.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <label htmlFor="translator-name" className="text-xs text-[#94A0B2] whitespace-nowrap">
              Seu apelido
            </label>
            <input
              id="translator-name"
              type="text"
              value={translatorName}
              onChange={(e) => onChangeTranslatorName(e.target.value)}
              placeholder="Ex: LucasPTBR"
              className="w-40 px-3 py-1.5 text-xs bg-[#151820] border border-[#2A303D] rounded-md text-[#E8ECF1] placeholder:text-[#6B768A] focus:border-[#3B82F6] outline-none"
            />
          </div>
        </div>

        {/* Sub-navigation */}
        <div className="flex flex-wrap items-center gap-1 border-b border-[#242934] text-xs">
          {(
            [
              { id: 'profiles', label: `Perfis (${profiles.length})`, icon: Share2 },
              { id: 'glossary', label: `Glossário (${glossary.length})`, icon: BookOpen },
              { id: 'memory', label: `Memória (${memoryTotal})`, icon: History },
              { id: 'team', label: 'Equipe e créditos', icon: Users },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = section === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSection(tab.id)}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'border-[#3B82F6] text-[#F8FAFC] font-medium'
                    : 'border-transparent text-[#94A0B2] hover:text-[#E8ECF1]'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Hidden file inputs */}
        <input
          ref={profileImportRef}
          type="file"
          accept=".json"
          className="hidden"
          onChange={(e) => {
            handleImportProfile(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
        <input
          ref={glossaryImportRef}
          type="file"
          accept=".json"
          className="hidden"
          onChange={(e) => {
            handleImportGlossary(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
        <input
          ref={memoryImportRef}
          type="file"
          accept=".json"
          className="hidden"
          onChange={(e) => {
            handleImportMemory(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
        <input
          ref={packImportRef}
          type="file"
          accept=".json"
          className="hidden"
          onChange={(e) => {
            handleImportPackFile(e.target.files?.[0]);
            e.target.value = '';
          }}
        />

        {/* PROFILES */}
        {section === 'profiles' && (
          <div className="space-y-5">
            <div className="p-4 rounded-lg bg-[#13161D] border border-[#242934] space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-medium text-[#F1F5F9]">Salvar receita atual como perfil</p>
                <button
                  type="button"
                  onClick={() => profileImportRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-md bg-[#1E232E] hover:bg-[#272D3B] border border-[#2A303D] text-[#E8ECF1] cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  Importar perfil (.json)
                </button>
              </div>
              <p className="text-xs text-[#94A0B2]">
                Guarda codificação, filtro de ruído, contexto e regras de limite para compartilhar com outros tradutores sem incluir o arquivo original do jogo.
              </p>
              <div className="grid grid-cols-1 md:grid-cols-[1fr_1fr_auto] gap-2.5">
                <input
                  type="text"
                  value={profileName}
                  onChange={(e) => setProfileName(e.target.value)}
                  placeholder="Nome do jogo (ex: Harbor of Ash)"
                  className="px-3 py-2 text-xs bg-[#0F1115] border border-[#2A303D] rounded-md text-[#E8ECF1] placeholder:text-[#6B768A] focus:border-[#3B82F6] outline-none"
                />
                <input
                  type="text"
                  value={profileNotes}
                  onChange={(e) => setProfileNotes(e.target.value)}
                  placeholder="Dica para comunidade (ex: descomprimir Zlib antes)"
                  className="px-3 py-2 text-xs bg-[#0F1115] border border-[#2A303D] rounded-md text-[#E8ECF1] placeholder:text-[#6B768A] focus:border-[#3B82F6] outline-none"
                />
                <button
                  type="button"
                  onClick={handleSaveCurrentProfile}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] text-white whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Salvar perfil
                </button>
              </div>
            </div>

            {profiles.length === 0 ? (
              <div className="py-10 text-center text-xs text-[#94A0B2] border border-dashed border-[#2A303D] rounded-lg">
                Nenhum perfil salvo ainda. Salve a configuração de um jogo que funcionou bem para reutilizar ou compartilhar.
              </div>
            ) : (
              <div className="divide-y divide-[#242934] border border-[#242934] rounded-lg bg-[#13161D]">
                {profiles.map((p) => (
                  <div
                    key={p.id}
                    className="p-4 flex flex-wrap items-start justify-between gap-4"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="text-sm font-medium text-[#F1F5F9]">{p.gameName}</span>
                        <span className="text-[#6B768A]" aria-hidden="true">·</span>
                        <span className="text-[#94A0B2]">{FORMAT_LABELS[p.format] || p.format}</span>
                        <span className="text-[#6B768A]" aria-hidden="true">·</span>
                        <span className="font-mono text-[#94A0B2]">
                          {p.encodingMode === 'auto-multi'
                            ? 'UTF-8 + UTF-16 LE'
                            : ENCODING_LABELS[p.encodingMode]}
                        </span>
                      </div>
                      <p className="text-xs text-[#6B768A]">
                        Mín. {p.minLength}
                        {p.stripAccents ? ' · ASCII sem acentos' : ''}
                        {p.strictLimit ? ' · Tentar caber no limite' : ''}
                        {p.keepOriginalIfOver ? ' · Manter original se passar' : ''}
                        {p.onlyNullTerminated ? ' · Só \\0' : ''}
                        {' · Por '}
                        {p.author}
                      </p>
                      {p.notes && <p className="text-xs text-[#CBD5E1] pt-0.5">{p.notes}</p>}
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => onApplyProfile(p)}
                        className="px-3 py-1.5 text-xs font-medium rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] text-white cursor-pointer"
                      >
                        Aplicar
                      </button>
                      <button
                        type="button"
                        title="Exportar perfil JSON"
                        onClick={() =>
                          triggerJsonDownload(
                            `${p.gameName.toLowerCase().replace(/[^a-z0-9]+/g, '_')}_perfil.json`,
                            { kind: 'bintext-profile', version: 1, profile: p }
                          )
                        }
                        className="p-1.5 rounded-md bg-[#1E232E] hover:bg-[#272D3B] border border-[#2A303D] text-[#CBD5E1] cursor-pointer"
                        aria-label="Exportar perfil"
                      >
                        <Download className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        title="Excluir perfil"
                        onClick={() => onSaveProfiles(profiles.filter((item) => item.id !== p.id))}
                        className="p-1.5 rounded-md text-[#94A0B2] hover:text-[#F87171] hover:bg-[#1E232E] cursor-pointer"
                        aria-label="Excluir perfil"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* GLOSSARY */}
        {section === 'glossary' && (
          <div className="space-y-5">
            <div className="p-4 rounded-lg bg-[#13161D] border border-[#242934] space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-medium text-[#F1F5F9]">Glossário ativo na tradução</p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => glossaryImportRef.current?.click()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-md bg-[#1E232E] hover:bg-[#272D3B] border border-[#2A303D] text-[#E8ECF1] cursor-pointer"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    Importar
                  </button>
                  <button
                    type="button"
                    disabled={glossary.length === 0}
                    onClick={() =>
                      triggerJsonDownload('bintext_glossario.json', {
                        kind: 'bintext-glossary',
                        version: 1,
                        exportedAt: new Date().toISOString(),
                        terms: glossary,
                      })
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-md bg-[#1E232E] hover:bg-[#272D3B] border border-[#2A303D] text-[#E8ECF1] disabled:opacity-40 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Exportar
                  </button>
                </div>
              </div>
              <p className="text-xs text-[#94A0B2]">
                Os termos cadastrados aqui são enviados automaticamente apenas nos lotes onde aparecem, mantendo nomes de personagens, itens e magias consistentes.
              </p>
              <div className="grid grid-cols-1 md:grid-cols-[1fr_1fr_1fr_auto] gap-2.5">
                <input
                  type="text"
                  value={termSource}
                  onChange={(e) => setTermSource(e.target.value)}
                  placeholder="Termo original (ex: Iron Ingot)"
                  className="px-3 py-2 text-xs bg-[#0F1115] border border-[#2A303D] rounded-md text-[#E8ECF1] placeholder:text-[#6B768A] focus:border-[#3B82F6] outline-none"
                />
                <input
                  type="text"
                  value={termTarget}
                  disabled={termNoTrans}
                  onChange={(e) => setTermTarget(e.target.value)}
                  placeholder={termNoTrans ? 'Mantém original' : 'Tradução fixa (ex: Barra de Ferro)'}
                  className="px-3 py-2 text-xs bg-[#0F1115] border border-[#2A303D] rounded-md text-[#E8ECF1] placeholder:text-[#6B768A] focus:border-[#3B82F6] disabled:opacity-50 outline-none"
                />
                <input
                  type="text"
                  value={termNote}
                  onChange={(e) => setTermNote(e.target.value)}
                  placeholder="Nota opcional"
                  className="px-3 py-2 text-xs bg-[#0F1115] border border-[#2A303D] rounded-md text-[#E8ECF1] placeholder:text-[#6B768A] focus:border-[#3B82F6] outline-none"
                />
                <button
                  type="button"
                  onClick={handleAddGlossaryTerm}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] text-white whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Adicionar
                </button>
              </div>
              <label className="inline-flex items-center gap-2 text-xs text-[#CBD5E1] cursor-pointer">
                <input
                  type="checkbox"
                  checked={termNoTrans}
                  onChange={(e) => setTermNoTrans(e.target.checked)}
                  className="accent-[#2563EB] cursor-pointer"
                />
                Não traduzir este termo (nome próprio, sigla ou marca)
              </label>
            </div>

            {glossary.length === 0 ? (
              <div className="py-10 text-center text-xs text-[#94A0B2] border border-dashed border-[#2A303D] rounded-lg">
                Glossário vazio. Adicione nomes próprios ou termos recorrentes para padronizar todo o jogo.
              </div>
            ) : (
              <div className="divide-y divide-[#242934] border border-[#242934] rounded-lg bg-[#13161D]">
                {glossary.map((g) => (
                  <div key={g.id} className="px-4 py-3 flex items-center justify-between gap-4 text-xs">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-[#E8ECF1]">{g.source}</span>
                        <span className="text-[#6B768A]">→</span>
                        <span className={g.doNotTranslate ? 'text-[#94A0B2]' : 'text-[#60A5FA] font-medium'}>
                          {g.doNotTranslate ? 'Manter original' : g.target}
                        </span>
                      </div>
                      {(g.note || g.author) && (
                        <p className="text-[11px] text-[#6B768A] mt-0.5">
                          {g.note || ''}
                          {g.note && g.author ? ' · ' : ''}
                          {g.author ? `Por ${g.author}` : ''}
                        </p>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => onSaveGlossary(glossary.filter((item) => item.id !== g.id))}
                      className="p-1.5 rounded-md text-[#94A0B2] hover:text-[#F87171] hover:bg-[#1E232E] cursor-pointer"
                      aria-label="Remover termo"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* TRANSLATION MEMORY */}
        {section === 'memory' && (
          <div className="space-y-5">
            <div className="p-4 rounded-lg bg-[#13161D] border border-[#242934] flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-1">
                <p className="text-sm font-medium text-[#F1F5F9]">Memória de tradução reutilizável</p>
                <p className="text-xs text-[#94A0B2]">
                  {memoryTotal} frases salvas. Reaproveite traduções prontas instantaneamente em atualizações do jogo ou em outros arquivos.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {hasFile && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        const applied = onApplyMemoryToFile();
                        onNotify(
                          applied > 0
                            ? `${applied} frases preenchidas pela memória (sem gastar API).`
                            : 'Nenhuma frase pendente correspondeu à memória.'
                        );
                      }}
                      className="px-3 py-1.5 text-xs font-medium rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] text-white cursor-pointer"
                    >
                      Aplicar no arquivo
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const saved = onSaveCurrentToMemory();
                        onNotify(
                          saved > 0
                            ? `${saved} traduções do arquivo atual salvas na memória.`
                            : 'Não há traduções novas para salvar.'
                        );
                      }}
                      className="px-3 py-1.5 text-xs rounded-md bg-[#1E232E] hover:bg-[#272D3B] border border-[#2A303D] text-[#E8ECF1] cursor-pointer"
                    >
                      Salvar arquivo na memória
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => memoryImportRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-md bg-[#1E232E] hover:bg-[#272D3B] border border-[#2A303D] text-[#E8ECF1] cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  Importar
                </button>
                <button
                  type="button"
                  disabled={memoryTotal === 0}
                  onClick={() =>
                    triggerJsonDownload('bintext_memoria.json', {
                      kind: 'bintext-memory',
                      version: 1,
                      exportedAt: new Date().toISOString(),
                      entries: Object.values(memory),
                    })
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-md bg-[#1E232E] hover:bg-[#272D3B] border border-[#2A303D] text-[#E8ECF1] disabled:opacity-40 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  Exportar
                </button>
              </div>
            </div>

            {memoryTotal > 0 && (
              <input
                type="text"
                value={memorySearch}
                onChange={(e) => setMemorySearch(e.target.value)}
                placeholder="Buscar na memória por texto original ou tradução..."
                className="w-full max-w-md px-3 py-2 text-xs bg-[#151820] border border-[#2A303D] rounded-md text-[#E8ECF1] placeholder:text-[#6B768A] focus:border-[#3B82F6] outline-none"
              />
            )}

            {memoryList.length === 0 ? (
              <div className="py-10 text-center text-xs text-[#94A0B2] border border-dashed border-[#2A303D] rounded-lg">
                Nenhuma frase encontrada na memória. Salve traduções do arquivo atual ou importe uma memória da comunidade.
              </div>
            ) : (
              <div className="divide-y divide-[#242934] border border-[#242934] rounded-lg bg-[#13161D]">
                {memoryList.map((m) => (
                  <div key={m.original} className="px-4 py-3 flex items-start justify-between gap-4 text-xs">
                    <div className="min-w-0 flex-1 grid grid-cols-1 md:grid-cols-2 gap-2">
                      <p className="text-[#CBD5E1] break-words">{m.original}</p>
                      <p className="text-[#E8ECF1] font-medium break-words">{m.translation}</p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0 text-[11px] text-[#6B768A]">
                      <span>{m.author}</span>
                      <button
                        type="button"
                        onClick={() => {
                          const next = { ...memory };
                          delete next[m.original];
                          onSaveMemory(next);
                        }}
                        className="p-1 rounded hover:text-[#F87171] hover:bg-[#1E232E] cursor-pointer"
                        aria-label="Remover da memória"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* TEAM & CREDITS */}
        {section === 'team' && (
          <div className="space-y-5">
            <div className="p-4 rounded-lg bg-[#13161D] border border-[#242934] space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-medium text-[#F1F5F9]">Pacote colaborativo do projeto</p>
                  <p className="text-xs text-[#94A0B2] mt-0.5">
                    Exporte traduções, status de revisão, notas, sugestões/votos e glossário num só JSON para dividir tarefas e mesclar o trabalho da equipe.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {hasFile && (
                    <button
                      type="button"
                      onClick={onExportPack}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] text-white cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Exportar pacote
                    </button>
                  )}
                  {hasFile && (
                    <button
                      type="button"
                      onClick={() => packImportRef.current?.click()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-md bg-[#1E232E] hover:bg-[#272D3B] border border-[#2A303D] text-[#E8ECF1] cursor-pointer"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      Mesclar pacote
                    </button>
                  )}
                </div>
              </div>

              {hasFile && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-px bg-[#242934] border border-[#242934] rounded-md overflow-hidden">
                  <div className="bg-[#0F1115] p-3">
                    <p className="text-[11px] text-[#94A0B2]">Total</p>
                    <p className="mt-0.5 text-base font-semibold font-mono tabular-nums text-[#F1F5F9]">
                      {teamStats.total}
                    </p>
                  </div>
                  <div className="bg-[#0F1115] p-3">
                    <p className="text-[11px] text-[#94A0B2]">Traduzidas</p>
                    <p className="mt-0.5 text-base font-semibold font-mono tabular-nums text-[#60A5FA]">
                      {teamStats.translated}
                    </p>
                  </div>
                  <div className="bg-[#0F1115] p-3">
                    <p className="text-[11px] text-[#94A0B2]">Revisadas</p>
                    <p className="mt-0.5 text-base font-semibold font-mono tabular-nums text-[#FBBF24]">
                      {teamStats.reviewed}
                    </p>
                  </div>
                  <div className="bg-[#0F1115] p-3">
                    <p className="text-[11px] text-[#94A0B2]">Aprovadas</p>
                    <p className="mt-0.5 text-base font-semibold font-mono tabular-nums text-[#4ADE80]">
                      {teamStats.approved}
                    </p>
                  </div>
                </div>
              )}
            </div>

            <div className="p-4 rounded-lg bg-[#13161D] border border-[#242934] space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-medium text-[#F1F5F9]">Créditos automáticos</p>
                <button
                  type="button"
                  onClick={handleCopyCredits}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-md bg-[#1E232E] hover:bg-[#272D3B] border border-[#2A303D] text-[#E8ECF1] cursor-pointer"
                >
                  {copiedCredits ? <Check className="w-3.5 h-3.5 text-[#4ADE80]" /> : <Copy className="w-3.5 h-3.5" />}
                  Copiar Markdown
                </button>
              </div>

              {teamStats.contributors.length === 0 ? (
                <p className="text-xs text-[#94A0B2]">
                  Defina seu apelido no topo desta aba e traduza, revise ou comente linhas para gerar a lista de créditos automaticamente.
                </p>
              ) : (
                <div className="divide-y divide-[#242934] border border-[#242934] rounded-md bg-[#0F1115]">
                  {teamStats.contributors.map((c) => (
                    <div
                      key={c.author}
                      className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
                    >
                      <span className="font-medium text-[#F1F5F9]">{c.author}</span>
                      <span className="font-mono tabular-nums text-[#94A0B2]">
                        {c.translated} traduções · {c.reviewed} rev. · {c.approved} aprov. · {c.suggestions} sug. · {c.comments} notas
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
