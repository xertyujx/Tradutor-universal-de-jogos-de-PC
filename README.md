# BinText — Tradutor Universal de Jogos de PC

Ferramenta de código aberto para inspecionar, extrair, traduzir e reempacotar arquivos de texto e arquivos binários (`.bin`, `.dat`, `.pak`) de jogos de PC direto no navegador — com controle rígido de limite de bytes e preservação de ponteiros.

## Recursos

- **Suporte universal a formatos de PC**:
  - **Binários**: `.bin`, `.dat`, `.pak`, `.assets`, `.bundle`, `.str` e qualquer arquivo desconhecido (varredura combinada `UTF-8` + `UTF-16 LE`, além de `Windows-1252`, `UTF-16 BE`, `Shift-JIS` e `ASCII`)
  - **Estruturados / Texto**: `.json`, `.xml`, `.resx`, `.xliff`, `.csv`, `.tsv`, `.po`/`.pot`, `.ini`/`.cfg`/`.properties`/`.lang`/`.lng`, `.rpy` (Ren’Py), `.srt`/`.vtt` e `.txt`
  - **Compressão**: detecção automática de `GZIP` e `Zlib` com descompressão e recompactação nativa no navegador
- **Tradução automática respeitando o limite original**:
  - Tradução de página ou do arquivo inteiro em lotes (**Traduzir tudo**), com pausa segura
  - Re-escrita automática para encurtar frases que ultrapassem o tamanho original em bytes
  - Preservação de tokens/placeholders (`%s`, `%d`, `{0}`, `{name}`, `\n`, `<tags>`, `[tags]`)
- **Injeção segura e verificação de integridade**:
  - Corte seguro em fronteira UTF-8 / UTF-16 (evita caracteres corrompidos)
  - Proteção contra sobrescrita do cabeçalho mágico e intervalos sobrepostos
  - Preenchimento com `0x00` para manter ponteiros e tamanho do arquivo intactos
  - Visualizador hexadecimal com alternância **Original / Com tradução**
  - Botão **Verificar integridade** para reler e validar o arquivo gerado antes de colocar no jogo
  - Exportação no formato original + backup em `.json` e `.csv`
  - Salvamento automático do progresso no `localStorage` do navegador

## Como rodar localmente

```bash
npm install
cp .env.example .env
# Preencha GEMINI_API_KEY no arquivo .env para habilitar a tradução automática
npm run dev
```

O servidor será iniciado em `http://localhost:3000`.

### Scripts úteis

- `npm run dev` — servidor de desenvolvimento (Express + Vite middleware)
- `npm run build` — build de produção do frontend
- `npm run lint` — verificação de tipos TypeScript (`tsc --noEmit`)

## Estrutura do projeto

- `src/lib/binEngine.ts` — detecção de assinatura, entropia, extração multi-codificação, patch binário seguro e gerador de `.bin` de exemplo
- `src/lib/universalEngine.ts` — parsers e reconstrutores para JSON, XML, CSV, TSV, PO, INI, Ren’Py, SRT e TXT + compressão GZIP/Zlib
- `src/components/HexViewer.tsx` — inspetor hexadecimal paginado com comparação **Original / Com tradução**
- `src/components/DiagnosticsView.tsx` — diagnóstico de formato, entropia e cabeçalho
- `src/components/ExportModal.tsx` — exportação, prévia, verificação de integridade e recompactação
- `server.ts` — servidor Express com rota `POST /api/translate`

## Contribuindo

Pull requests são bem-vindos! Veja [CONTRIBUTING.md](./CONTRIBUTING.md) para dicas rápidas de como adicionar suporte a novos formatos de jogos.

## Licença

Distribuído sob a licença [MIT](./LICENSE).
