import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Download,
  ExternalLink,
  FolderInput,
  Loader2,
  LogIn,
  LogOut,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  auth,
  formatFriendlyFirestoreError,
  signInWithGoogle,
  signOutGoogle,
} from '../lib/firebase';
import {
  CATALOG_METHOD_LABELS,
  CATALOG_PLATFORMS,
  deleteCatalogGame,
  fetchCatalogPackEntries,
  listMyCatalogGames,
  listPublicCatalogGames,
  normalizeSearchText,
  publishCatalogGame,
  tryIncrementCatalogDownload,
  type CatalogGameRecord,
  type CatalogMethod,
  type CatalogPackEntry,
  type CatalogPlatform,
} from '../lib/catalogStore';
import { triggerJsonDownload } from '../lib/communityStore';
import { FORMAT_LABELS, type GameFileFormat, type StructuredEntry } from '../lib/universalEngine';

interface CatalogHubProps {
  hasFile: boolean;
  fileName: string;
  fileFormat: GameFileFormat;
  strings: StructuredEntry[];
  translatedCount: number;
  defaultAuthor: string;
  defaultMethod: CatalogMethod;
  onApplyEntries: (entries: CatalogPackEntry[], gameTitle: string) => number;
  onNotify: (msg: string) => void;
  onError: (msg: string) => void;
}

