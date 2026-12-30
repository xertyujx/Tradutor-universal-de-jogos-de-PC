export type UiLang = 'pt' | 'en' | 'es';

export interface TargetLanguageOption {
  code: string;
  googleCode: string;
  label: string;
  aiName: string;
  fileSuffix: string;
}

export const TARGET_LANGUAGES: TargetLanguageOption[] = [
  { code: 'pt-BR', googleCode: 'pt', label: 'Português (BR)', aiName: 'Português do Brasil (pt-BR)', fileSuffix: 'ptbr' },
  { code: 'pt-PT', googleCode: 'pt', label: 'Português (PT)', aiName: 'Português Europeu (pt-PT)', fileSuffix: 'ptpt' },
  { code: 'en', googleCode: 'en', label: 'English', aiName: 'English (US)', fileSuffix: 'en' },
  { code: 'es', googleCode: 'es', label: 'Español', aiName: 'Español (Latinoamérica / Neutro)', fileSuffix: 'es' },
  { code: 'fr', googleCode: 'fr', label: 'Français', aiName: 'Français', fileSuffix: 'fr' },
  { code: 'de', googleCode: 'de', label: 'Deutsch', aiName: 'Deutsch', fileSuffix: 'de' },
  { code: 'it', googleCode: 'it', label: 'Italiano', aiName: 'Italiano', fileSuffix: 'it' },
  { code: 'ru', googleCode: 'ru', label: 'Русский', aiName: 'Russian (Русский)', fileSuffix: 'ru' },
  { code: 'ja', googleCode: 'ja', label: '日本語', aiName: 'Japanese (日本語)', fileSuffix: 'ja' },
  { code: 'zh-CN', googleCode: 'zh-CN', label: '中文 (简体)', aiName: 'Simplified Chinese (简体中文)', fileSuffix: 'zhcn' },
  { code: 'zh-TW', googleCode: 'zh-TW', label: '中文 (繁體)', aiName: 'Traditional Chinese (繁體中文)', fileSuffix: 'zhtw' },
  { code: 'ko', googleCode: 'ko', label: '한국어', aiName: 'Korean (한국어)', fileSuffix: 'ko' },
  { code: 'pl', googleCode: 'pl', label: 'Polski', aiName: 'Polish (Polski)', fileSuffix: 'pl' },
  { code: 'tr', googleCode: 'tr', label: 'Türkçe', aiName: 'Turkish (Türkçe)', fileSuffix: 'tr' },
];

export function getTargetLanguage(code: string): TargetLanguageOption {
  return TARGET_LANGUAGES.find((l) => l.code === code) ?? TARGET_LANGUAGES[0];
}

export function detectInitialUiLang(): UiLang {
  try {
    const saved = localStorage.getItem('bintext:ui-lang');
    if (saved === 'pt' || saved === 'en' || saved === 'es') return saved;
  } catch {
    // ignore storage errors
  }
  if (typeof navigator !== 'undefined' && navigator.language) {
    const nav = navigator.language.toLowerCase();
    if (nav.startsWith('pt')) return 'pt';
    if (nav.startsWith('es')) return 'es';
    if (nav.startsWith('en')) return 'en';
  }
  return 'pt';
}

export function detectInitialTargetLang(uiLang: UiLang): string {
  try {
    const saved = localStorage.getItem('bintext:target-lang');
    if (saved && TARGET_LANGUAGES.some((l) => l.code === saved)) return saved;
  } catch {
    // ignore storage errors
  }
  if (uiLang === 'en') return 'en';
  if (uiLang === 'es') return 'es';
  return 'pt-BR';
}

export const UI_LANG_LABELS: Record<UiLang, string> = {
  pt: 'PT',
  en: 'EN',
  es: 'ES',
};

