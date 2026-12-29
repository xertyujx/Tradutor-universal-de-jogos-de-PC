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

app.use(express.json({ limit: '2mb' }));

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

interface TranslateBody {
  strings: TranslateItemInput[];
  targetLang?: string;
  gameContext?: string;
  stripAccents?: boolean;
  strictLimit?: boolean;
  shortenMode?: boolean;
  encoding?: string;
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

    const byteRule =
      encoding === 'utf16le' || encoding === 'utf16be'
        ? `Codificação ${encoding}: CADA caractere ocupa EXATAMENTE 2 bytes (portanto o limite em caracteres é maxBytes / 2).`
        : encoding === 'win1252' || encoding === 'ascii'
          ? `Codificação ${encoding}: cada caractere ocupa 1 byte.`
          : `Codificação UTF-8: letras sem acento = 1 byte, letras acentuadas (á, ã, ç, é, ê, ó, ô, õ, ú) = 2 bytes.`;

    const systemInstruction = shortenMode
      ? [
          `Você é especialista em adaptação/localização concisa de jogos de PC para ${targetLang}.`,
          'TAREFA: Cada item contém uma tradução que ULTRAPASSOU o limite rígido de bytes (currentBytes > maxBytes).',
          'Reescreva "currentTranslation" de forma MAIS CURTA e natural (usando sinônimos menores, contrações ou abreviações comuns de jogos quando necessário) para que COUBA dentro de maxBytes.',
          byteRule,
          'Regras obrigatórias:',
          '1. Preserve EXATAMENTE todos os placeholders/tags (%s, %d, %1$s, {0}, {name}, \\n, \\r, \\t, <...>, [...]).',
          '2. O texto final DEVE ser mais curto que currentTranslation e tentar ficar com tamanho <= maxBytes.',
          stripAccents
            ? '3. Remova todos os acentos e cedilha (ex: "nao", "voce", "acao") para economizar bytes.'
            : '3. Mantenha acentos naturais apenas se couberem; se faltar 1 ou 2 bytes, prefira palavras mais curtas.',
          gameContext ? `Contexto do jogo: ${gameContext}` : '',
        ]
          .filter(Boolean)
          .join('\n')
      : [
          `Você é um tradutor profissional de localização de jogos de PC para ${targetLang}.`,
          byteRule,
          'Regras obrigatórias:',
          '1. Preserve EXATAMENTE todos os placeholders, variáveis e tags de código como %s, %d, %1$s, {0}, {name}, \\n, \\r, \\t, <color=...>, </color>, [b], [/b]. Nunca traduza ou remova esses símbolos.',
          strictLimit
            ? '2. LIMITE RÍGIDO ATIVADO: A tradução NÃO PODE ultrapassar maxBytes. Prefira expressões curtas, diretas e naturais de jogos para caber exatamente ou sobrar espaço dentro de maxBytes.'
            : '2. Respeite o orçamento de bytes (maxBytes) de cada string sempre que possível, usando traduções naturais e concisas em jogos.',
          '3. Se uma entrada for claramente uma chave técnica/identificador interno sem texto humano (ex: "ui_btn_ok_v2"), mantenha igual ao original.',
          stripAccents
            ? '4. NÃO use acentos nem cedilha (ex: use "nao", "voce", "acao", "configuracoes") porque o jogo exige ASCII simples.'
            : '4. Use ortografia e acentuação natural do português brasileiro.',
          gameContext ? `Contexto informado pelo usuário sobre o jogo: ${gameContext}` : '',
        ]
          .filter(Boolean)
          .join('\n');

    const prompt = JSON.stringify(sanitized);

    const callModel = () =>
      ai.interactions.create({
        model: 'gemini-helium',
        system_instruction: systemInstruction,
        input: prompt,
        store: false,
        generation_config: {
          thinking_level: 'minimal',
        },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                translation: { type: 'string' },
              },
              required: ['id', 'translation'],
            },
          },
        },
      });

    let interaction;
    try {
      interaction = await callModel();
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 650));
      interaction = await callModel();
    }

    const rawOutput = interaction.output_text?.trim() || '[]';
    const parsed = JSON.parse(rawOutput);
    if (!Array.isArray(parsed)) {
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
    if (/RESOURCE_EXHAUSTED|429/i.test(message)) {
      res.status(429).json({
        error: 'Limite temporário de traduções atingido. Aguarde alguns segundos e tente novamente.',
      });
      return;
    }

    res.status(500).json({
      error: 'Não foi possível traduzir este lote agora. Tente novamente em instantes.',
    });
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
