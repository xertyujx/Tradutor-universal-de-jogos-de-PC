export type StringStatus = "pending" | "translated" | "review" | "approved";

export type StringCategory =
  | "Diálogo"
  | "Interface"
  | "Item"
  | "Missão"
  | "Sistema";

export type PreviewMode = "dialogue" | "hud" | "tooltip";

export interface LocalizationEntry {
  id: string;
  key: string;
  source: string;
  target: string;
  status: StringStatus;
  category: StringCategory;
  speaker?: string;
  context?: string;
  maxChars?: number;
  aiNote?: string;
  updatedAt: number;
}

export interface GlossaryTerm {
  id: string;
  source: string;
  target: string;
  category: string;
  doNotTranslate: boolean;
  note?: string;
}

export interface GameProject {
  id: string;
  name: string;
  studio?: string;
  genre: string;
  platform: string;
  sourceLang: string;
  targetLang: string;
  tone: string;
  styleNotes: string;
  accentColor: string;
  entries: LocalizationEntry[];
  glossary: GlossaryTerm[];
  createdAt: number;
  updatedAt: number;
}

export interface SuggestionOption {
  label: string;
  text: string;
  rationale: string;
}

export interface SuggestionResponse {
  analysis: string;
  suggestions: SuggestionOption[];
}

export type ActiveView = "editor" | "glossary" | "settings";

export type EntryFilter =
  | "all"
  | "pending"
  | "translated"
  | "review"
  | "approved"
  | "issues";