export interface UiDictionary {
  tagline: string;
  tabStrings: string;
  tabHex: string;
  tabDiagnostics: string;
  tabCatalog: string;
  tabCommunity: string;
  exportBtn: string;
  heroTitle: string;
  heroDesc: string;
  dropzoneCta: string;
  sampleBin: string;
  sampleJson: string;
  extractRarHint: string;
  feat1Title: string;
  feat1Desc: string;
  feat2Title: string;
  feat2Desc: string;
  feat3Title: string;
  feat3Desc: string;
  translatedLabel: string;
  overflowLabel: string;
  changeFile: string;
  searchBin: string;
  searchText: string;
  filterAll: string;
  filterPending: string;
  filterTranslated: string;
  filterReviewed: string;
  filterApproved: string;
  filterOverflow: string;
  modeAi: string;
  modeGoogle: string;
  modeManual: string;
  targetLangLabel: string;
  uiLangAria: string;
  optionsBtn: string;
  importBtn: string;
  clearBtn: string;
  replicateBtn: string;
  fixLimitBtn: string;
  nextPendingBtn: string;
  translatePageBtn: string;
  translateAllBtn: string;
  colOffset: string;
  colKey: string;
  colOriginal: string;
  colTranslation: string;
  colBytes: string;
  colActions: string;
  translationPlaceholder: string;
  noResultsTitle: string;
  clearFiltersBtn: string;
  openDiagnosticsBtn: string;
  adaptTitle: string;
  adaptOfflineHeader: string;
  adaptAiHeader: string;
  adaptGenerateBtn: string;
  adaptApplyBtn: string;
  adaptCloseAria: string;
  exportModalTitle: string;
}