export function CatalogHub({
  hasFile,
  fileName,
  fileFormat,
  strings,
  translatedCount,
  defaultAuthor,
  defaultMethod,
  onApplyEntries,
  onNotify,
  onError,
}: CatalogHubProps) {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);

  const [scope, setScope] = useState<'public' | 'mine'>('public');
  const [games, setGames] = useState<CatalogGameRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyGameId, setBusyGameId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [methodFilter, setMethodFilter] = useState<'all' | CatalogMethod>('all');
  const [platformFilter, setPlatformFilter] = useState<'all' | CatalogPlatform>('all');

  const [showPublishModal, setShowPublishModal] = useState(false);
  const [pubTitle, setPubTitle] = useState('');
  const [pubPlatform, setPubPlatform] = useState<CatalogPlatform>('PC');
  const [pubFormat, setPubFormat] = useState('BIN');
  const [pubFileName, setPubFileName] = useState('');
  const [pubVersion, setPubVersion] = useState('1.0');
  const [pubLanguage, setPubLanguage] = useState('pt-BR');
  const [pubMethod, setPubMethod] = useState<CatalogMethod>(defaultMethod);
  const [pubVisibility, setPubVisibility] = useState<'public' | 'private'>('public');
  const [pubAuthor, setPubAuthor] = useState('');
  const [pubUrl, setPubUrl] = useState('');
  const [pubDescription, setPubDescription] = useState('');
  const [pubIncludeEntries, setPubIncludeEntries] = useState(true);
  const [pubTotalStrings, setPubTotalStrings] = useState(0);
  const [pubTranslatedStrings, setPubTranslatedStrings] = useState(0);
  const [pubBusyLabel, setPubBusyLabel] = useState<string | null>(null);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (u) => {
      setUser(u);
      setAuthReady(true);
    });
    return unsub;
  }, []);

  const loadGames = useCallback(
    async (targetScope: 'public' | 'mine', currentUser: User | null) => {
      setLoading(true);
      try {
        if (targetScope === 'mine') {
          if (!currentUser) {
            setGames([]);
            return;
          }
          const mine = await listMyCatalogGames(currentUser.uid, 80);
          setGames(mine);
        } else {
          const pub = await listPublicCatalogGames(80);
          setGames(pub);
        }
      } catch (err) {
        onError(formatFriendlyFirestoreError(err));
      } finally {
        setLoading(false);
      }
    },
    [onError]
  );

  useEffect(() => {
    if (!authReady) return;
    void loadGames(scope, user);
  }, [authReady, scope, user, loadGames]);

  const filteredGames = useMemo(() => {
    const q = normalizeSearchText(searchQuery);
    return games.filter((g) => {
      if (methodFilter !== 'all' && g.translationMethod !== methodFilter) return false;
      if (platformFilter !== 'all' && g.platform !== platformFilter) return false;
      if (q) {
        const hay = normalizeSearchText(
          `${g.gameTitle} ${g.fileName} ${g.engineOrFormat} ${g.platform} ${g.authorName} ${g.description}`
        );
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [games, searchQuery, methodFilter, platformFilter]);

  const openPublishModal = () => {
    const guessedTitle = hasFile
      ? fileName.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim()
      : '';
    setPubTitle(guessedTitle);
    setPubPlatform('PC');
    setPubFormat(hasFile ? FORMAT_LABELS[fileFormat].split(' ')[0] : 'BIN');
    setPubFileName(hasFile ? fileName : '');
    setPubVersion('1.0');
    setPubLanguage('pt-BR');
    setPubMethod(defaultMethod);
    setPubVisibility('public');
    setPubAuthor(defaultAuthor || user?.displayName || '');
    setPubUrl('');
    setPubDescription('');
    setPubIncludeEntries(hasFile && translatedCount > 0);
    setPubTotalStrings(hasFile ? strings.length : 0);
    setPubTranslatedStrings(hasFile ? translatedCount : 0);
    setPubBusyLabel(null);
    setShowPublishModal(true);
  };

  const handleSignIn = async () => {
    try {
      await signInWithGoogle();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!/popup-closed-by-user/i.test(msg)) {
        onError('Não foi possível entrar com o Google agora.');
      }
    }
  };

  const handlePublishSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      onError('Entre com sua conta Google para publicar no catálogo.');
      return;
    }

    const entriesToUpload: CatalogPackEntry[] | undefined =
      pubIncludeEntries && hasFile && translatedCount > 0
        ? strings
            .filter((s) => s.translation.trim().length > 0)
            .map((s) => ({ id: s.id, original: s.original, translation: s.translation }))
        : undefined;

    setPubBusyLabel('Preparando envio...');
    try {
      const res = await publishCatalogGame(
        {
          gameTitle: pubTitle,
          platform: pubPlatform,
          engineOrFormat: pubFormat,
          fileName: pubFileName || `${pubTitle.toLowerCase().replace(/\s+/g, '_')}.json`,
          version: pubVersion,
          language: pubLanguage,
          translationMethod: pubMethod,
          description: pubDescription,
          totalStrings: pubTotalStrings,
          translatedStrings: pubTranslatedStrings,
          visibility: pubVisibility,
          externalUrl: pubUrl,
          authorName: pubAuthor || user.displayName || 'Tradutor',
          entries: entriesToUpload,
        },
        (label) => setPubBusyLabel(label)
      );

      setShowPublishModal(false);
      setPubBusyLabel(null);
      onNotify(
        res.truncated
          ? `Jogo "${pubTitle.trim()}" publicado! Foram salvos os primeiros ${res.storedEntries.toLocaleString('pt-BR')} textos (limite do catálogo).`
          : `Jogo "${pubTitle.trim()}" publicado no catálogo${
              res.storedEntries > 0
                ? ` com ${res.storedEntries.toLocaleString('pt-BR')} traduções prontas para baixar!`
                : '!'
            }`
      );
      if (pubVisibility === 'private' && scope !== 'mine') {
        setScope('mine');
      } else {
        await loadGames(scope, user);
      }
    } catch (err) {
      setPubBusyLabel(null);
      onError(formatFriendlyFirestoreError(err));
    }
  };

  const handleDownloadPack = async (game: CatalogGameRecord) => {
    if (!game.hasInlinePack) return;
    setBusyGameId(game.id);
    try {
      const entries = await fetchCatalogPackEntries(game.id);
      if (entries.length === 0) {
        onError('Nenhum texto encontrado para este jogo no catálogo.');
        return;
      }
      const safeName = game.gameTitle.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'jogo';
      triggerJsonDownload(`${safeName}_ptbr_bintext.json`, {
        gameTitle: game.gameTitle,
        fileName: game.fileName,
        version: game.version,
        language: game.language,
        author: game.authorName,
        exportedFrom: 'BinText Catálogo',
        entries,
      });
      if (game.visibility === 'public') {
        void tryIncrementCatalogDownload(game.id);
        setGames((prev) =>
          prev.map((g) => (g.id === game.id ? { ...g, downloads: g.downloads + 1 } : g))
        );
      }
      onNotify(`Tradução de "${game.gameTitle}" baixada (${entries.length.toLocaleString('pt-BR')} frases).`);
    } catch (err) {
      onError(formatFriendlyFirestoreError(err));
    } finally {
      setBusyGameId(null);
    }
  };

  const handleApplyPack = async (game: CatalogGameRecord) => {
    if (!hasFile || !game.hasInlinePack) return;
    setBusyGameId(game.id);
    try {
      const entries = await fetchCatalogPackEntries(game.id);
      if (entries.length === 0) {
        onError('Nenhum texto encontrado para este jogo no catálogo.');
        return;
      }
      const applied = onApplyEntries(entries, game.gameTitle);
      if (applied > 0 && game.visibility === 'public') {
        void tryIncrementCatalogDownload(game.id);
        setGames((prev) =>
          prev.map((g) => (g.id === game.id ? { ...g, downloads: g.downloads + 1 } : g))
        );
      }
    } catch (err) {
      onError(formatFriendlyFirestoreError(err));
    } finally {
      setBusyGameId(null);
    }
  };

  const handleDeleteGame = async (game: CatalogGameRecord) => {
    setBusyGameId(game.id);
    try {
      await deleteCatalogGame(game);
      setGames((prev) => prev.filter((g) => g.id !== game.id));
      setConfirmDeleteId(null);
      onNotify(`"${game.gameTitle}" removido do catálogo.`);
    } catch (err) {
      onError(formatFriendlyFirestoreError(err));
    } finally {
      setBusyGameId(null);
    }
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-[#0F1115]">
      {/* Header & Account Bar */}
      <div className="px-6 py-4 border-b border-[#242934] bg-[#13161D] flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-base font-semibold text-[#F8FAFC]">
            Catálogo de Jogos Traduzidos
          </h1>
          <p className="mt-0.5 text-xs text-[#94A0B2]">
            Busque traduções feitas com o BinText ou publique os seus jogos para a comunidade baixar e aplicar.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {user ? (
            <div className="flex items-center gap-2 px-2.5 py-1.5 rounded-md bg-[#0F1115] border border-[#242934] text-xs text-[#CBD5E1]">
              <span className="truncate max-w-[140px]">{user.displayName || 'Conta Google'}</span>
              <button
                type="button"
                onClick={() => void signOutGoogle()}
                title="Sair"
                className="text-[#94A0B2] hover:text-white cursor-pointer"
                aria-label="Sair da conta Google"
              >
                <LogOut className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={handleSignIn}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-[#2A303D] bg-[#1A1E27] hover:bg-[#232936] text-[#E8ECF1] transition-colors cursor-pointer"
            >
              <LogIn className="w-3.5 h-3.5" />
              Entrar com Google
            </button>
          )}

          <button
            type="button"
            onClick={openPublishModal}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] text-white transition-colors cursor-pointer"
          >
            {hasFile && translatedCount > 0 ? (
              <>
                <Upload className="w-3.5 h-3.5" />
                Publicar jogo atual
              </>
            ) : (
              <>
                <Plus className="w-3.5 h-3.5" />
                Adicionar jogo
              </>
            )}
          </button>
        </div>
      </div>

      {/* Search & Filters Bar */}
      <div className="px-6 py-3 border-b border-[#242934] flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5 flex-1 min-w-[260px]">
          <div className="relative flex-1 max-w-md min-w-[200px]">
            <Search className="w-3.5 h-3.5 text-[#6B768A] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Buscar jogo, formato, plataforma ou autor..."
              className="w-full pl-8 pr-3 py-1.5 text-xs bg-[#151820] border border-[#2A303D] rounded-md text-[#E8ECF1] placeholder:text-[#6B768A] focus:border-[#3B82F6] outline-none"
            />
          </div>

          <div className="flex items-center p-0.5 bg-[#151820] border border-[#2A303D] rounded-md">
            <button
              type="button"
              onClick={() => setScope('public')}
              className={`px-2.5 py-1 text-xs rounded transition-colors whitespace-nowrap cursor-pointer ${
                scope === 'public'
                  ? 'bg-[#252B38] text-[#F8FAFC] font-medium'
                  : 'text-[#94A0B2] hover:text-[#E8ECF1]'
              }`}
            >
              Públicos
            </button>
            <button
              type="button"
              onClick={() => setScope('mine')}
              className={`px-2.5 py-1 text-xs rounded transition-colors whitespace-nowrap cursor-pointer ${
                scope === 'mine'
                  ? 'bg-[#252B38] text-[#F8FAFC] font-medium'
                  : 'text-[#94A0B2] hover:text-[#E8ECF1]'
              }`}
            >
              Meus envios
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Filtrar plataforma"
            value={platformFilter}
            onChange={(e) => setPlatformFilter(e.target.value as 'all' | CatalogPlatform)}
            className="px-2.5 py-1.5 text-xs bg-[#151820] border border-[#2A303D] rounded-md text-[#E8ECF1] outline-none cursor-pointer"
          >
            <option value="all">Todas plataformas</option>
            {CATALOG_PLATFORMS.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>

          <select
            aria-label="Filtrar método"
            value={methodFilter}
            onChange={(e) => setMethodFilter(e.target.value as 'all' | CatalogMethod)}
            className="px-2.5 py-1.5 text-xs bg-[#151820] border border-[#2A303D] rounded-md text-[#E8ECF1] outline-none cursor-pointer"
          >
            <option value="all">Todos métodos</option>
            {(Object.keys(CATALOG_METHOD_LABELS) as CatalogMethod[]).map((m) => (
              <option key={m} value={m}>
                {CATALOG_METHOD_LABELS[m]}
              </option>
            ))}
          </select>

          <button
            type="button"
            disabled={loading}
            onClick={() => void loadGames(scope, user)}
            title="Atualizar lista"
            className="p-1.5 rounded-md border border-[#2A303D] bg-[#151820] hover:bg-[#1E232E] text-[#CBD5E1] disabled:opacity-45 cursor-pointer"
            aria-label="Atualizar catálogo"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Results Grid */}
      <div className="flex-1 overflow-auto p-6">
        {scope === 'mine' && !user ? (
          <div className="max-w-md mx-auto py-16 text-center">
            <p className="text-sm font-medium text-[#E8ECF1]">
              Entre para ver e gerenciar seus jogos publicados
            </p>
            <p className="mt-1.5 text-xs text-[#94A0B2]">
              A busca pública funciona sem login, e a conta Google serve apenas para salvar ou remover seus envios.
            </p>
            <button
              type="button"
              onClick={handleSignIn}
              className="mt-4 inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] text-white cursor-pointer"
            >
              <LogIn className="w-3.5 h-3.5" />
              Entrar com Google
            </button>
          </div>
        ) : loading ? (
          <div className="py-20 flex flex-col items-center justify-center text-xs text-[#94A0B2] gap-2.5">
            <Loader2 className="w-5 h-5 animate-spin text-[#60A5FA]" />
            <span>Carregando catálogo de jogos...</span>
          </div>
        ) : filteredGames.length === 0 ? (
          <div className="max-w-md mx-auto py-16 text-center">
            <p className="text-sm font-medium text-[#E8ECF1]">
              {games.length === 0
                ? 'Nenhum jogo publicado ainda'
                : 'Nenhum jogo encontrado para essa busca'}
            </p>
            <p className="mt-1.5 text-xs text-[#94A0B2] leading-relaxed">
              {games.length === 0
                ? 'Publique o primeiro jogo que você acabou de traduzir para deixar salvo na nuvem e pesquisável a qualquer hora.'
                : 'Tente buscar por outro nome ou limpe os filtros de plataforma e método.'}
            </p>
            <div className="mt-4 flex items-center justify-center gap-2.5">
              {games.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setMethodFilter('all');
                    setPlatformFilter('all');
                  }}
                  className="px-3.5 py-2 text-xs font-medium rounded-md border border-[#2A303D] bg-[#1A1E27] hover:bg-[#232936] text-[#E8ECF1] cursor-pointer"
                >
                  Limpar busca
                </button>
              )}
              <button
                type="button"
                onClick={openPublishModal}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] text-white cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                {hasFile && translatedCount > 0 ? 'Publicar jogo atual' : 'Adicionar jogo'}
              </button>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 max-w-7xl mx-auto">
            {filteredGames.map((game) => {
              const pct =
                game.totalStrings > 0
                  ? Math.min(100, Math.round((game.translatedStrings / game.totalStrings) * 100))
                  : game.hasInlinePack
                    ? 100
                    : 0;
              const isOwner = Boolean(user && user.uid === game.ownerId);
              const isBusy = busyGameId === game.id;

              return (
                <article
                  key={game.id}
                  className="flex flex-col justify-between p-4 rounded-lg border border-[#242934] bg-[#13161D] hover:border-[#363E4F] transition-colors"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h3 className="text-sm font-semibold text-[#F8FAFC] truncate">
                          {game.gameTitle}
                        </h3>
                        <p className="mt-0.5 text-[11px] text-[#94A0B2] font-mono truncate">
                          {game.platform} · {game.engineOrFormat} · v{game.version} · {game.language}
                        </p>
                      </div>
                      <span className="shrink-0 text-[11px] font-medium px-2 py-0.5 rounded bg-[#1E232E] text-[#CBD5E1] border border-[#2A303D]">
                        {game.visibility === 'private' ? 'Privado' : CATALOG_METHOD_LABELS[game.translationMethod]}
                      </span>
                    </div>

                    {game.fileName && (
                      <p className="mt-2 text-[11px] font-mono text-[#6B768A] truncate">
                        Arquivo: {game.fileName}
                      </p>
                    )}

                    {game.description && (
                      <p className="mt-2 text-xs text-[#CBD5E1] leading-relaxed line-clamp-3">
                        {game.description}
                      </p>
                    )}

                    <div className="mt-3">
                      <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-[#94A0B2] mb-1">
                        <span>
                          {game.translatedStrings.toLocaleString('pt-BR')} /{' '}
                          {game.totalStrings.toLocaleString('pt-BR')} traduzidas
                        </span>
                        <span>{pct}%</span>
                      </div>
                      <div className="h-1.5 w-full bg-[#0F1115] rounded-full overflow-hidden">
                        <div
                          className="h-full bg-[#2563EB]"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>

                    <div className="mt-2.5 flex items-center justify-between text-[11px] text-[#6B768A]">
                      <span className="truncate">Por {game.authorName}</span>
                      <span className="font-mono tabular-nums shrink-0">
                        {game.downloads} {game.downloads === 1 ? 'uso' : 'usos'}
                      </span>
                    </div>
                  </div>

                  <div className="mt-4 pt-3 border-t border-[#202531] flex flex-wrap items-center gap-2">
                    {game.hasInlinePack && hasFile && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleApplyPack(game)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-45 text-white cursor-pointer"
                      >
                        {isBusy ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <FolderInput className="w-3.5 h-3.5" />
                        )}
                        Aplicar
                      </button>
                    )}

                    {game.hasInlinePack && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleDownloadPack(game)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border border-[#2A303D] bg-[#1A1E27] hover:bg-[#232936] text-[#E8ECF1] disabled:opacity-45 cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        Baixar JSON
                      </button>
                    )}

                    {game.externalUrl && (
                      <a
                        href={game.externalUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border border-[#2A303D] bg-[#1A1E27] hover:bg-[#232936] text-[#E8ECF1]"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        Abrir link
                      </a>
                    )}

                    {isOwner && (
                      confirmDeleteId === game.id ? (
                        <div className="ml-auto flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleDeleteGame(game)}
                            className="px-2 py-1 text-[11px] font-medium rounded bg-[#DC2626] hover:bg-[#B91C1C] text-white cursor-pointer"
                          >
                            Confirmar
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="px-2 py-1 text-[11px] rounded border border-[#2A303D] text-[#94A0B2] hover:text-white cursor-pointer"
                          >
                            Cancelar
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(game.id)}
                          title="Excluir este jogo do catálogo"
                          className="ml-auto p-1.5 rounded-md text-[#94A0B2] hover:text-[#F87171] hover:bg-[#DC2626]/10 cursor-pointer"
                          aria-label="Excluir jogo"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>

      {/* Publish / Add Game Modal */}
      {showPublishModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-xs"
          onClick={() => !pubBusyLabel && setShowPublishModal(false)}
        >
          <div
            className="w-full max-w-lg max-h-[90vh] flex flex-col rounded-lg border border-[#2A303D] bg-[#151820] shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-[#242934]">
              <h2 className="text-sm font-semibold text-[#F8FAFC]">
                {hasFile && translatedCount > 0 ? 'Publicar tradução no catálogo' : 'Adicionar jogo traduzido'}
              </h2>
              <button
                type="button"
                disabled={Boolean(pubBusyLabel)}
                onClick={() => setShowPublishModal(false)}
                className="text-[#94A0B2] hover:text-white cursor-pointer"
                aria-label="Fechar"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {!user ? (
              <div className="px-5 py-10 text-center space-y-3">
                <p className="text-sm text-[#E8ECF1] font-medium">
                  Entre com sua conta Google para publicar
                </p>
                <p className="text-xs text-[#94A0B2] max-w-sm mx-auto leading-relaxed">
                  Seu email nunca é exibido no catálogo — apenas o apelido que você escolher.
                </p>
                <button
                  type="button"
                  onClick={handleSignIn}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] text-white cursor-pointer"
                >
                  <LogIn className="w-3.5 h-3.5" />
                  Entrar com Google
                </button>
              </div>
            ) : (
              <form onSubmit={handlePublishSubmit} className="flex-1 flex flex-col min-h-0">
                <div className="flex-1 overflow-auto px-5 py-4 space-y-3 text-xs">
                  <div>
                    <label className="block text-[#CBD5E1] mb-1">Nome do jogo *</label>
                    <input
                      type="text"
                      required
                      maxLength={120}
                      value={pubTitle}
                      onChange={(e) => setPubTitle(e.target.value)}
                      placeholder="Ex: Hollow Knight, Stardew Valley..."
                      className="w-full px-3 py-1.5 rounded-md bg-[#0F1115] border border-[#2A303D] focus:border-[#3B82F6] text-[#F1F5F9] outline-none"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[#CBD5E1] mb-1">Plataforma</label>
                      <select
                        value={pubPlatform}
                        onChange={(e) => setPubPlatform(e.target.value as CatalogPlatform)}
                        className="w-full px-2.5 py-1.5 rounded-md bg-[#0F1115] border border-[#2A303D] text-[#F1F5F9] outline-none cursor-pointer"
                      >
                        {CATALOG_PLATFORMS.map((p) => (
                          <option key={p} value={p}>
                            {p}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[#CBD5E1] mb-1">Formato / Engine</label>
                      <input
                        type="text"
                        required
                        maxLength={40}
                        value={pubFormat}
                        onChange={(e) => setPubFormat(e.target.value)}
                        placeholder="BIN, JSON, Ren'Py..."
                        className="w-full px-3 py-1.5 rounded-md bg-[#0F1115] border border-[#2A303D] focus:border-[#3B82F6] text-[#F1F5F9] outline-none"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[#CBD5E1] mb-1">Versão</label>
                      <input
                        type="text"
                        required
                        maxLength={30}
                        value={pubVersion}
                        onChange={(e) => setPubVersion(e.target.value)}
                        placeholder="1.0"
                        className="w-full px-3 py-1.5 rounded-md bg-[#0F1115] border border-[#2A303D] focus:border-[#3B82F6] text-[#F1F5F9] outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[#CBD5E1] mb-1">Idioma</label>
                      <input
                        type="text"
                        required
                        maxLength={40}
                        value={pubLanguage}
                        onChange={(e) => setPubLanguage(e.target.value)}
                        placeholder="pt-BR"
                        className="w-full px-3 py-1.5 rounded-md bg-[#0F1115] border border-[#2A303D] focus:border-[#3B82F6] text-[#F1F5F9] outline-none"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[#CBD5E1] mb-1">Método</label>
                      <select
                        value={pubMethod}
                        onChange={(e) => setPubMethod(e.target.value as CatalogMethod)}
                        className="w-full px-2.5 py-1.5 rounded-md bg-[#0F1115] border border-[#2A303D] text-[#F1F5F9] outline-none cursor-pointer"
                      >
                        {(Object.keys(CATALOG_METHOD_LABELS) as CatalogMethod[]).map((m) => (
                          <option key={m} value={m}>
                            {CATALOG_METHOD_LABELS[m]}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[#CBD5E1] mb-1">Visibilidade</label>
                      <select
                        value={pubVisibility}
                        onChange={(e) => setPubVisibility(e.target.value as 'public' | 'private')}
                        className="w-full px-2.5 py-1.5 rounded-md bg-[#0F1115] border border-[#2A303D] text-[#F1F5F9] outline-none cursor-pointer"
                      >
                        <option value="public">Público (aparece na busca)</option>
                        <option value="private">Privado (só eu vejo)</option>
                      </select>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[#CBD5E1] mb-1">Arquivo de idioma</label>
                      <input
                        type="text"
                        maxLength={160}
                        value={pubFileName}
                        onChange={(e) => setPubFileName(e.target.value)}
                        placeholder="Ex: language.bin"
                        className="w-full px-3 py-1.5 rounded-md bg-[#0F1115] border border-[#2A303D] focus:border-[#3B82F6] text-[#F1F5F9] outline-none font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-[#CBD5E1] mb-1">Seu apelido</label>
                      <input
                        type="text"
                        required
                        maxLength={60}
                        value={pubAuthor}
                        onChange={(e) => setPubAuthor(e.target.value)}
                        placeholder="Seu nick público"
                        className="w-full px-3 py-1.5 rounded-md bg-[#0F1115] border border-[#2A303D] focus:border-[#3B82F6] text-[#F1F5F9] outline-none"
                      />
                    </div>
                  </div>

                  {(!hasFile || translatedCount === 0) && (
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[#CBD5E1] mb-1">Total de strings</label>
                        <input
                          type="number"
                          min={0}
                          max={500000}
                          value={pubTotalStrings}
                          onChange={(e) => setPubTotalStrings(Number(e.target.value) || 0)}
                          className="w-full px-3 py-1.5 rounded-md bg-[#0F1115] border border-[#2A303D] text-[#F1F5F9] outline-none font-mono"
                        />
                      </div>
                      <div>
                        <label className="block text-[#CBD5E1] mb-1">Strings traduzidas</label>
                        <input
                          type="number"
                          min={0}
                          max={500000}
                          value={pubTranslatedStrings}
                          onChange={(e) => setPubTranslatedStrings(Number(e.target.value) || 0)}
                          className="w-full px-3 py-1.5 rounded-md bg-[#0F1115] border border-[#2A303D] text-[#F1F5F9] outline-none font-mono"
                        />
                      </div>
                    </div>
                  )}

                  <div>
                    <label className="block text-[#CBD5E1] mb-1">Link externo (opcional)</label>
                    <input
                      type="url"
                      maxLength={300}
                      value={pubUrl}
                      onChange={(e) => setPubUrl(e.target.value)}
                      placeholder="https://... (Drive, GitHub, Nexus...)"
                      className="w-full px-3 py-1.5 rounded-md bg-[#0F1115] border border-[#2A303D] focus:border-[#3B82F6] text-[#F1F5F9] outline-none"
                    />
                  </div>

                  <div>
                    <label className="block text-[#CBD5E1] mb-1">Notas / como instalar (opcional)</label>
                    <textarea
                      rows={3}
                      maxLength={600}
                      value={pubDescription}
                      onChange={(e) => setPubDescription(e.target.value)}
                      placeholder="Ex: Substitua o arquivo dentro da pasta /Data/Lang/ e faça backup."
                      className="w-full px-3 py-1.5 rounded-md bg-[#0F1115] border border-[#2A303D] focus:border-[#3B82F6] text-[#F1F5F9] outline-none resize-y"
                    />
                  </div>

                  {hasFile && translatedCount > 0 && (
                    <label className="flex items-start gap-2.5 p-3 rounded-md bg-[#0F1115] border border-[#242934] text-[#CBD5E1] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={pubIncludeEntries}
                        onChange={(e) => setPubIncludeEntries(e.target.checked)}
                        className="mt-0.5 accent-[#2563EB] cursor-pointer"
                      />
                      <span>
                        Incluir as{' '}
                        <strong className="text-[#F8FAFC]">
                          {translatedCount.toLocaleString('pt-BR')} frases traduzidas
                        </strong>{' '}
                        deste arquivo para que qualquer pessoa possa baixar ou aplicar direto no BinText.
                      </span>
                    </label>
                  )}
                </div>

                <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-t border-[#242934] bg-[#13161D]">
                  <span className="text-xs text-[#94A0B2] inline-flex items-center gap-2">
                    {pubBusyLabel && (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-[#60A5FA]" />
                        {pubBusyLabel}
                      </>
                    )}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={Boolean(pubBusyLabel)}
                      onClick={() => setShowPublishModal(false)}
                      className="px-3.5 py-1.5 text-xs font-medium rounded-md border border-[#2A303D] bg-[#1A1E27] hover:bg-[#232936] text-[#CBD5E1] disabled:opacity-45 cursor-pointer"
                    >
                      Cancelar
                    </button>
                    <button
                      type="submit"
                      disabled={Boolean(pubBusyLabel) || !pubTitle.trim()}
                      className="px-3.5 py-1.5 text-xs font-medium rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-45 text-white cursor-pointer"
                    >
                      Publicar
                    </button>
                  </div>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
