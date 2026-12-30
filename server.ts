import express, { type Request, type Response } from 'express';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { GoogleGenAI } from '@google/genai';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.use(express.json({ limit: '5mb' }));

const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
const rawModelEnv = (process.env.GEMINI_MODEL || '').trim();
const GEMINI_MODEL =
  rawModelEnv && /^[a-zA-Z0-9._-]+$/.test(rawModelEnv) ? rawModelEnv : DEFAULT_GEMINI_MODEL;

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

interface TranslateItemInput {
  id: string;
  text: string;
  maxBytes: number;
  currentTranslation?: string;
  currentBytes?: number;
}

interface GlossaryInput {
  source: string;
  target: string;
  doNotTranslate?: boolean;
}

interface TranslateBody {
  strings: TranslateItemInput[];
  targetLang?: string;
  gameContext?: string;
  stripAccents?: boolean;
  strictLimit?: boolean;
  shortenMode?: boolean;
  encoding?: string;
  glossary?: GlossaryInput[];
}

app.post('/api/translate', async (req: Request, res: Response) => {
  try {
    const body = req.body as TranslateBody;
    if (!body || !Array.isArray(body.strings) || body.strings.length === 0) {
      res.status(400).json({ error: 'Envie pelo menos uma string para traduzir.' });
      return;
    }

    if (body.strings.length > 40) {
      res.status(400).json({ error: 'O limite por lote é de 40 strings.' });
      return;
    }

    const sanitized = body.strings
      .filter((item) => item && typeof item.id === 'string' && typeof item.text === 'string')
      .map((item) => ({
        id: item.id,
        text: item.text.slice(0, 4000),
        maxBytes: Math.max(1, Number(item.maxBytes) || item.text.length),
        ...(typeof item.currentTranslation === 'string'
          ? { currentTranslation: item.currentTranslation.slice(0, 4000) }
          : {}),
        ...(typeof item.currentBytes === 'number' ? { currentBytes: item.currentBytes } : {}),
      }));

    if (sanitized.length === 0) {
      res.status(400).json({ error: 'Nenhuma string válida encontrada no lote.' });
      return;
    }

    if (!process.env.GEMINI_API_KEY) {
      res.status(500).json({
        error: 'A chave de tradução não está configurada no painel Settings > Secrets.',
      });
      return;
    }

    const targetLang =
      typeof body.targetLang === 'string' && body.targetLang.trim()
        ? body.targetLang.trim().slice(0, 60)
        : 'Português do Brasil (pt-BR)';
    const gameContext =
      typeof body.gameContext === 'string' && body.gameContext.trim()
        ? body.gameContext.trim().slice(0, 300)
        : '';
    const stripAccents = Boolean(body.stripAccents);
    const strictLimit = Boolean(body.strictLimit);
    const shortenMode = Boolean(body.shortenMode);
    const encoding = typeof body.encoding === 'string' ? body.encoding.slice(0, 20) : 'utf8';

    // Only inject glossary terms that actually appear in this batch to keep latency & tokens low
    const batchTextLower = sanitized
      .map((s) => `${s.text} ${s.currentTranslation ?? ''}`)
      .join('\n')
      .toLowerCase();
    const activeGlossary = Array.isArray(body.glossary)
      ? body.glossary
          .filter(
            (g): g is GlossaryInput =>
              Boolean(g) &&
              typeof g.source === 'string' &&
              g.source.trim().length > 0 &&
              batchTextLower.includes(g.source.trim().toLowerCase())
          )
          .slice(0, 40)
          .map((g) => {
            const src = g.source.trim().slice(0, 80);
            if (g.doNotTranslate) return `- "${src}" -> manter "${src}" (não traduzir)`;
            const tgt = typeof g.target === 'string' ? g.target.trim().slice(0, 80) : src;
            return `- "${src}" -> "${tgt}"`;
          })
      : [];
    const glossaryBlock =
      activeGlossary.length > 0
        ? `Glossário obrigatório da comunidade (siga exatamente):\n${activeGlossary.join('\n')}`
        : '';

    const byteRule =
      encoding === 'utf16le' || encoding === 'utf16be'
        ? `Codificação ${encoding}: CADA caractere ocupa EXATAMENTE 2 bytes (portanto o limite em caracteres é maxBytes / 2).`
        : encoding === 'win1252' || encoding === 'ascii'
          ? `Codificação ${encoding}: cada caractere ocupa 1 byte.`
          : `Codificação UTF-8: letras sem acento = 1 byte, letras acentuadas (á, ã, ç, é, ê, ó, ô, õ, ú) = 2 bytes.`;

    const systemInstruction = shortenMode
      ? [
          `Você é especialista em adaptação/localização concisa de jogos de PC para ${targetLang}.`,
          'TAREFA: Cada item tem i (índice), t (original), m (maxBytes), c (tradução atual) e cb (bytes atuais > m).',
          'Reescreva "c" de forma MAIS CURTA e natural (sinônimos menores, contrações ou abreviações comuns de jogos) para caber em m bytes. Responda apenas JSON [{i, t}].',
          byteRule,
          'Regras:',
          '1. Preserve EXATAMENTE todos os placeholders/tags (%s, %d, %1$s, {0}, {name}, \\n, \\r, \\t, <...>, [...]).',
          '2. O texto final "t" DEVE ser mais curto que "c" e tentar ter tamanho <= m.',
          stripAccents
            ? '3. Sem acentos nem cedilha (ex: "nao", "voce", "acao") para economizar bytes.'
            : '3. Mantenha acentos apenas se couberem; se faltar 1-2 bytes, prefira palavras menores.',
          glossaryBlock,
          gameContext ? `Contexto do jogo: ${gameContext}` : '',
        ]
          .filter(Boolean)
          .join('\n')
      : [
          `Você é um tradutor profissional de localização de jogos de PC para ${targetLang}.`,
          strictLimit ? byteRule : '',
          'Responda apenas JSON [{i, t}] mantendo o mesmo índice numérico i de cada entrada.',
          'Regras:',
          '1. Preserve EXATAMENTE todos os placeholders/tags (%s, %d, %1$s, {0}, {name}, \\n, \\r, \\t, <color=...>, </color>, [b], [/b]).',
          strictLimit
            ? '2. LIMITE RÍGIDO: "t" NÃO PODE ultrapassar m bytes. Use expressões curtas e naturais de jogos.'
            : '2. Traduza TODO o texto de forma completa e natural — IGNORE qualquer limite de tamanho nesta etapa.',
          '3. Chaves técnicas/identificadores internos sem texto humano (ex: "ui_btn_ok_v2"): mantenha igual.',
          stripAccents
            ? '4. SEM acentos/diacríticos (ex: "nao", "voce", "acao") para economizar bytes.'
            : `4. Ortografia natural do idioma de destino (${targetLang}).`,
          glossaryBlock,
          gameContext ? `Contexto do jogo: ${gameContext}` : '',
        ]
          .filter(Boolean)
          .join('\n');

    // Use short numeric indices & 1-2 letter keys to cut ~35-45% of generated output tokens (much faster!)
    const promptPayload = shortenMode
      ? sanitized.map((item, idx) => ({
          i: idx,
          t: item.text,
          m: item.maxBytes,
          c: item.currentTranslation ?? '',
          cb: item.currentBytes ?? 0,
        }))
      : strictLimit
        ? sanitized.map((item, idx) => ({ i: idx, t: item.text, m: item.maxBytes }))
        : sanitized.map((item, idx) => ({ i: idx, t: item.text }));
    const prompt = JSON.stringify(promptPayload);

    const supportsMinimalThinking = /flash|lite/i.test(GEMINI_MODEL);
    const callModel = () =>
      ai.interactions.create({
        model: GEMINI_MODEL,
        system_instruction: systemInstruction,
        input: prompt,
        store: false,
        ...(supportsMinimalThinking
          ? {
              generation_config: {
                thinking_level: 'minimal',
              },
            }
          : {}),
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                i: { type: 'integer' },
                t: { type: 'string' },
              },
              required: ['i', 't'],
            },
          },
        },
      });

    const parseOutput = (rawText?: string) => {
      const cleaned = (rawText?.trim() || '[]')
        .replace(/^```json\s*/i, '')
        .replace(/^```\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim();
      const data = JSON.parse(cleaned);
      if (!Array.isArray(data)) return null;
      const mapped: Array<{ id: string; translation: string }> = [];
      for (const item of data) {
        if (
          item &&
          typeof item.i === 'number' &&
          Number.isInteger(item.i) &&
          item.i >= 0 &&
          item.i < sanitized.length &&
          typeof item.t === 'string'
        ) {
          mapped.push({ id: sanitized[item.i].id, translation: item.t });
        } else if (item && typeof item.id === 'string' && typeof item.translation === 'string') {
          mapped.push({ id: item.id, translation: item.translation });
        }
      }
      return mapped;
    };

    let parsed: Array<{ id: string; translation: string }> | null = null;
    try {
      const interaction = await callModel();
      parsed = parseOutput(interaction.output_text);
    } catch (firstErr) {
      const msg = firstErr instanceof Error ? firstErr.message : String(firstErr);
      // Fail immediately on quota/auth errors instead of hanging in retries
      if (/RESOURCE_EXHAUSTED|429|Rate limit|PERMISSION_DENIED|API_KEY_INVALID|403|401/i.test(msg)) {
        throw firstErr;
      }
      // Retry once only on transient errors or malformed JSON
    }

    if (!parsed) {
      await new Promise((resolve) => setTimeout(resolve, 400));
      const retryInteraction = await callModel();
      try {
        parsed = parseOutput(retryInteraction.output_text);
      } catch {
        res.status(502).json({ error: 'Resposta inválida do serviço de tradução. Tente novamente.' });
        return;
      }
    }

    if (!parsed) {
      res.status(502).json({ error: 'Resposta inválida do serviço de tradução.' });
      return;
    }

    res.json({ translations: parsed });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('Translation API error:', message);

    if (/PERMISSION_DENIED|API_KEY_INVALID|403|401/i.test(message)) {
      res.status(403).json({
        error: 'Chave da API inválida ou sem permissão. Confira em Settings > Secrets.',
      });
      return;
    }
    if (/RESOURCE_EXHAUSTED|429|Rate limit/i.test(message)) {
      const isDailyQuota = /per day|daily|quota/i.test(message);
      res.status(429).json({
        error: isDailyQuota
          ? 'Cota diária gratuita da API atingida. Aguarde a renovação ou selecione uma chave com faturamento em Settings > Secrets.'
          : 'Limite temporário de traduções atingido. Aguarde alguns segundos e tente novamente.',
      });
      return;
    }

    res.status(500).json({
      error: 'Não foi possível traduzir este lote agora. Tente novamente em instantes.',
    });
  }
});