export const UI_STRINGS: Record<UiLang, UiDictionary> = {
  pt: {
    tagline: 'Tradutor de arquivos de jogos',
    tabStrings: 'Textos',
    tabHex: 'Hexadecimal',
    tabDiagnostics: 'Diagnóstico',
    tabCatalog: 'Catálogo',
    tabCommunity: 'Comunidade',
    exportBtn: 'Exportar arquivo',
    heroTitle: 'Traduza arquivos de jogos para qualquer idioma',
    heroDesc:
      'Inspecione, extraia, traduza e reempacote arquivos de jogos no navegador — mantendo estrutura, tags e ponteiros intactos.',
    dropzoneCta: 'Clique para escolher ou arraste o arquivo aqui',
    sampleBin: 'Testar com .bin de exemplo',
    sampleJson: 'Testar com .json de exemplo',
    extractRarHint: 'Extraia .rar antes de enviar',
    feat1Title: 'Todos os formatos de jogos',
    feat1Desc:
      'Lê containers binários (Unreal .locres, Nintendo .msbt/.bmg, FromSoft .fmg, CosmosTextDB) e mais de 20 formatos de texto e legendas, exportando no mesmo formato.',
    feat2Title: 'Auto-tradução com limite',
    feat2Desc:
      'Traduz o arquivo inteiro em lotes, recalcula ponteiros automaticamente em containers binários e encurta frases quando o formato exige tamanho fixo.',
    feat3Title: 'Descompressão e hex',
    feat3Desc:
      'Detecta GZIP/Zlib e arquivos binários mesmo com extensão .json ou .bim, mantém tokens como %s e {0} e inclui inspetor hexadecimal.',
    translatedLabel: 'traduzidas',
    overflowLabel: 'acima do limite',
    changeFile: 'Trocar arquivo',
    searchBin: 'Buscar texto ou offset...',
    searchText: 'Buscar texto ou chave...',
    filterAll: 'Todas',
    filterPending: 'Pendentes',
    filterTranslated: 'Traduzidas',
    filterReviewed: 'Revisadas',
    filterApproved: 'Aprovadas',
    filterOverflow: 'Excedeu',
    modeAi: 'Com IA',
    modeGoogle: 'Com Google',
    modeManual: 'Manual',
    targetLangLabel: 'Idioma da tradução',
    uiLangAria: 'Idioma da interface',
    optionsBtn: 'Opções',
    importBtn: 'Importar',
    clearBtn: 'Limpar',
    replicateBtn: 'Replicar repetidas',
    fixLimitBtn: 'Corrigir limite',
    nextPendingBtn: 'Próxima pendente',
    translatePageBtn: 'Traduzir página',
    translateAllBtn: 'Traduzir tudo',
    colOffset: 'Offset',
    colKey: 'Chave / Linha',
    colOriginal: 'Original',
    colTranslation: 'Tradução',
    colBytes: 'Bytes',
    colActions: 'Ações',
    translationPlaceholder: 'Digite a tradução...',
    noResultsTitle: 'Nenhuma string encontrada com esses filtros',
    clearFiltersBtn: 'Limpar filtros',
    openDiagnosticsBtn: 'Abrir diagnóstico',
    adaptTitle: 'Adaptar frase com segurança',
    adaptOfflineHeader: 'Opções gratuitas (offline — zero custo)',
    adaptAiHeader: 'Opções com IA (opcional)',
    adaptGenerateBtn: 'Gerar 3 opções com IA',
    adaptApplyBtn: 'Aplicar esta versão',
    adaptCloseAria: 'Fechar janela',
    exportModalTitle: 'Aplicar e exportar arquivo traduzido',
  },
  en: {
    tagline: 'Game file translator',
    tabStrings: 'Strings',
    tabHex: 'Hex View',
    tabDiagnostics: 'Diagnostics',
    tabCatalog: 'Catalog',
    tabCommunity: 'Community',
    exportBtn: 'Export file',
    heroTitle: 'Translate game files into any language',
    heroDesc:
      'Inspect, extract, translate, and repack game text files right in your browser — keeping structure, tags, and pointers intact.',
    dropzoneCta: 'Click to choose or drag your file here',
    sampleBin: 'Try sample .bin file',
    sampleJson: 'Try sample .json file',
    extractRarHint: 'Extract .rar archives first',
    feat1Title: 'All game formats',
    feat1Desc:
      'Reads binary containers (Unreal .locres, Nintendo .msbt/.bmg, FromSoft .fmg, CosmosTextDB) plus 20+ text and subtitle formats, exporting in the exact same format.',
    feat2Title: 'Safe auto-translation',
    feat2Desc:
      'Translates in batches, automatically rebuilds pointers for binary containers, and shortens lines when fixed byte limits apply.',
    feat3Title: 'Decompression & hex',
    feat3Desc:
      'Detects GZIP/Zlib and binary files even with .json or .bim extensions, preserves tokens like %s and {0}, and includes a hex inspector.',
    translatedLabel: 'translated',
    overflowLabel: 'over byte limit',
    changeFile: 'Change file',
    searchBin: 'Search text or offset...',
    searchText: 'Search text or key...',
    filterAll: 'All',
    filterPending: 'Pending',
    filterTranslated: 'Translated',
    filterReviewed: 'Reviewed',
    filterApproved: 'Approved',
    filterOverflow: 'Over limit',
    modeAi: 'AI',
    modeGoogle: 'Google',
    modeManual: 'Manual',
    targetLangLabel: 'Target language',
    uiLangAria: 'Interface language',
    optionsBtn: 'Options',
    importBtn: 'Import',
    clearBtn: 'Clear',
    replicateBtn: 'Fill duplicates',
    fixLimitBtn: 'Fix limit',
    nextPendingBtn: 'Next pending',
    translatePageBtn: 'Translate page',
    translateAllBtn: 'Translate all',
    colOffset: 'Offset',
    colKey: 'Key / Line',
    colOriginal: 'Original',
    colTranslation: 'Translation',
    colBytes: 'Bytes',
    colActions: 'Actions',
    translationPlaceholder: 'Type translation...',
    noResultsTitle: 'No strings found with these filters',
    clearFiltersBtn: 'Clear filters',
    openDiagnosticsBtn: 'Open diagnostics',
    adaptTitle: 'Safely adapt phrase',
    adaptOfflineHeader: 'Free options (offline — zero cost)',
    adaptAiHeader: 'AI options (optional)',
    adaptGenerateBtn: 'Generate 3 AI options',
    adaptApplyBtn: 'Apply this version',
    adaptCloseAria: 'Close window',
    exportModalTitle: 'Apply and export translated file',
  },
  es: {
    tagline: 'Traductor de archivos de juegos',
    tabStrings: 'Textos',
    tabHex: 'Hexadecimal',
    tabDiagnostics: 'Diagnóstico',
    tabCatalog: 'Catálogo',
    tabCommunity: 'Comunidad',
    exportBtn: 'Exportar archivo',
    heroTitle: 'Traduce archivos de juegos a cualquier idioma',
    heroDesc:
      'Inspecciona, extrae, traduce y reempaqueta archivos de juegos en el navegador — manteniendo estructura, etiquetas y punteros intactos.',
    dropzoneCta: 'Haz clic para elegir o arrastra el archivo aquí',
    sampleBin: 'Probar con .bin de ejemplo',
    sampleJson: 'Probar con .json de ejemplo',
    extractRarHint: 'Extrae .rar antes de subir',
    feat1Title: 'Todos los formatos de juegos',
    feat1Desc:
      'Lee contenedores binarios (Unreal .locres, Nintendo .msbt/.bmg, FromSoft .fmg, CosmosTextDB) y más de 20 formatos de texto y subtítulos, exportando en el mismo formato.',
    feat2Title: 'Autotraducción segura',
    feat2Desc:
      'Traduce por lotes, recalcula punteros automáticamente en contenedores binarios y acorta frases cuando hay límite fijo de bytes.',
    feat3Title: 'Descompresión y hex',
    feat3Desc:
      'Detecta GZIP/Zlib y archivos binarios incluso con extensión .json o .bim, protege tokens como %s y {0} e incluye inspector hexadecimal.',
    translatedLabel: 'traducidas',
    overflowLabel: 'sobre el límite',
    changeFile: 'Cambiar archivo',
    searchBin: 'Buscar texto u offset...',
    searchText: 'Buscar texto o clave...',
    filterAll: 'Todas',
    filterPending: 'Pendientes',
    filterTranslated: 'Traducidas',
    filterReviewed: 'Revisadas',
    filterApproved: 'Aprobadas',
    filterOverflow: 'Excede',
    modeAi: 'Con IA',
    modeGoogle: 'Con Google',
    modeManual: 'Manual',
    targetLangLabel: 'Idioma de destino',
    uiLangAria: 'Idioma de la interfaz',
    optionsBtn: 'Opciones',
    importBtn: 'Importar',
    clearBtn: 'Limpiar',
    replicateBtn: 'Rellenar repetidas',
    fixLimitBtn: 'Ajustar límite',
    nextPendingBtn: 'Siguiente pendiente',
    translatePageBtn: 'Traducir página',
    translateAllBtn: 'Traducir todo',
    colOffset: 'Offset',
    colKey: 'Clave / Línea',
    colOriginal: 'Original',
    colTranslation: 'Traducción',
    colBytes: 'Bytes',
    colActions: 'Acciones',
    translationPlaceholder: 'Escribe la traducción...',
    noResultsTitle: 'No se encontraron textos con estos filtros',
    clearFiltersBtn: 'Limpiar filtros',
    openDiagnosticsBtn: 'Abrir diagnóstico',
    adaptTitle: 'Adaptar frase con seguridad',
    adaptOfflineHeader: 'Opciones gratuitas (offline — sin costo)',
    adaptAiHeader: 'Opciones con IA (opcional)',
    adaptGenerateBtn: 'Generar 3 opciones con IA',
    adaptApplyBtn: 'Aplicar esta versión',
    adaptCloseAria: 'Cerrar ventana',
    exportModalTitle: 'Aplicar y exportar archivo traducido',
  },
};