interface AdaptBody {
  original: string;
  translation: string;
  maxBytes?: number;
  encoding?: string;
  stripAccents?: boolean;
  gameContext?: string;
  targetLang?: string;
  isStructuredBin?: boolean;
}

interface AdaptOptionServer {
  label: string;
  description: string;
  text: string;
  bytes: number;
  fitsLimit: boolean;
}

const ADAPT_CACHE_MAX = 300;
const adaptCache = new Map<string, AdaptOptionServer[]>();
const inFlightAdapt = new Map<string, Promise<AdaptOptionServer[]>>();

function stripDiacriticsServer(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[–—]/g, '-')
    .replace(/…/g, '...');
}

function measureBytesServer(text: string, encoding: string, stripAccents: boolean): number {
  const prepared = stripAccents ? stripDiacriticsServer(text) : text;
  if (encoding === 'utf16le' || encoding === 'utf16be') {
    return prepared.length * 2;
  }
  if (encoding === 'ascii' || encoding === 'win1252') {
    return prepared.length;
  }
  return Buffer.byteLength(prepared, 'utf8');
}

function setAdaptCache(key: string, value: AdaptOptionServer[]): void {
  if (adaptCache.size >= ADAPT_CACHE_MAX) {
    const oldestKey = adaptCache.keys().next().value;
    if (oldestKey !== undefined) adaptCache.delete(oldestKey);
  }
  adaptCache.set(key, value);
}

app.post('/api/adapt', async (req: Request, res: Response) => {
  try {
    const body = req.body as AdaptBody;
    if (!body || typeof body.original !== 'string' || !body.original.trim()) {
      res.status(400).json({ error: 'Envie o texto original para adaptar.' });
      return;
    }
    if (!process.env.GEMINI_API_KEY) {
      res.status(500).json({
        error: 'A chave de tradução não está configurada no painel Settings > Secrets.',
      });
      return;
    }

    const original = body.original.slice(0, 4000);
    const translation =
      typeof body.translation === 'string' && body.translation.trim()
        ? body.translation.slice(0, 4000)
        : original;
    const maxBytes = Math.max(1, Number(body.maxBytes) || original.length);
    const encoding = typeof body.encoding === 'string' ? body.encoding.slice(0, 20) : 'utf8';
    const stripAccents = Boolean(body.stripAccents);
    const isStructuredBin = Boolean(body.isStructuredBin);
    const targetLang =
      typeof body.targetLang === 'string' && body.targetLang.trim()
        ? body.targetLang.trim().slice(0, 60)
        : 'Português do Brasil (pt-BR)';
    const gameContext =
      typeof body.gameContext === 'string' && body.gameContext.trim()
        ? body.gameContext.trim().slice(0, 300)
        : '';

    const cacheKey = JSON.stringify([
      original,
      translation,
      maxBytes,
      encoding,
      stripAccents,
      isStructuredBin,
      targetLang,
      gameContext,
      GEMINI_MODEL,
    ]);

    const cached = adaptCache.get(cacheKey);
    if (cached) {
      res.json({ options: cached, cached: true });
      return;
    }

    let pending = inFlightAdapt.get(cacheKey);
    if (!pending) {
      const currentBytes = measureBytesServer(translation, encoding, stripAccents);
      const isUtf16 = encoding === 'utf16le' || encoding === 'utf16be';
      const maxCharsHint = isUtf16 ? Math.floor(maxBytes / 2) : maxBytes;
      const mustCutBytes = Math.max(0, currentBytes - maxBytes);
      const supportsMinimalThinking = /flash|lite/i.test(GEMINI_MODEL);

      const encodingRule = isUtf16
        ? `Codificação ${encoding}: cada caractere = 2 bytes. Limite exato: ${maxCharsHint} caracteres (${maxBytes} bytes).`
        : encoding === 'ascii' || encoding === 'win1252'
          ? `Codificação ${encoding}: cada caractere = 1 byte. Limite exato: ${maxBytes} caracteres (${maxBytes} bytes).`
          : `Codificação UTF-8: letras sem acento = 1 byte, acentuadas (á, ã, ç, é, ê, ó, ú) = 2 bytes. Limite exato: ${maxBytes} bytes.`;

      const parseAdaptResponse = (rawText?: string): AdaptOptionServer[] => {
        const cleaned = (rawText?.trim() || '[]')
          .replace(/^```json\s*/i, '')
          .replace(/^```\s*/i, '')
          .replace(/\s*```$/i, '')
          .trim();
        const parsed = JSON.parse(cleaned);
        if (!Array.isArray(parsed)) return [];
        const seen = new Set<string>();
        const out: AdaptOptionServer[] = [];
        for (const o of parsed) {
          if (
            !o ||
            typeof o.label !== 'string' ||
            typeof o.text !== 'string' ||
            !o.text.trim()
          ) {
            continue;
          }
          const text = o.text.trim().slice(0, 4000);
          if (seen.has(text)) continue;
          seen.add(text);
          const bytes = measureBytesServer(text, encoding, stripAccents);
          out.push({
            label: o.label.trim().slice(0, 40),
            description:
              typeof o.description === 'string' ? o.description.trim().slice(0, 140) : '',
            text,
            bytes,
            fitsLimit: isStructuredBin ? true : bytes <= maxBytes,
          });
        }
        return out;
      };

      const callAdaptModel = async (extraFeedback?: string) => {
        const systemInstruction = [
          `Você é especialista em adaptação e localização segura de jogos para ${targetLang}.`,
          'TAREFA: Crie EXATAMENTE 3 versões adaptadas preservando o sentido essencial e todas as tags técnicas:',
          isStructuredBin
            ? '1. "Natural": fluida e fiel ao tom do jogo.'
            : `1. "Natural": mais fluida possível; tente ficar em até ${maxBytes} bytes.`,
          isStructuredBin
            ? '2. "Curta": mais enxuta para caber melhor na caixa de diálogo.'
            : `2. "Curta": OBRIGATÓRIO ter <= ${maxBytes} bytes (use sinônimos menores e contrações naturais).`,
          isStructuredBin
            ? '3. "Compacta": versão bem direta e equilibrada em largura de linha (respeitando <br> / \\n).'
            : `3. "Compacta": versão ULTRA-curta garantidamente <= ${maxBytes} bytes (corte palavras extras, use abreviações comuns de jogos e evite acentos se necessário em UTF-8).`,
          !isStructuredBin ? encodingRule : '',
          !isStructuredBin && mustCutBytes > 0
            ? `A tradução atual tem ${currentBytes} bytes e PASSOU ${mustCutBytes} bytes do limite.`
            : '',
          'Regras obrigatórias:',
          '- Preserve EXATAMENTE todos os tokens/tags (%s, %d, %1$s, {0}, {name}, <br>, \\n, \\r, \\t, <color=...>, </color>).',
          stripAccents
            ? '- Não use acentos nem cedilha.'
            : '- Evite abreviações exageradas na opção Natural.',
          gameContext ? `Contexto do jogo: ${gameContext}` : '',
          extraFeedback || '',
          'Responda apenas JSON [{label, description, text}].',
        ]
          .filter(Boolean)
          .join('\n');

        const prompt = JSON.stringify({
          original,
          currentTranslation: translation,
          currentBytes,
          maxBytes,
          maxCharsHint,
          encoding,
        });

        const interaction = await ai.interactions.create({
          model: GEMINI_MODEL,
          system_instruction: systemInstruction,
          input: prompt,
          store: false,
          ...(supportsMinimalThinking
            ? {
                generation_config: {
                  thinking_level: 'minimal',
                },
              }
            : {}),
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  label: { type: 'string' },
                  description: { type: 'string' },
                  text: { type: 'string' },
                },
                required: ['label', 'description', 'text'],
              },
            },
          },
        });
        return parseAdaptResponse(interaction.output_text);
      };

      pending = (async () => {
        let options = await callAdaptModel();

        // If fixed byte limit applies and ALL 3 suggestions still exceeded maxBytes,
        // do ONE focused shortening retry with exact byte feedback (never retry on quota/auth errors).
        if (!isStructuredBin && options.length > 0 && !options.some((o) => o.fitsLimit)) {
          const shortest = options.reduce((a, b) => (a.bytes < b.bytes ? a : b));
          const stillOver = shortest.bytes - maxBytes;
          try {
            const tighter = await callAdaptModel(
              `CORREÇÃO OBRIGATÓRIA: sua menor opção anterior ("${shortest.text}") teve ${shortest.bytes} bytes, ainda ${stillOver} bytes ACIMA do limite de ${maxBytes} bytes. Reescreva MUITO mais curto (máximo ${maxCharsHint} chars) mantendo o sentido e todas as tags.`
            );
            const mergedMap = new Map<string, AdaptOptionServer>();
            for (const item of [...tighter, ...options]) {
              if (!mergedMap.has(item.text)) mergedMap.set(item.text, item);
            }
            options = Array.from(mergedMap.values());
          } catch (retryErr) {
            const msg = retryErr instanceof Error ? retryErr.message : String(retryErr);
            if (/RESOURCE_EXHAUSTED|429|Rate limit|PERMISSION_DENIED|API_KEY_INVALID|403|401/i.test(msg)) {
              // Keep the first round of valid options rather than failing the whole request on retry quota!
              console.warn('Adapt retry skipped due to rate/quota limit:', msg);
            }
          }
        }

        // Put options that fit inside maxBytes first, sorted shortest-friendly for overflow
        options.sort((a, b) => {
          if (a.fitsLimit !== b.fitsLimit) return a.fitsLimit ? -1 : 1;
          return a.bytes - b.bytes;
        });

        const top = options.slice(0, 3);
        if (top.length > 0) setAdaptCache(cacheKey, top);
        return top;
      })();

      inFlightAdapt.set(cacheKey, pending);
      pending.finally(() => {
        inFlightAdapt.delete(cacheKey);
      });
    }

    const options = await pending;
    if (options.length === 0) {
      res.status(502).json({ error: 'Resposta inválida ao adaptar a frase.' });
      return;
    }

    res.json({ options });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('Adapt API error:', message);
    if (/PERMISSION_DENIED|API_KEY_INVALID|403|401/i.test(message)) {
      res.status(403).json({
        error: 'Chave da API inválida ou sem permissão. Confira em Settings > Secrets.',
      });
      return;
    }
    if (/RESOURCE_EXHAUSTED|429|Rate limit/i.test(message)) {
      const isDailyQuota = /per day|daily|quota/i.test(message);
      res.status(429).json({
        isDailyQuota,
        error: isDailyQuota
          ? 'Cota diária gratuita da IA atingida. Use as opções offline gratuitas acima (incluindo o ajuste no limite).'
          : 'Limite temporário da IA atingido. Aguarde alguns segundos ou use as opções offline gratuitas acima.',
      });
      return;
    }
    res.status(500).json({ error: 'Não foi possível gerar adaptações agora.' });
  }
});

async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distPath, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`BinText server running on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
